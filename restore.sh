#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

from="${1:-}"
[ -f "$from/accounts.dump" ] && [ -f "$from/visits.zip" ] || { echo "./restore.sh backups/20270101-120000" >&2; exit 1; }
read -r -p "Everything on this server is replaced by $from. Type yes to go on: " sure
[ "$sure" = "yes" ] || exit 1

docker compose stop app
docker compose exec -T postgres pg_restore -U ranktape -d ranktape --clean --if-exists <"$from/accounts.dump"
docker compose cp "$from/visits.zip" clickhouse:/backups/restore.zip >/dev/null
docker compose exec -T -u root clickhouse chown clickhouse:clickhouse /backups/restore.zip
docker compose exec -T clickhouse sh -c 'clickhouse-client --user ranktape --password "$CLICKHOUSE_PASSWORD" --multiquery --query "DROP DATABASE IF EXISTS ranktape SYNC; RESTORE DATABASE ranktape FROM Disk('"'backups', 'restore.zip'"')"' >/dev/null
docker compose exec -T clickhouse rm -f /backups/restore.zip
docker compose up -d
echo "Restored from $from."
