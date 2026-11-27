#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd /opt/support-ai-live
stamp=${1:?}; pg=${2:?}; cache=${3:?}
[[ $stamp =~ ^[0-9]{8}T[0-9]{6}Z$ && $pg == *@sha256:* && $cache == *@sha256:* ]]
archive=backups
if [[ ${4:-} == periodic ]]; then archive=backups/periodic; fi
dir=$(mktemp -d /dev/shm/support-restore-XXXXXX)
id=
cleanup() { if [[ -n $id ]]; then docker rm -fv "$id" >/dev/null; fi; rm -rf -- "$dir"; }
trap cleanup EXIT
(cd "$archive" && sha256sum --status -c "$stamp.sha256")
openssl cms -decrypt -binary -inform DER -in "$archive/$stamp.cms" -recip backup.crt -inkey backup.key | tar -C "$dir" -xf -
(cd "$dir" && sha256sum --status -c SHA256SUMS)
for name in WIDGET_JWT_SECRET ADMIN_JWT_SECRET TOKEN_ENCRYPTION_KEY OPENROUTER_API_KEY; do
  grep -E "^$name=.+" "$dir/runtime.env" >/dev/null
done
docker run --rm --network none -v "$dir/redis.rdb:/verify.rdb:ro" --user 0 "$cache" redis-check-rdb /verify.rdb > "$dir/rdb-check"
printf 'POSTGRES_PASSWORD=%s\nPOSTGRES_DB=support\n' "$(openssl rand -hex 32)" > "$dir/pg.env"
id=$(docker run -d --network none --label purpose=support-encrypted-restore --env-file "$dir/pg.env" "$pg")
for i in {1..60}; do docker exec "$id" pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
docker exec -i "$id" pg_restore --exit-on-error --no-owner --no-acl -U postgres -d support < "$dir/database.dump"
docker exec "$id" psql -AtX -U postgres -d support -v ON_ERROR_STOP=1 -c "select exists(select from pg_extension where extname='vector'),exists(select from tenants),to_regclass('action_proposals') is not null,to_regclass('integration_credentials') is not null" | grep -Fx 't|t|t|t' >/dev/null
printf 'Encrypted PostgreSQL, Redis and runtime key backup restored and verified.\n'
