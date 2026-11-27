#!/usr/bin/env bash
# Reinstall the replication-only Redis identity if the legacy source restarts.
set -Eeuo pipefail
cd /opt/support-ai-live
name=ai-support-widget-redis-1
[[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$name") == ai-support-widget ]]
if docker exec "$name" redis-cli --raw ACL USERS | tr -d '\r' | grep -Fx support_geo_rep >/dev/null; then exit 0; fi
hash=$(tr -d '\n' < replication.redis | sha256sum | cut -d' ' -f1)
printf '#%s' "$hash" | docker exec -i "$name" redis-cli -x ACL SETUSER support_geo_rep reset on -@all +ping +replconf +psync | tr -d '\r' | grep -Fx OK >/dev/null
