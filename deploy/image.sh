#!/usr/bin/env bash
# Gets the app: the ready-made image, or one built here when BUILD=1 is in .env or there is none for this kind of computer.
set -euo pipefail
cd "$(dirname "$0")/.."

setting() { sed -n "s/^$1=//p" .env | tail -1; }
image="ghcr.io/ranktape/ranktape:$(v="$(setting RANKTAPE_VERSION)"; echo "${v:-latest}")"

if [ "$(setting BUILD)" != "1" ] && docker pull -q "$image" 2>/dev/null; then exit 0; fi
echo "Building it here. That takes a few minutes."
docker compose build app
