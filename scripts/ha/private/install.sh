#!/usr/bin/env bash
# Install an isolated single-host rehearsal. All published ports bind to loopback.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")"
revision=${1:-}
[[ $revision =~ ^[0-9a-f]{12}$ ]]
[[ $PWD == /opt/support-ai-private && $(id -u) == 0 ]]
exec 9>.install.lock
flock -n 9
pin() {
  docker pull "$1" >&2
  docker image inspect --format '{{index .RepoDigests 0}}' "$1"
}
if [[ ! -f data.env ]]; then
  pg=$(pin pgvector/pgvector:pg16)
  redis=$(pin redis:7-alpine)
  nginx=$(pin nginx:stable-alpine)
  registry=$(pin registry:2)
  printf 'POSTGRES_IMAGE=%s\nREDIS_IMAGE=%s\nNGINX_IMAGE=%s\nREGISTRY_IMAGE=%s\n' "$pg" "$redis" "$nginx" "$registry" > data.env.new
  mv data.env.new data.env
fi
set -a
source data.env
set +a
python3 bootstrap.py
openssl verify -x509_strict -purpose sslserver -CAfile private/public-ca.crt private/ingress/tls.crt >/dev/null
dc=(docker compose --env-file data.env -f data.yml)
"${dc[@]}" up -d db cache
pg() { "${dc[@]}" exec -T -u postgres db psql -X -Atq -v ON_ERROR_STOP=1 -d support "$@"; }
until_ready() {
  local limit=$((SECONDS+180))
  until "$@"; do
    if (( SECONDS >= limit )); then echo "Timed out waiting for service" >&2; return 1; fi
    sleep 2
  done
}
initialized() { [[ $(pg -c "select count(*) from pg_roles where rolname='support_rep'" 2>/dev/null || true) == 1 ]] && "${dc[@]}" exec -T -u postgres db pg_isready -h 127.0.0.1 -q; }
until_ready initialized
"${dc[@]}" up -d standby cache-replica
streaming() { [[ $(pg -c "select count(*) from pg_stat_replication where application_name='support_standby' and state='streaming'") == 1 ]]; }
until_ready streaming
pg -c "alter system set synchronous_standby_names='FIRST 1 (support_standby)'"
pg -c 'select pg_reload_conf()'
synced() { [[ $(pg -c "select count(*) from pg_stat_replication where sync_state='sync'") == 1 ]]; }
until_ready synced
redis_synced() {
  "${dc[@]}" exec -T cache-replica sh -ec '
    export REDISCLI_AUTH="$(sed -n "s/^requirepass //p" /run/support/redis.conf)"
    redis-cli --tls --cacert /run/support/ca.crt -h cache-replica INFO replication |
      tr -d "\r" | grep -qx master_link_status:up'
}
until_ready redis_synced
if ! docker container inspect support-private-registry >/dev/null 2>&1; then
  docker run -d --name support-private-registry --restart unless-stopped -p 127.0.0.1:22540:5000 -v support-private-registry:/var/lib/registry "$REGISTRY_IMAGE" >/dev/null
fi
[[ $(docker port support-private-registry 5000/tcp) == 127.0.0.1:22540 ]]
declare -A images
for component in server web; do
  ref=127.0.0.1:22540/support/$component
  docker tag "support-private/$component:$revision" "$ref:$revision"
  docker push "$ref:$revision" > "push-$component.log"
  digest=$(sed -nE 's/.*digest: (sha256:[0-9a-f]{64}).*/\1/p' "push-$component.log" | tail -1)
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  images[$component]="$ref@$digest"
done
export SERVER_IMAGE=${images[server]} WEB_IMAGE=${images[web]} SERVER_ENV_FILE=$PWD/private/runtime.env
docker run --rm --network support-private-data --env-file private/migrate.env -v "$PWD/private/public-ca.crt:/opt/support/ca.crt:ro" "$SERVER_IMAGE" node ops/migrate.mjs
pg <<'SQL'
GRANT USAGE ON SCHEMA public TO support_app;
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO support_app', tablename)
FROM pg_tables WHERE schemaname='public' AND tablename<>'support_schema_migrations' \gexec
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO support_app;
SQL
printf 'SERVER_IMAGE=%s\nWEB_IMAGE=%s\nSERVER_ENV_FILE=%s\nAPI_PORT=22305\nWEB_PORT=22306\nNGINX_IMAGE=%s\n' "$SERVER_IMAGE" "$WEB_IMAGE" "$SERVER_ENV_FILE" "$NGINX_IMAGE" > candidate.env
origin=(docker compose --project-name support-private-origin --env-file candidate.env -f docker-compose.origin.yml -f origin.yml)
if ! "${origin[@]}" up -d --wait --wait-timeout 120; then
  if [[ -f release.env ]]; then
    env -u SERVER_IMAGE -u WEB_IMAGE docker compose --project-name support-private-origin --env-file release.env -f docker-compose.origin.yml -f origin.yml up -d --wait
  fi
  exit 1
fi
curl --noproxy '*' --resolve support-ai.pontes.uk:22443:127.0.0.1 --cacert private/public-ca.crt -fsS https://support-ai.pontes.uk:22443/api/ready
if [[ -f release.env ]] && ! cmp -s release.env candidate.env; then cp -p release.env previous.env; fi
mv candidate.env release.env
printf '\nPrivate origin ready at commit %s.\n' "$revision"
