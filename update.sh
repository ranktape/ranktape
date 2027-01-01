#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

./backup.sh
git pull --ff-only
docker compose up -d --build
docker image prune -f >/dev/null
echo "Updated. If something is wrong: git checkout the version before, run docker compose up -d --build, and restore the backup."
