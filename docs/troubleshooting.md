# When something is wrong

Start with what the server says about itself. On the server:

```bash
docker compose logs app --tail 100
curl -s localhost:3300/api/health
```

From outside, `/api/health` only says whether it is well, which is what a monitor needs. On the server, or signed in as its owner, it says everything.

| In `/api/health` | What it means |
| --- | --- |
| `"ok":false` | a database doesn't answer, or visits haven't been saved for a while |
| `savesStuckS` | seconds since a visit could last be saved. Above 0 they wait, and nothing is lost yet |
| `pendingRows` | rows waiting to be saved |
| `lostRows` | rows that are gone. Should be 0: see [Visits lost](#visits-lost) |
| `unbalanced` | visits nobody can account for. Should be 0: see [Visits don't add up](#visits-dont-add-up) |
| `diskFreePct` | how much of the disk of the visits is free |
| `reads` | how many questions ClickHouse is answering, how many wait, how many were told to come back |
| `jobs` | work in the background, and what failed |

## Nobody can sign in

- **No code arrives.** Without mail set up (`SMTP_URL`, `EMAIL_FROM`) nothing is sent. Every letter is written to a file instead, and the code or link is in it: `docker compose exec app tail -40 /data/outbox.log`.
- **"This server is set to …"** The address in your browser isn't `APP_URL` in `.env`. Use that one, or change it and run `docker compose up -d`.
- **"This server already has its owner."** Somebody made the first account. They can invite you, or set `SIGNUP_OPEN=1`.

## No visits

Settings → Install opens your page and says what is missing. Most often it is one of these:

- The script's address answers, but the page has a Content-Security-Policy that doesn't allow it. The check names the line to add.
- An ad blocker. Look at it from a phone, or give the script [an address of its own](self-hosting.md).
- `data-site` names another website than the one in RankTape.
- You opened the page with a program. A browser driven by a script counts as a robot.

## Everybody comes from nowhere

Or many people count as one. `TRUST_PROXY` in `.env` doesn't match what stands in front of the server: `door` for the https that comes along, `proxy` for your own nginx or Traefik, `cloudflare` for a proxied domain or a tunnel, `none` for nobody. [More on that](self-hosting.md#you-already-run-a-web-server).

## The live view stands still

Your proxy holds answers back. In nginx: `proxy_buffering off`.

## Visits lost

While ClickHouse is down, visits wait: 20,000 rows in memory, then on disk in `/data`, for as long as the disk has room. They are saved when it is back, with the time they happened. The log then says `[spool]`.

`lostRows` above 0 means the database and the disk failed at the same time, and more than 50,000 rows were waiting. The log says `LOST`, with the number. They can't be brought back. Make room on the disk first, then look at why ClickHouse stopped: `docker compose logs clickhouse --tail 100`.

## Visits don't add up

Every hour, for every website, what arrived has to equal what was kept out, repeated, pinged and counted. When it doesn't, `unbalanced` is above 0 and the log says `[ledger]`. That is a mistake in RankTape, not in your setup. Please [tell us](https://github.com/ranktape/ranktape/issues), with the line from the log and this table of the last day:

```bash
docker compose exec clickhouse sh -c 'clickhouse-client --user ranktape --password "$CLICKHOUSE_PASSWORD" --query "
  SELECT hour, kind, sum(n) FROM ranktape.ingest_ledger WHERE hour > now() - INTERVAL 1 DAY
  GROUP BY hour, kind ORDER BY hour, kind FORMAT PrettyCompact"'
```

## The analytics disk is filling up

Below 20% or 15 GB free, whichever is less, recordings wait and visits go on. To see what takes the room:

```bash
docker compose exec clickhouse sh -c 'clickhouse-client --user ranktape --password "$CLICKHOUSE_PASSWORD" --query "
  SELECT table, formatReadableSize(sum(bytes_on_disk)) AS size FROM system.parts WHERE active GROUP BY table ORDER BY sum(bytes_on_disk) DESC FORMAT PrettyCompact"'
```

Recordings go by themselves after 30 days, clicks after six months. Old backups in `backups/` don't. `ROOM_KEPT_GB` in `.env` sets another line than 15.

## "Busy"

Reports wait in one line, so that a slow one can't hold up the others or the saving of visits. A question that would wait longer than about ten seconds is told to come back, and the dashboard asks again by itself. If that lasts for minutes and the server has processors to spare, raise `CLICKHOUSE_READS_AT_ONCE` in `.env` (24, never above 32).

## A signed-in person shows as "User 3F9A2C"

Names and emails are sealed for your key. Settings → Recordings → **Only make my key** if you have none yet: from then on names are kept. If you have one, this browser doesn't know it: paste it once, in the same place. Nobody can open them for you.

## After an update

- **Something broke.** `./restore.sh backups/<the newest>` brings the data back, and `RANKTAPE_VERSION=<the version before>` in `.env` with `docker compose up -d` the program.
- **Everybody has to sign in again.** Only once, from 0.6.0 to 0.7.0.

## None of these

[Open an issue](https://github.com/ranktape/ranktape/issues) with the version (Settings, or `/api/health`) and what the log says. Leave out addresses and keys.
