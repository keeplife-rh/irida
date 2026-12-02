#!/usr/bin/env bash
# The docker runner's gate on the real internet. Runs the docker tests from a Linux container that talks to the host's
# dockerd, with gate sockets in a docker volume, so the sidecar can reach them (Docker Desktop cannot pass unix sockets
# through folders shared from macOS).
#   bash test/e2e-docker.sh
set -euo pipefail
R=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd); V=/var/lib/docker/volumes/irida-gates/_data
docker volume create irida-gates >/dev/null; docker volume create irida-dcli >/dev/null
docker run --rm --entrypoint cp -v irida-dcli:/out docker:cli /usr/local/bin/docker /out/
docker pull -q node:22-slim >/dev/null; docker pull -q python:3.12-slim >/dev/null
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v irida-dcli:/opt/dcli -v irida-gates:$V -v "$R:$R" -w "$R" \
  -e PATH=/opt/dcli:/usr/local/bin:/usr/bin:/bin -e IRIDA_TEST_DOCKER=1 -e IRIDA_TEST_GATES=$V node:24-bookworm \
  node --test --test-name-pattern="docker" test/cloud.test.js
