#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
secret() { LC_ALL=C tr -dc 'a-zA-Z0-9' </dev/urandom | head -c 48 || true; }

busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

domain=""
proxy=""
build=""
for arg in "$@"; do
  case "$arg" in
    -h|--help)
      echo "./setup.sh analytics.example.com               on a server: https comes with it"
      echo "./setup.sh analytics.example.com --own-proxy   you already run nginx, Traefik, Caddy or a tunnel"
      echo "./setup.sh                                     on this computer, http://localhost:3300"
      echo "  --build                                      build it from this folder, for your own changes"
      exit 0 ;;
    --own-proxy) proxy="yes" ;;
    --build) build="1" ;;
    -*) stop "I don't know $arg. Try ./setup.sh --help" ;;
    *) domain="$arg" ;;
  esac
done
[ -z "$proxy" ] || [ -n "$domain" ] || stop "Say the domain too: ./setup.sh analytics.example.com --own-proxy"

command -v docker >/dev/null || stop "Docker is missing. Install it first: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || stop "Docker Compose is missing. It comes with Docker 20.10 and newer."
docker info >/dev/null 2>&1 || stop "Docker isn't running, or this user may not use it. Start it, or run this with sudo."

if [ -f .env ]; then
  say ".env is there already, so its settings and secrets stay as they are."
else
  if [ -n "$domain" ]; then
    domain="$(printf '%s' "$domain" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##')"
    printf '%s' "$domain" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$' || stop "\"$domain\" doesn't look like a domain. Try analytics.example.com."
    url="https://$domain"
    if [ -n "$proxy" ]; then
      profiles=""
      trust="proxy"
    else
      busy 80 || busy 443 && stop "Something already answers on port 80 or 443 here. If that is your own web server, run: ./setup.sh $domain --own-proxy"
      profiles="https"
      trust="door"
    fi
  else
    url="http://localhost:3300"
    profiles=""
    trust="none"
  fi
  umask 077
  sed -e "s#^APP_URL=.*#APP_URL=$url#" \
      -e "s#^DOMAIN=.*#DOMAIN=${domain:-localhost}#" \
      -e "s#^COMPOSE_PROFILES=.*#COMPOSE_PROFILES=$profiles#" \
      -e "s#^TRUST_PROXY=.*#TRUST_PROXY=$trust#" \
      -e "s#^BUILD=.*#BUILD=$build#" \
      -e "s#^APP_SECRET=.*#APP_SECRET=$(secret)#" \
      -e "s#^POSTGRES_PASSWORD=.*#POSTGRES_PASSWORD=$(secret)#" \
      -e "s#^CLICKHOUSE_PASSWORD=.*#CLICKHOUSE_PASSWORD=$(secret)#" \
      .env.example >.env
  say "Wrote .env with new secrets. Keep a copy of it: backups can't be read without APP_SECRET."
fi

say "Fetching RankTape and its two databases."
./deploy/image.sh
docker compose up -d

url="$(sed -n 's/^APP_URL=//p' .env)"
printf 'Waiting for RankTape'
for _ in $(seq 1 90); do
  if docker compose exec -T app bun -e "fetch('http://127.0.0.1:3300/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; then
    say "RankTape runs at $url"
    [ -z "$proxy" ] || echo "Send $domain to http://127.0.0.1:${PORT_ON_HOST:-3300} in your proxy. docs/self-hosting.md has the lines for nginx, Traefik and Caddy."
    echo "Open it and make the first account: it owns this server, and sign-up closes behind it."
    exit 0
  fi
  printf '.'
  sleep 2
done
stop "It didn't answer within three minutes. Look at: docker compose logs app"
