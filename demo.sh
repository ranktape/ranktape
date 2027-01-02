#!/usr/bin/env bash
# A made-up shop to look around in, on this computer. It shares nothing with a real RankTape beside it.
#
#   ./demo.sh           starts it
#   ./demo.sh --build   the same, built from this folder
#   ./demo.sh off       stops it and removes everything it made
set -euo pipefail
cd "$(dirname "$0")"

stop() { printf '\n%s\n' "$*" >&2; exit 1; }
secret() { LC_ALL=C tr -dc 'a-zA-Z0-9' </dev/urandom | head -c 48 || true; }
busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
compose() { docker compose --env-file .env.demo -p ranktape-demo "$@"; }

command -v docker >/dev/null || stop "Docker is missing. Install it first: https://docs.docker.com/engine/install/"
docker info >/dev/null 2>&1 || stop "Docker isn't running, or this user may not use it. Start it, or run this with sudo."

if [ "${1:-}" = "off" ]; then
  [ -f .env.demo ] || echo "ENV_FILE=.env.demo" >.env.demo
  compose down -v --remove-orphans 2>/dev/null
  rm .env.demo
  echo "The demo is gone."
  exit 0
fi
[ -z "${1:-}" ] || [ "$1" = "--build" ] || stop "I don't know $1. Use ./demo.sh, ./demo.sh --build or ./demo.sh off."

if [ ! -f .env.demo ]; then
  port=3300
  while busy "$port"; do port=$((port + 1)); done
  umask 077
  cat >.env.demo <<END
ENV_FILE=.env.demo
APP_URL=http://localhost:$port
PORT_ON_HOST=$port
DEMO_LOGIN=1
TRUST_PROXY=cloudflare
APP_SECRET=$(secret)
POSTGRES_PASSWORD=$(secret)
CLICKHOUSE_PASSWORD=$(secret)
END
  new=1
fi

if [ "${1:-}" = "--build" ] || ! docker pull -q ghcr.io/ranktape/ranktape:latest 2>/dev/null; then
  echo "Building it here. That takes a few minutes."
  compose build app
fi
if [ -n "${new:-}" ]; then
  echo "Making 90 days of visits and sales for a shop that doesn't exist."
  compose run --rm app bun scripts/demo/seed.ts
fi
compose up -d --wait
# People who don't exist, from all over the world, so the globe isn't empty. They say where they are the way Cloudflare does.
compose exec -d app bun scripts/demo/visitors.ts

echo
echo "Look around: $(sed -n 's/^APP_URL=//p' .env.demo)/?demo"
echo "Done with it: ./demo.sh off"
