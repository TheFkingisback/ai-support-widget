#!/usr/bin/env bash
set -euo pipefail

# Sentinel-Infrastructure release fdc7a5475ae5c66b6e77a1c48026fd4edda8874c on EDU.
# Tag the verified local image for Support-AI without rebuilding cloudflared.
image=sentinel-infra/cloudflared@sha256:b3a5026fc02ca9143124f2f68b9ee6ccbbab1b54bc041015596e8f087ec19b08
test "$(docker image inspect --format '{{.Config.User}}' "$image")" = 65532:65532
docker run --rm --pull never --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges "$image" --version >&2

# The upstream version string stays the same across dependency rebuilds.
container=$(docker create --pull never --network none "$image" --version)
trap 'docker rm "$container" >/dev/null' EXIT
docker cp "$container:/usr/local/bin/cloudflared" - | tar -xO \
  | LC_ALL=C grep -aF $'dep\tgo.opentelemetry.io/otel/exporters/otlp/otlptrace\tv1.48.0\t' >/dev/null
printf '%s\n' "$image"
