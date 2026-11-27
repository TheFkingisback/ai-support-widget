"""Generate one private configuration directory per member of a new Support-AI data cluster."""

import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
from uuid import uuid4


def render(peers, keys, destination, lab=False):
    if len(peers) != 3 or len(set(peers.values())) != 3:
        raise ValueError("Three distinct hosts are required")
    for name, ip in peers.items():
        if (
            not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", name)
            or not ipaddress.IPv4Address(ip).is_private
        ):
            raise ValueError(
                "Supply a member name and its dedicated private IPv4 address"
            )
    for key in ("postgres", "replication", "redis", "sentinel", "patroni"):
        if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", keys[key]):
            raise ValueError("Supply a randomly generated URL-safe secret for " + key)
    first = next(iter(peers.values()))
    cluster_token = "support-ai-" + uuid4().hex
    for name, ip in peers.items():
        path = destination / name
        path.mkdir(mode=0o700, parents=True, exist_ok=False)

        def write(filename, content):
            with open(
                os.open(path / filename, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600),
                "w",
                encoding="utf-8",
                newline="\n",
            ) as handle:
                handle.write(content + "\n")

        pg = {
            "scope": "support-ai",
            "name": name,
            "restapi": {
                "listen": ip + ":8008",
                "connect_address": ip + ":8008",
                "authentication": {"username": "patroni", "password": keys["patroni"]},
            },
            "etcd3": {"hosts": [peer + ":2379" for peer in peers.values()]},
            "bootstrap": {
                "dcs": {
                    "ttl": 20,
                    "loop_wait": 3,
                    "retry_timeout": 5,
                    "synchronous_mode": True,
                    "synchronous_mode_strict": True,
                    "synchronous_node_count": 1,
                    "check_timeline": True,
                    "postgresql": {
                        "use_pg_rewind": True,
                        "parameters": {"synchronous_commit": "on"},
                    },
                },
                "initdb": [
                    "data-checksums",
                    {"encoding": "UTF8"},
                    {"auth-host": "scram-sha-256"},
                ],
                "pg_hba": [
                    "local all all peer",
                    "host all all 127.0.0.1/32 scram-sha-256",
                ]
                + [
                    f"host replication replicator {addr}/32 scram-sha-256"
                    for addr in peers.values()
                ]
                + [f"host all all {addr}/32 scram-sha-256" for addr in peers.values()],
            },
            "postgresql": {
                "listen": ip + ":5432",
                "connect_address": ip + ":5432",
                "data_dir": "/var/lib/postgresql/data/pgdata",
                "bin_dir": "/usr/lib/postgresql/16/bin",
                "authentication": {
                    "superuser": {"username": "postgres", "password": keys["postgres"]},
                    "replication": {
                        "username": "replicator",
                        "password": keys["replication"],
                    },
                },
                "parameters": {"password_encryption": "scram-sha-256"},
            },
            "watchdog": {
                "mode": "off" if lab else "required",
                "device": "/dev/watchdog",
                "safety_margin": 5,
            },
        }
        # All peer traffic is confined to a dedicated authenticated, encrypted host mesh.
        write("patroni.yml", json.dumps(pg, indent=2))
        write(
            "etcd.yml",
            json.dumps(
                {
                    "name": name,
                    "data-dir": "/var/lib/etcd/support",
                    "listen-peer-urls": f"http://{ip}:2380",
                    "initial-advertise-peer-urls": f"http://{ip}:2380",
                    "listen-client-urls": f"http://{ip}:2379",
                    "advertise-client-urls": f"http://{ip}:2379",
                    "initial-cluster-token": cluster_token,
                    "initial-cluster": ",".join(
                        f"{n}=http://{p}:2380" for n, p in peers.items()
                    ),
                },
                indent=2,
            ),
        )
        write(
            "redis.conf",
            "\n".join(
                [
                    f"bind 127.0.0.1 {ip}",
                    "port 6379",
                    "dir /data",
                    "appendonly yes",
                    "maxmemory-policy noeviction",
                    f"requirepass {keys['redis']}",
                    f"masterauth {keys['redis']}",
                    f"replica-announce-ip {ip}",
                ]
                + ([f"replicaof {first} 6379"] if ip != first else [])
            ),
        )
        write(
            "sentinel.conf",
            "\n".join(
                [
                    f"bind 127.0.0.1 {ip}",
                    "port 26379",
                    "dir /data",
                    f"requirepass {keys['sentinel']}",
                    f"sentinel announce-ip {ip}",
                    f"sentinel monitor support-ai {first} 6379 2",
                    f"sentinel auth-pass support-ai {keys['redis']}",
                    "sentinel down-after-milliseconds support-ai 5000",
                    "sentinel failover-timeout support-ai 60000",
                ]
            ),
        )
        write(
            "haproxy.cfg",
            "\n".join(
                [
                    "global",
                    "    maxconn 500",
                    "defaults",
                    "    mode tcp",
                    "    timeout connect 3s",
                    "    timeout client 5m",
                    "    timeout server 5m",
                    "listen postgres",
                    f"    bind {ip}:15432",
                    "    option httpchk GET /primary",
                    "    http-check expect status 200",
                    "    default-server inter 1s fall 2 rise 2 on-marked-down shutdown-sessions",
                ]
                + [
                    f"    server {n} {addr}:5432 check port 8008"
                    for n, addr in peers.items()
                ]
            ),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "inventory",
        type=Path,
        help="JSON object mapping three member names to mesh IPs",
    )
    parser.add_argument(
        "secrets", type=Path, help="Private JSON file with five generated passwords"
    )
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    render(
        json.loads(args.inventory.read_text()),
        json.loads(args.secrets.read_text()),
        args.destination,
    )
