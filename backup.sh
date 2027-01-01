#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

name="$(date -u +%Y%m%d-%H%M%S)"
to="backups/$name"
umask 077
mkdir -p "$to"
docker compose exec -T postgres pg_dump -U ranktape -Fc ranktape >"$to/accounts.dump"
docker compose exec -T clickhouse sh -c 'clickhouse-client --user ranktape --password "$CLICKHOUSE_PASSWORD" --query "BACKUP DATABASE ranktape TO Disk('"'backups', '$name.zip'"')"' >/dev/null
docker compose cp "clickhouse:/backups/$name.zip" "$to/visits.zip" >/dev/null
docker compose exec -T clickhouse rm -f "/backups/$name.zip"
echo "Saved in $to ($(du -sh "$to" | cut -f1))"
