#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/.."
: "${SERVER_IMAGE:?}" "${WEB_IMAGE:?}" "${SERVER_ENV_FILE:?}"
for image in "$SERVER_IMAGE" "$WEB_IMAGE"; do
  [[ "$image" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]] || { echo 'An immutable image digest is required' >&2; exit 1; }
done
compose=(docker compose -p support-ai-origin -f docker-compose.origin.yml)
previous_image() {
  local container
  container=$("${compose[@]}" ps -q "$1")
  if [[ -n "$container" ]]; then docker inspect -f '{{.Config.Image}}' "$container"; fi
}
previous_server=$(previous_image server)
previous_web=$(previous_image web)
"${compose[@]}" pull
if ! "${compose[@]}" up -d --no-build --wait --wait-timeout 120; then
  if [[ "$previous_server" =~ @sha256:[0-9a-f]{64}$ && "$previous_web" =~ @sha256:[0-9a-f]{64}$ ]]; then
    SERVER_IMAGE="$previous_server" WEB_IMAGE="$previous_web" "${compose[@]}" up -d --no-build --wait --wait-timeout 120
  fi
  exit 1
fi
