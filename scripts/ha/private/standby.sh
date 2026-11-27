#!/usr/bin/env bash
set -euo pipefail
if [[ ! -d "$PGDATA" ]]; then
  tmp=$(mktemp -d "$(dirname "$PGDATA")/.clone-XXXXXX")
  trap 'rm -rf -- "$tmp"' EXIT
  chown postgres:postgres "$tmp"
  gosu postgres pg_basebackup -d 'host=db dbname=support user=support_rep passfile=/run/support/pgpass sslmode=verify-full sslrootcert=/run/support/ca.crt application_name=support_standby' -D "$tmp" -R -X stream -c fast
  mv -T "$tmp" "$PGDATA"
  trap - EXIT
fi
test -f "$PGDATA/PG_VERSION"
exec gosu postgres postgres -D "$PGDATA" -c ssl=on -c ssl_cert_file=/run/support/tls.crt -c ssl_key_file=/run/support/tls.key
