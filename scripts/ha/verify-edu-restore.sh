#!/usr/bin/env bash
# Restore a fresh production dump to an isolated, disposable PostgreSQL on the Edu.
set -Eeuo pipefail
umask 077
revision=${1:?Supply the candidate application revision}
[[ $revision =~ ^[0-9a-f]{12}$ && $(hostname -s) == edu ]]
live=ai-support-widget-postgres-1
candidate=ai-support-widget-server:launch-$revision
if [[ -n ${RESTORE_SERVER_IMAGE:-} ]]; then
  [[ $RESTORE_SERVER_IMAGE =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]]
  candidate=$RESTORE_SERVER_IMAGE
fi
docker image inspect "$candidate" >/dev/null
active=$(basename "$(readlink -f /root/ai-support-releases/current)")
args=()
if [[ $active == launch-be3d77a93732 ]]; then args+=(--baseline-be3d77a93732); fi
dir=$(mktemp -d "/root/ops-backups/support-restore-${revision}-XXXXXX")
clone=support-restore-${dir##*-}
docker inspect "$live" --format '{{.State.Running}}' | grep -qx true
docker exec "$live" pg_dump -U aiwidget -d aiwidget --no-owner --no-acl -Fc > "$dir/support.dump"
(cd "$dir" && sha256sum support.dump > SHA256SUMS && sha256sum --status -c SHA256SUMS)
image=$(docker inspect "$live" --format '{{.Image}}')
secret=$(mktemp -d)
id=
cleanup() {
  if [[ -n $id ]]; then docker rm -fv "$id" >/dev/null; fi
  rm -f -- "$secret/pg.env" "$secret/migrate.env"
  rmdir "$secret"
}
trap cleanup EXIT
password=$(openssl rand -hex 32)
printf 'POSTGRES_PASSWORD=%s\nPOSTGRES_DB=support\n' "$password" > "$secret/pg.env"
printf 'DATABASE_URL=postgres://postgres:%s@127.0.0.1:5432/support\n' "$password" > "$secret/migrate.env"
unset password
# The clone has only loopback and a private, anonymous volume removed after verification.
id=$(docker run -d --network none --name "$clone" --label purpose=support-restore-check --env-file "$secret/pg.env" "$image")
for _ in {1..90}; do
  if docker exec "$id" pg_isready -U postgres -h 127.0.0.1 -q; then break; fi
  sleep 1
done
docker exec -i "$id" pg_restore --exit-on-error --no-owner --no-acl -U postgres -d support < "$dir/support.dump"
check() { docker exec "$id" psql -XAt -v ON_ERROR_STOP=1 -U postgres -d support -c "$1"; }
pre=$(check "select (select count(*) from tenants),(select count(*) from cases),(select count(*) from messages),(select count(*) from action_proposals),(select count(*) from integration_credentials)")
docker run --rm --network "container:$id" --env-file "$secret/migrate.env" "$candidate" node ops/migrate.mjs "${args[@]}"
after=$(check "select (select count(*) from tenants),(select count(*) from cases),(select count(*) from messages),(select count(*) from action_proposals),(select count(*) from integration_credentials)")
[[ $pre == "$after" ]]
[[ $(check "select exists(select from pg_extension where extname='vector') and exists(select from support_schema_migrations where name='011-origin-readiness.sql')") == t ]]
printf 'Restore and candidate migration verified. Data counts match. Backup: %s\n' "$dir"
