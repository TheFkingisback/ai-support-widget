#!/usr/bin/env bash
# Each remaining host backs up its own replicated state and application keys.
set -Eeuo pipefail
umask 077
cd /opt/support-ai-live
exec 9>backup-fkb.lock
flock -n 9 || exit 0
stamp=$(date -u +%Y%m%dT%H%M%SZ)
base=backups/periodic
mkdir -p "$base"
dir=$(mktemp -d)
rdb="/tmp/support-fkb-$stamp.rdb"
cleanup() {
  docker exec support-live-redis rm -f -- "$rdb" >/dev/null || true
  rm -f -- "$base/$stamp.cms.part"
  rm -rf -- "$dir"
}
trap cleanup EXIT
if [[ -f /var/lib/sentinel-commercial-cutovers/supportai/20261128/exposed.json ]]; then
  pg() { docker exec -u postgres sentinel-infrastructure-postgres-1 "$@"; }
  [[ "$(pg psql -XAtqw -d supportai -c 'SELECT system_identifier FROM pg_control_system()')" == 7712954791915974684 ]]
  pg psql -XAtqw -d supportai -c 'SELECT CASE WHEN pg_is_in_recovery() THEN pg_last_wal_replay_lsn() ELSE pg_current_wal_flush_lsn() END' > "$dir/postgres-position"
  pg pg_dump -d supportai -Fc --no-owner --no-acl > "$dir/database.dump"
  /usr/bin/python3 -IB /opt/sentinel-infrastructure/operations/commercial-cutovers/support_redis_backup.py "$dir/redis.rdb" > "$dir/redis-position"
  cp app/runtime.env "$dir/runtime.env"
  printf '\n' >> "$dir/runtime.env"
  cat /var/lib/sentinel-commercial-cutovers/supportai/20261128/runtime.env >> "$dir/runtime.env"
  printf 'REQUIRE_SYNC_STANDBY=0\nREQUIRE_ACTION_REPLAY=1\nDURABLE_TURN_QUEUE=1\n' >> "$dir/runtime.env"
else
pg() { docker exec support-live-pg "$@"; }
pg psql -U aiwidget -d aiwidget -AtXq -c 'select case when pg_is_in_recovery() then pg_last_wal_replay_lsn() else pg_current_wal_flush_lsn() end' > "$dir/postgres-position"
test -s "$dir/postgres-position"
pg pg_dump -U aiwidget -d aiwidget -Fc --no-owner --no-acl > "$dir/database.dump"
docker exec -i support-live-redis sh -ec 'read -r REDISCLI_AUTH; export REDISCLI_AUTH; redis-cli INFO replication | grep -E "^(role|master_repl_offset|slave_repl_offset|master_link_status):"' < target.redis > "$dir/redis-position"
docker exec -i support-live-redis sh -ec 'read -r REDISCLI_AUTH; export REDISCLI_AUTH; redis-cli --rdb "$1"' sh "$rdb" < target.redis >/dev/null
docker cp "support-live-redis:$rdb" "$dir/redis.rdb"
cp app/runtime.env "$dir/runtime.env"
fi
(cd "$dir" && sha256sum database.dump redis.rdb runtime.env postgres-position redis-position > SHA256SUMS)
tar -C "$dir" -cf - database.dump redis.rdb runtime.env postgres-position redis-position SHA256SUMS |
  openssl cms -encrypt -binary -aes-256-gcm -outform DER -out "$base/$stamp.cms.part" fkb1-backup.crt fkb2-backup.crt
mv "$base/$stamp.cms.part" "$base/$stamp.cms"
(cd "$base" && sha256sum "$stamp.cms" > "$stamp.sha256")
# Retention applies exclusively to the hourly archives produced by this script.
find "$base" -maxdepth 1 -type f \( -name '????????T??????Z.cms' -o -name '????????T??????Z.sha256' \) -mtime +7 -delete
printf 'Backup complete %s\n' "$stamp"
