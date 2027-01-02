# Your own server

## What you need

- A server with [Docker](https://docs.docker.com/engine/install/), 2 GB of memory and 10 GB of disk. At rest the three programs use about 450 MB together.
- A domain or subdomain that points at it, like `analytics.example.com`. Some ad blockers stop addresses with "analytics" in them: `stats.` or `hello.` counts more people.

## Install

```bash
git clone --depth 1 https://github.com/ranktape/ranktape.git
cd ranktape
./setup.sh stats.example.com
```

That writes `.env` with fresh secrets, fetches the app, starts it with ClickHouse and Postgres, and gets a certificate. Keep a copy of `.env`: a backup can't be read without its `APP_SECRET`.

Open the address and make the first account. It owns the server, and sign-up closes behind it. To let others in, invite them under Settings → Team. Without mail set up, you get a link to hand over yourself.

## You already run a web server

```bash
./setup.sh stats.example.com --own-proxy
```

RankTape then listens on `127.0.0.1:3300` only, and your own server passes visitors on. Two things matter: it must say where a visitor came from, and it must not hold answers back, or the live view stands still.

**nginx**

```nginx
server {
    listen 443 ssl;
    server_name stats.example.com;
    # ssl_certificate ...;
    # ssl_certificate_key ...;

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:3300;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

**Caddy**

```
stats.example.com {
    reverse_proxy 127.0.0.1:3300 {
        header_up X-Real-IP {remote_host}
        flush_interval -1
    }
}
```

**Traefik, Nginx Proxy Manager, or any proxy that runs in Docker itself** can't reach `127.0.0.1` of the host. Put it in the same network, and send the domain to `http://ranktape-app-1:3300`:

```bash
docker network connect ranktape_default <your proxy's container>
```

Both set `X-Real-IP` or `X-Forwarded-For` by themselves.

**Cloudflare** in front, or a Cloudflare Tunnel: set `TRUST_PROXY=cloudflare` in `.env` and run `docker compose up -d`.

To see whether it's right, open your website once from your phone. The visit should carry your own country. If everybody comes from nowhere, or many people count as one, `TRUST_PROXY` doesn't match what stands in front.

## Mail

Invites, alerts and reports go through any SMTP service:

```
SMTP_URL=smtps://user:password@smtp.example.com
EMAIL_FROM=RankTape <stats@example.com>
```

After a change in `.env`, run `docker compose up -d`.

## Google

For Search Console beside your visits, and "Continue with Google":

1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials), make an OAuth client of the type "Web application".
2. Add `https://stats.example.com/api/auth/google/callback` as a redirect address.
3. Switch on the Search Console API for the same project.
4. Put the two values into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

## Backups

```bash
./backup.sh                          # into backups/<date>
./restore.sh backups/20270101-120000
```

Run the first from cron, and copy the folder somewhere else:

```
0 3 * * * /home/you/ranktape/backup.sh >/dev/null
```

Or give `.env` an S3 bucket (`BACKUP_S3_URL`, `BACKUP_S3_KEY`, `BACKUP_S3_SECRET`) and RankTape writes there every day by itself.

## A new version

```bash
./update.sh
```

It makes a backup, fetches the newest version and starts it. [Releases](https://github.com/ranktape/ranktape/releases) say what changed. To stay on one, put it in `.env`: `RANKTAPE_VERSION=0.7.0`.

## Your own changes

Change the code, put `BUILD=1` in `.env` and run `./deploy/image.sh && docker compose up -d`. From then on `./update.sh` builds from your folder too. A new install does it with `./setup.sh --build`.

## Moving between your server and RankTape Cloud

Both ways, with everything: visits, sales, customers, goals, funnels and settings.

1. Where the website is now: Settings → Website → **Move** → make a link. It works for 24 hours, and whoever has it can fetch everything: treat it like a password.
2. Where it goes: add the website, then Settings → Website → **Move**, and paste the link.
3. Change the script's address on your website.

Hours that both servers counted stay as the new one has them, so nothing counts twice.

## When something is wrong

| What you see | What it is |
| --- | --- |
| "This server is set to …" under the sign-in | The address in your browser isn't `APP_URL` in `.env`. Use that one, or change it and run `docker compose up -d` |
| "This server already has its owner" | Someone made the first account. They can invite you. To open sign-up for all, set `SIGNUP_OPEN=1` |
| No visitors | Settings → Install checks your page and says what is missing |
| Many people count as one, or nobody has a country | `TRUST_PROXY` doesn't match what stands in front (see above) |
| The live view stands still | Your proxy holds answers back: `proxy_buffering off` in nginx |
| Anything else | `docker compose logs app`, and [open an issue](https://github.com/ranktape/ranktape/issues) with what it says |
