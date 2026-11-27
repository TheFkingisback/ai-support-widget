#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ! -d "$PGDATA" ]]; then
  temp=$(mktemp -d "$(dirname "$PGDATA")/.base-XXXXXX")
  chown postgres:postgres "$temp"
  trap 'rm -rf -- "$temp"' EXIT
  gosu postgres pg_basebackup -d "host=support-source port=5432 user=support_geo_rep application_name=$REPLICA_NAME passfile=/run/support/pgpass sslmode=disable" -D "$temp" -R -X stream --checkpoint=spread
  mv -T "$temp" "$PGDATA"
  trap - EXIT
fi
test -f "$PGDATA/PG_VERSION"
exec gosu postgres postgres -D "$PGDATA"
