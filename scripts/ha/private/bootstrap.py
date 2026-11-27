"""Generate credentials for a new, isolated Support-AI rehearsal. Run as root on Linux."""
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile

BASE = Path.cwd()
os.umask(0o077)


def execute(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True).stdout.strip()


def write(path, value, owner=None, mode=0o600):
    path.write_text(value, encoding="utf-8")
    os.chmod(path, mode)
    if owner:
        os.chown(path, *owner)


def main():
    if os.geteuid() or not (BASE / "data.yml").is_file():
        raise SystemExit("Use the private Support-AI installation directory as root")
    dest = BASE / "private"
    if dest.exists():
        if (dest / "support-rehearsal-v1").is_file():
            return
        raise SystemExit("Existing credential directory has no rehearsal marker")
    images = {k: os.environ[k] for k in ("POSTGRES_IMAGE", "REDIS_IMAGE")}
    def owner(image, name):
        ids = execute("docker", "run", "--rm", "--network", "none", image, "sh", "-c",
                      'id -u "$1" && id -g "$1"', "sh", name).splitlines()
        return tuple(map(int, ids))
    pg = owner(images["POSTGRES_IMAGE"], "postgres")
    redis = owner(images["REDIS_IMAGE"], "redis")
    temp = Path(tempfile.mkdtemp(prefix=".bootstrap-", dir=BASE))
    try:
        def tls(service, hosts, uid):
            service.mkdir()
            os.chown(service, *uid)
            key, cert = service / "tls.key", service / "tls.crt"
            csr = service / "server.csr"
            execute("openssl","req","-new","-newkey","ec","-pkeyopt","ec_paramgen_curve:P-256",
                    "-nodes","-keyout",key,"-out",csr,"-subj","/CN="+hosts[0])
            ext = service / "extensions"
            write(ext, "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth,clientAuth\nsubjectAltName="+",".join("DNS:"+h for h in hosts)+"\n")
            execute("openssl","x509","-req","-in",csr,"-CA",temp/"public-ca.crt","-CAkey",temp/"ca.key",
                    "-set_serial",str(secrets.randbits(120)+1),"-days","365","-sha256","-extfile",ext,"-out",cert)
            csr.unlink()
            ext.unlink()
            for f in (cert,key): os.chown(f,*uid)
            ca = service / "ca.crt"
            shutil.copyfile(temp/"public-ca.crt",ca)
            os.chown(ca,*uid)
            os.chmod(ca,0o644)
        execute("openssl","req","-x509","-newkey","ec","-pkeyopt","ec_paramgen_curve:P-256",
                "-nodes","-days","730","-keyout",temp/"ca.key","-out",temp/"public-ca.crt",
                "-subj","/CN=Support-AI private rehearsal CA","-addext","basicConstraints=critical,CA:TRUE",
                "-addext","keyUsage=critical,keyCertSign,cRLSign")
        os.chmod(temp/"public-ca.crt",0o644)
        for name,hosts,uid in [("db",["db"],pg),("standby",["standby","db"],pg),
                               ("cache",["cache"],redis),("cache-replica",["cache-replica","cache"],redis),
                               ("ingress",["support-ai.pontes.uk"],(0,0))]:
            tls(temp/name,hosts,uid)
        key=lambda: secrets.token_hex(32)
        admin, app, rep, cache = [key() for _ in range(4)]
        for label,val in (("admin",admin),("app",app),("rep",rep)):
            write(temp/"db"/label,val+"\n",pg)
        write(temp/"standby"/"pgpass",f"db:5432:*:support_rep:{rep}\n",pg)
        for name in ("cache","cache-replica"):
            conf = f"""port 0
tls-port 6379
bind 0.0.0.0
tls-cert-file /run/support/tls.crt
tls-key-file /run/support/tls.key
tls-ca-cert-file /run/support/ca.crt
tls-auth-clients no
tls-replication yes
requirepass {cache}
masterauth {cache}
appendonly yes
maxmemory-policy noeviction
dir /data
"""
            if name=="cache-replica": conf+="replicaof cache 6379\n"
            write(temp/name/"redis.conf",conf,redis)
        dburl=lambda role,secret: f"postgres://{role}:{secret}@db:5432/support?sslmode=verify-full"
        write(temp/"migrate.env","DATABASE_URL="+dburl("postgres",admin)+"\nNODE_EXTRA_CA_CERTS=/opt/support/ca.crt\n")
        runtime = dict(DATABASE_URL=dburl("support_app",app),REDIS_URL=f"rediss://:{cache}@cache:6379/0",
          JWT_SECRET=key(), WIDGET_JWT_SECRET=key(), ADMIN_JWT_SECRET=key(), TOKEN_ENCRYPTION_KEY=key(),
          ADMIN_API_KEY=key(), ADMIN_EMAIL="rehearsal@example.invalid", ADMIN_PASSWORD_HASH="scrypt-v1:"+secrets.token_hex(16)+":"+secrets.token_hex(64),
          OPENROUTER_API_KEY="private-rehearsal-unconfigured",WORKSPACE_PUBLIC_ORIGIN="https://support-ai.pontes.uk",
          TRUST_PROXY_HOPS="1",CORS_ORIGINS="https://support-ai.pontes.uk",LOG_LEVEL="low",TURN_WORKER_CONCURRENCY="8")
        write(temp/"runtime.env","".join(f"{k}={v}\n" for k,v in runtime.items()))
        write(temp/"support-rehearsal-v1","Synthetic environment\n")
        os.rename(temp,dest)
    finally:
        if temp.exists(): shutil.rmtree(temp)

if __name__ == "__main__":
    main()
