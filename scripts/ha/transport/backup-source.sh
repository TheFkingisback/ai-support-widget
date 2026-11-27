#!/usr/bin/env bash
# Run on the current legacy source. Only the encrypted archive leaves this host.
set -Eeuo pipefail
umask 077
cd /opt/support-ai-live
stamp=${1:?supply a UTC backup identifier}
[[ $stamp =~ ^[0-9]{8}T[0-9]{6}Z$ && -f fkb1-backup.crt && -f fkb2-backup.crt ]]
dir=$(mktemp -d)
cache=ai-support-widget-redis-1
rdb=/tmp/support-ai-backup-$stamp.rdb
cleanup() { docker exec "$cache" rm -f -- "$rdb" >/dev/null || true; rm -rf -- "$dir"; }
trap cleanup EXIT
docker exec ai-support-widget-postgres-1 pg_dump -U aiwidget -d aiwidget -Fc --no-owner --no-acl > "$dir/database.dump"
docker exec "$cache" redis-cli --rdb "$rdb" >/dev/null
docker cp "$cache:$rdb" "$dir/redis.rdb"
docker inspect ai-support-widget-server-1 | python3 -c 'import json,sys
env=json.load(sys.stdin)[0]["Config"]["Env"]
for v in env:
 if "\n" in v or "\r" in v: raise SystemExit("Cannot encode multiline environment value")
 print(v)' > "$dir/runtime.env"
test -s "$dir/redis.rdb"
(cd "$dir" && sha256sum database.dump redis.rdb runtime.env > SHA256SUMS)
mkdir -p backups
tar -C "$dir" -cf - database.dump redis.rdb runtime.env SHA256SUMS | openssl cms -encrypt -binary -aes-256-gcm -outform DER -out "backups/$stamp.cms.part" fkb1-backup.crt fkb2-backup.crt
mv "backups/$stamp.cms.part" "backups/$stamp.cms"
(cd backups && sha256sum "$stamp.cms" > "$stamp.sha256")
