"""Exercise abrupt member loss using three isolated Docker network namespaces on one test computer."""

import concurrent.futures
import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from uuid import uuid4
from render import render


def docker(*args, timeout=60):
    result = subprocess.run(
        ["docker", *args], text=True, capture_output=True, timeout=timeout
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-400:] or result.stdout.strip()[-400:])
    return result.stdout.strip()


def wait(check, timeout=120):
    start = time.monotonic()
    while time.monotonic() - start < timeout:
        try:
            if check():
                return time.monotonic() - start
        except (RuntimeError, subprocess.TimeoutExpired):
            pass
        time.sleep(1)
    raise RuntimeError("Timed out waiting for " + check.__name__)


def main(app_image=None):
    image = "support-ai-ha-pg:local"
    docker("build", "-q", "-t", image, str(Path(__file__).parent), timeout=600)
    run = "support-drill-" + uuid4().hex[:10]
    services = []
    docker("network", "create", "--internal", "--label", "support.drill=" + run, run)
    try:
        subnet = docker(
            "network", "inspect", "-f", "{{(index .IPAM.Config 0).Subnet}}", run
        )
        network = ipaddress.ip_network(subnet)
        peers = {
            name: str(network.network_address + index)
            for index, name in enumerate(("one", "two", "three"), 10)
        }
        keys = {
            k: secrets.token_urlsafe(36)
            for k in ("postgres", "replication", "redis", "sentinel", "patroni")
        }
        node = lambda n, svc: f"{run}-{n}-{svc}"
        with tempfile.TemporaryDirectory() as directory:
            configs = Path(directory)
            render(peers, keys, configs, lab=True)
            for n, ip in peers.items():
                ns = node(n, "net")
                docker(
                    "run",
                    "-d",
                    "--name",
                    ns,
                    "--network",
                    run,
                    "--ip",
                    ip,
                    "--label",
                    "support.drill=" + run,
                    "redis:7-alpine",
                    "sleep",
                    "infinity",
                )
                services.append(ns)
                commands = {
                    "etcd": (image, "etcd --config-file /etc/support/etcd.yml"),
                    "pg": (
                        image,
                        "chown postgres:postgres /etc/support/patroni.yml /var/lib/postgresql/data && exec gosu postgres patroni /etc/support/patroni.yml",
                    ),
                    "redis": (
                        "redis:7-alpine",
                        "{ test -e /data/redis.conf || cp /etc/support/redis.conf /data/redis.conf; } && chown redis:redis /data/redis.conf && exec docker-entrypoint.sh redis-server /data/redis.conf",
                    ),
                    "sentinel": (
                        "redis:7-alpine",
                        "{ test -e /data/sentinel.conf || cp /etc/support/sentinel.conf /data/sentinel.conf; } && chown redis:redis /data/sentinel.conf && exec docker-entrypoint.sh redis-server /data/sentinel.conf --sentinel",
                    ),
                    "proxy": (image, "exec haproxy -W -db -f /etc/support/haproxy.cfg"),
                }
                for svc, (im, cmd) in commands.items():
                    c = node(n, svc)
                    docker(
                        "create",
                        "--name",
                        c,
                        "--label",
                        "support.drill=" + run,
                        "--network",
                        "container:" + ns,
                        "--entrypoint",
                        "sh",
                        im,
                        "-ec",
                        cmd,
                    )
                    services.append(c)
                    docker("cp", str(configs / n), c + ":/etc/support")

            def group(action, names):
                with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
                    list(pool.map(lambda c: docker(action, c), names))

            running = [c for c in services if not c.endswith("-net")]
            group("start", running)

            def query(n, statement):
                return docker(
                    "exec",
                    "-e",
                    "PGPASSWORD=" + keys["postgres"],
                    "-e",
                    "PGCONNECT_TIMEOUT=2",
                    node(n, "pg"),
                    "psql",
                    "-XAtq",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-h",
                    peers[n],
                    "-p",
                    "15432",
                    "-U",
                    "postgres",
                    "-c",
                    statement,
                    timeout=6,
                )

            def role(n, port=6379):
                return docker(
                    "exec",
                    "-e",
                    "REDISCLI_AUTH=" + keys["redis" if port == 6379 else "sentinel"],
                    node(n, "net"),
                    "redis-cli",
                    "-h",
                    peers[n],
                    "-p",
                    str(port),
                    "--raw",
                    *(
                        ["ROLE"]
                        if port == 6379
                        else ["SENTINEL", "get-master-addr-by-name", "support-ai"]
                    ),
                ).splitlines()[0]

            def healthy():
                if not all(
                    query(
                        n,
                        "select count(*) from pg_stat_replication where state='streaming'",
                    )
                    == "2"
                    for n in peers
                ):
                    return False
                members = json.loads(
                    docker(
                        "exec",
                        node("one", "pg"),
                        "patronictl",
                        "-c",
                        "/etc/support/patroni.yml",
                        "list",
                        "--format",
                        "json",
                    )
                )
                if not any(member["Role"] == "Sync Standby" for member in members):
                    return False
                for n in peers:
                    fields = docker(
                        "exec",
                        "-e",
                        "REDISCLI_AUTH=" + keys["sentinel"],
                        node(n, "net"),
                        "redis-cli",
                        "--raw",
                        "-h",
                        peers[n],
                        "-p",
                        "26379",
                        "SENTINEL",
                        "master",
                        "support-ai",
                    ).splitlines()
                    state = dict(zip(fields[::2], fields[1::2]))
                    if (
                        state["num-other-sentinels"] != "2"
                        or state["num-slaves"] != "2"
                        or state["flags"] != "master"
                    ):
                        return False
                return sum(role(n) == "master" for n in peers) == 1

            wait(healthy, 160)
            api_nodes = list(peers)[:2]
            client = node("client", "sdk")
            if app_image:
                prefix = Path(__file__).resolve().parents[3]
                credential = "sik_" + uuid4().hex + "." + secrets.token_urlsafe(32)
                redis_url = (
                    "redis://:" + keys["redis"] + "@" + peers[api_nodes[0]] + ":6379"
                )
                settings = {
                    "ADMIN_API_KEY": secrets.token_hex(32),
                    "ADMIN_EMAIL": "drill@example.invalid",
                    "ADMIN_PASSWORD_HASH": "scrypt-v1:"
                    + secrets.token_hex(16)
                    + ":"
                    + secrets.token_hex(64),
                    "OPENROUTER_API_KEY": "private-rehearsal-unconfigured",
                    "DURABLE_TURN_QUEUE": "1",
                    "TURN_QUEUE_MODE": "inline",
                    "REQUIRE_SYNC_STANDBY": "1",
                    "REQUIRE_TURN_ID": "1",
                    "READY_CACHE_SECONDS": "5",
                    "REDIS_URL": redis_url,
                    "REDIS_SENTINELS": ",".join(ip + ":26379" for ip in peers.values()),
                    "REDIS_SENTINEL_MASTER": "support-ai",
                    "REDIS_SENTINEL_PASSWORD": keys["sentinel"],
                    "PORT": "3005",
                    "NODE_OPTIONS": "--import=/tmp/drill-model.mjs",
                    "DRILL_MODEL_DELAY_MS": "5000",
                }
                settings.update(
                    {
                        k: secrets.token_hex(32)
                        for k in (
                            "JWT_SECRET",
                            "ADMIN_JWT_SECRET",
                            "WIDGET_JWT_SECRET",
                            "TOKEN_ENCRYPTION_KEY",
                        )
                    }
                )
                for n in api_nodes:
                    settings["DATABASE_URL"] = (
                        f"postgres://postgres:{keys['postgres']}@{peers[n]}:15432/postgres"
                    )
                    if n == api_nodes[0]:
                        query(n, "create extension if not exists vector")
                        docker(
                            "run",
                            "--rm",
                            "--network",
                            "container:" + node(n, "net"),
                            "-e",
                            "DATABASE_URL=" + settings["DATABASE_URL"],
                            app_image,
                            "node",
                            "ops/migrate.mjs",
                        )
                        token_hash = hashlib.sha256(credential.encode()).hexdigest()
                        query(
                            n,
                            "insert into tenants(id,name,api_base_url,service_token,config) values"
                            "('drill','Drill','','','{\"modelPolicy\":\"fast\",\"maxContextBytes\":1000000,"
                            '"maxEventWindowHours":24,"maxLogLines":100,"maxDocs":5}\'); '
                            "insert into integration_credentials(tenant_id,id,token_hash) values "
                            f"('drill','{credential.split('.')[0]}','{token_hash}')",
                        )
                    api = node(n, "api")
                    env = [
                        item
                        for k, v in settings.items()
                        for item in ("-e", k + "=" + v)
                    ]
                    docker(
                        "create",
                        "--name",
                        api,
                        "--restart",
                        "unless-stopped",
                        "--label",
                        "support.drill=" + run,
                        "--network",
                        "container:" + node(n, "net"),
                        *env,
                        app_image,
                    )
                    services.append(api)
                    running.append(api)
                    docker(
                        "cp",
                        str(prefix / "scripts/ha/private/model-fixture.mjs"),
                        api + ":/tmp/drill-model.mjs",
                    )
                    docker("start", api)
                docker(
                    "run",
                    "-d",
                    "--network",
                    run,
                    "--name",
                    client,
                    "--label",
                    "support.drill=" + run,
                    "-e",
                    "DRILL_APIS=" + json.dumps([peers[n] for n in api_nodes]),
                    "-e",
                    "DRILL_CREDENTIAL=" + credential,
                    app_image,
                    "sleep",
                    "infinity",
                )
                services.append(client)
                for src, dest in (
                    ("widget/dist/api.js", "drill-api.mjs"),
                    ("integration/v4/context.example.json", "drill-context.json"),
                    ("scripts/ha/cluster/chat-drill.mjs", "chat-drill.mjs"),
                ):
                    docker("cp", str(prefix / src), client + ":/tmp/" + dest)

                def api_ready():
                    return all(
                        docker(
                            "exec",
                            client,
                            "node",
                            "-e",
                            f"fetch('http://{peers[n]}:3005/api/ready').then(r=>process.exit(r.ok?0:1))",
                        )
                        == ""
                        for n in api_nodes
                    )

                wait(api_ready)
                docker(
                    "exec",
                    client,
                    "node",
                    "/tmp/chat-drill.mjs",
                    "open",
                    peers[api_nodes[0]],
                    timeout=60,
                )
                print("Authenticated conversation open", flush=True)
            query("one", "create table support_drill_events(id integer primary key)")
            for index, n in enumerate(peers):
                survivor = next(other for other in peers if other != n)
                # Make every physical member fail once, including the elected PostgreSQL primary.
                query(survivor, f"insert into support_drill_events values ({index})")
                target = [c for c in running if c.startswith(node(n, ""))]
                if app_image and n in api_nodes:
                    # Simulate a powered-off host. Only the surviving hosts can restart a service.
                    docker("update", "--restart=no", node(n, "api"))
                if app_image:
                    turn = str(uuid4())
                    turn_key = hashlib.sha256(
                        json.dumps(
                            ["drill", "drill-user", turn], separators=(",", ":")
                        ).encode()
                    ).hexdigest()
                    send = concurrent.futures.ThreadPoolExecutor(max_workers=1)
                    chat = send.submit(
                        docker,
                        "exec",
                        client,
                        "node",
                        "/tmp/chat-drill.mjs",
                        "send",
                        peers[n if n in api_nodes else api_nodes[0]],
                        turn,
                        timeout=340,
                    )

                    def accepted():
                        if chat.done():
                            chat.result()
                            raise AssertionError(
                                "Chat finished before failure injection"
                            )
                        return (
                            query(
                                survivor,
                                f"select count(*) from support_queue_turns where turn_id='{turn_key}'",
                            )
                            == "1"
                        )

                    wait(accepted, 25)
                before = time.monotonic()
                group("kill", target)

                def recovered():
                    rows = query(
                        survivor,
                        f"insert into support_drill_events values ({10 + index}) on conflict do nothing; select count(*) from support_drill_events",
                    )
                    chosen = role(survivor, 26379)
                    master = next(other for other in peers if peers[other] == chosen)
                    return (
                        int(rows) == (index + 1) * 2
                        and master != n
                        and role(master) == "master"
                    )

                wait(recovered)
                print(
                    f"Lost {n}; synchronous write, history and Redis primary verified after {time.monotonic() - before:.1f}s",
                    flush=True,
                )
                if app_image:
                    try:
                        chat.result(timeout=340)
                        print(
                            f"SDK recovered the same conversation in {time.monotonic() - before:.1f}s",
                            flush=True,
                        )
                        for host in api_nodes:
                            if host != n:
                                restarts = docker(
                                    "inspect",
                                    "-f",
                                    "{{.RestartCount}}",
                                    node(host, "api"),
                                )
                                print(
                                    f"Surviving API {host}: {restarts} automatic restarts",
                                    flush=True,
                                )
                    finally:
                        send.shutdown(wait=False)
                # Redis and Sentinel must retain their rewritten configuration across restarts.
                group("start", target)
                if app_image and n in api_nodes:
                    docker("update", "--restart=unless-stopped", node(n, "api"))
                wait(healthy, 160)
                if app_image:
                    wait(api_ready)
    finally:
        for c in reversed(services):
            docker("rm", "-fv", c)
        docker("network", "rm", run)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--app-image",
        help="Test the built server image and widget/dist/api.js during each outage",
    )
    main(parser.parse_args().app_image)
