#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

./backup.sh
git pull --ff-only
./deploy/image.sh
docker compose up -d
docker image prune -f >/dev/null
echo "Updated. If something is wrong: ./restore.sh brings the backup back; to run an older version, put RANKTAPE_VERSION=<the version> in .env."
