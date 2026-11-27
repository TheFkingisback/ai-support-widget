#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/.."
: "${REGISTRY_PREFIX:?Supply the registry and repository prefix}" "${DOMAIN:?Supply the public Support-AI hostname}"
python3 scripts/verify-assets.py
revision=$(git rev-parse --verify HEAD)
directory=$(mktemp -d)
trap 'rm -f "$directory/server.json" "$directory/web.json"; rmdir "$directory"' EXIT
for component in server web; do
  args=()
  if [[ "$component" == web ]]; then args+=(--build-arg "NEXT_PUBLIC_API_URL=https://$DOMAIN"); fi
  image="$REGISTRY_PREFIX/$component"
  docker buildx build --push -t "$image:$revision" -f "Dockerfile.$component" \
    --metadata-file "$directory/$component.json" "${args[@]}" .
  digest=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["containerimage.digest"])' "$directory/$component.json")
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  printf '%s_IMAGE=%s@%s\n' "${component^^}" "$image" "$digest"
done
