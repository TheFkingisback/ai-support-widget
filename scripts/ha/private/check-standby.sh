#!/usr/bin/env bash
# Exercises only the disposable standby attached to the named private data project.
set -Eeuo pipefail
cd "$(dirname "$0")"
test -f private/support-rehearsal-v1
dc=(docker compose --env-file data.env -f data.yml)
id=$("${dc[@]}" ps -q standby)
[[ -n $id && $(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$id") == support-private-data ]]
[[ $(docker inspect --format '{{.State.Paused}}' "$id") == false ]]
test_url() {
  curl --noproxy '*' --max-time 8 --silent --output /dev/null --write-out '%{http_code}' --resolve support-ai.pontes.uk:22443:127.0.0.1 --cacert private/public-ca.crt "https://support-ai.pontes.uk:22443/api/$1"
}
await_code() {
  local until=$((SECONDS+35))
  until [[ $(test_url ready) == "$1" ]]; do (( SECONDS < until )) || return 1; sleep 1; done
}
await_code 200
stamp=$SECONDS
trap 'docker unpause "$id" >/dev/null || true' EXIT
docker pause "$id" >/dev/null
await_code 503
down=$((SECONDS-stamp))
[[ $(test_url health) == 200 ]]
docker unpause "$id" >/dev/null
trap - EXIT
stamp=$SECONDS
await_code 200
printf 'Independent liveness 200. Readiness became 503 after %ss and returned to 200 after %ss.\n' "$down" "$((SECONDS-stamp))"
