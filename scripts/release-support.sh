#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

release=$(cd "$(dirname "$0")/.." && pwd -P)
root=/root/ai-support-releases
[[ "$release" == "$root/"* && "$release" != "$root/current" && "$release" != "$root/current-web" ]]
id=$(basename "$release")
[[ "$id" =~ ^launch-[a-f0-9]{7,40}$ ]]

exec 9>"$root/.support-release.lock"
flock -n 9
old_server=$(readlink -f "$root/current")
old_web=$(readlink -f "$root/current-web")
private_env=$(readlink -f "$old_server/.env.prod")
mail_env=/root/ai-support-secrets/workspaces.env
[[ -f "$private_env" ]]

project=ai-support-widget
server_image="$project-server:$id"
web_image="$project-web:$id"
domain=$(grep -E '^DOMAIN=' "$private_env" | cut -d= -f2-)
domain=${domain#\'}
domain=${domain%\'}
domain=${domain#\"}
domain=${domain%\"}
[[ "$domain" == support-ai.pontes.uk ]]
python3 "$release/scripts/verify-assets.py"

if [[ -n ${RELEASE_SERVER_IMAGE:-} || -n ${RELEASE_WEB_IMAGE:-} ]]; then
  for image in "${RELEASE_SERVER_IMAGE:-}" "${RELEASE_WEB_IMAGE:-}"; do
    [[ "$image" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]] || { echo 'Both prepared image digests are required' >&2; exit 1; }
    docker image inspect "$image" >/dev/null
  done
  server_image=$RELEASE_SERVER_IMAGE
  web_image=$RELEASE_WEB_IMAGE
else
  docker build -t "$server_image" -f "$release/Dockerfile.server" "$release"
  docker build -t "$web_image" --build-arg "NEXT_PUBLIC_API_URL=https://$domain" -f "$release/Dockerfile.web" "$release"
fi

# Check the new web image on a temporary loopback port before replacing production.
candidate=$(docker run -d --rm --publish 127.0.0.1::3000 "$web_image")
stop_candidate() { docker stop "$candidate" >/dev/null 2>&1 || true; }
trap stop_candidate EXIT
address=$(docker port "$candidate" 3000/tcp)
if ! curl -fsS --retry 15 --retry-all-errors --retry-delay 1 --max-time 5 "http://$address/" > /dev/null; then
  docker logs --tail 30 "$candidate"
  exit 1
fi
curl -fsS "http://$address/signup" > /dev/null
curl -fsS "http://$address/integration-v4/sr-Cyrl/INICIAR.html" > /dev/null
curl -fsS "http://$address/downloads/sr-Latn/ai-support-starter.zip" > /dev/null
starter_url="http://$address/downloads/ai-support-starter.zip"
redirect=$(curl -fsS -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Accept-Language: sr' "$starter_url")
[[ "$redirect" == "307 http://$address/downloads/sr-Cyrl/ai-support-starter.zip" ]]
curl -fsSL -H 'Accept-Language: sr' "$starter_url" | cmp - "$release/web/public/downloads/sr-Cyrl/ai-support-starter.zip"
stop_candidate
trap - EXIT

[[ "${1:-}" == '--activate' ]] || exit 0
[[ "$(readlink -f "$root/current")" == "$old_server" && "$(readlink -f "$root/current-web")" == "$old_web" ]]
db_id=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=postgres)
server_id=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=server)
web_id=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=web)
redis_id=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=redis)
[[ -n "$db_id" && -n "$server_id" && -n "$web_id" && -n "$redis_id" ]]

backup="/root/ops-backups/$id"
mkdir -p "$backup"
docker exec "$db_id" pg_dump -U aiwidget -d aiwidget -Fc > "$backup/database.dump"
docker exec -i "$db_id" pg_restore -l < "$backup/database.dump" > "$backup/database.contents"
docker tag "$(docker inspect -f '{{.Image}}' "$server_id")" "$project-server:before-$id"
docker tag "$(docker inspect -f '{{.Image}}' "$web_id")" "$project-web:before-$id"
printf 'services:\n  server:\n    image: %s\n  web:\n    image: %s\n' "$server_image" "$web_image" > "$release/images.override.yml"
printf 'services:\n  server:\n    image: %s\n  web:\n    image: %s\n' "$project-server:before-$id" "$project-web:before-$id" > "$backup/rollback.override.yml"
if [[ ! -L "$release/.env.prod" ]]; then ln -s "$private_env" "$release/.env.prod"; fi

compose=(docker compose -p "$project" --env-file "$private_env")
if [[ -f "$mail_env" ]]; then compose+=(--env-file "$mail_env"); fi

baseline=()
if [[ "$(basename "$old_server")" == launch-be3d77a93732 ]]; then baseline+=(--baseline-be3d77a93732); fi
"${compose[@]}" -f "$release/docker-compose.prod.yml" -f "$release/images.override.yml" \
  run --rm --no-deps -T server node ops/migrate.mjs "${baseline[@]}"
docker exec "$redis_id" redis-cli CONFIG SET appendonly yes maxmemory-policy noeviction maxmemory 0 | grep -qx OK

activate() {
  "${compose[@]}" -f "$release/docker-compose.prod.yml" \
    -f "$release/images.override.yml" up -d --no-deps --no-build --wait --wait-timeout 120 server web &&
  curl -fsS http://127.0.0.1:3005/api/health > /dev/null &&
  curl -fsS http://127.0.0.1:3005/api/workspace/availability > /dev/null &&
  curl -fsS http://127.0.0.1:3006/ > /dev/null
}
rollback() {
  local previous=()
  if [[ -f "$old_server/docker-compose.actions.yml" && -f /root/ai-support-secrets/actions.env ]]; then
    previous+=(--env-file /root/ai-support-secrets/actions.env -f "$old_server/docker-compose.actions.yml")
  fi
  "${compose[@]}" -f "$old_server/docker-compose.prod.yml" "${previous[@]}" \
    -f "$backup/rollback.override.yml" up -d --no-deps --no-build --wait --wait-timeout 120 server web
}
if ! activate; then
  rollback
  exit 1
fi
for pointer in current current-web; do
  ln -s "$release" "$root/$pointer.$id"
  mv -Tf "$root/$pointer.$id" "$root/$pointer"
done
printf 'Activated %s on https://%s\n' "$id" "$domain"
