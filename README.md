<h1 align="center">RankTape</h1>

<p align="center"><b>The open-source alternative to Google Analytics that also tells you what to do next.</b><br>
Visitors, sales, Google and AI answers in one dashboard, on your own server. No cookies.</p>

<p align="center">
<a href="https://ranktape.com/demo/">Live demo</a> ·
<a href="#run-it">Run it</a> ·
<a href="docs/self-hosting.md">Self-hosting guide</a> ·
<a href="https://ranktape.com">RankTape Cloud</a> ·
<a href="#connect-your-ai">MCP</a>
</p>

![The dashboard: visitors, revenue and where they came from](docs/images/home.webp)

## Run it

You need a computer or a small server with [Docker](https://docs.docker.com/engine/install/): 2 GB of memory is enough.

```bash
git clone --depth 1 https://github.com/ranktape/ranktape.git
cd ranktape
./setup.sh analytics.example.com
```

Point the domain at the server first, and the certificate makes itself. Already running nginx, Traefik or a tunnel? Add `--own-proxy`. To try it on your own computer, leave the domain out and open http://localhost:3300.

The first account you make owns the server. After that only people you invite can join. Everything else is in the [self-hosting guide](docs/self-hosting.md).

Then add one line to your website:

```html
<script defer src="https://analytics.example.com/tape.js" data-site="example.com"></script>
```

Or press **Install** and let Claude, Cursor or another assistant put it in for you. Your own events, sales and accounts: [what the script can do](docs/tracking.md).

## What you get

Nothing is held back for the paid version: funnels, sales, recordings and the AI tools are all in here, for as many websites as you like.

| | |
| --- | --- |
| ![Who ChatGPT, Gemini, Claude and Perplexity sent you](docs/images/ai.webp) | ![Every sale, and the visit that brought it](docs/images/money.webp) |
| ![Where people come from, and what each place earned](docs/images/sources.webp) | ![Where people stop on the way to paying](docs/images/funnels.webp) |

**The numbers**
- Visitors, pages, sources, countries, devices, campaigns, live on a globe
- Goals, funnels, journeys, retention, segments, alerts and a daily PDF
- Session recordings only you can open: the browser locks them with your key before they leave
- Robots that pretend to be people are kept out, and you can see which

**The money**
- Every sale tied to the visit, post or page that brought it: Stripe, Paddle, Lemon Squeezy, Polar, Dodo Payments, Razorpay, Cashfree, Shopify, WooCommerce
- Refunds counted as refunds

**Google and AI**
- Search Console beside your visits: what people searched, what they did next, who paid
- Visits from ChatGPT, Claude, Perplexity and Gemini, and which AI robots read your pages
- A site check that says what is broken and how to fix it, page by page
- Rivals: three searches worth your time, what each would bring *you*, and later what came of it
- Keywords nobody has answered yet, and who links to your rivals but not to you

**Your AI**
- An MCP server with more than 100 tools, so your assistant can read the numbers and do the work

![People on your website right now](docs/images/live.webp)

## Connect your AI

Settings → Connect AI shows the two clicks for Claude, Cursor, Codex and others. The address is your server's own:

```
https://analytics.example.com/mcp
```

## Cloud or your own server

|  | Your own server | [RankTape Cloud](https://ranktape.com/pricing/) |
| --- | --- | --- |
| The product | The same | The same |
| Websites and visits | As many as your server carries | By plan |
| Search volumes, rankings, AI answers | With your own DataForSEO account | Included |
| Who links to your rivals, how others grew | `WEB_MAPS=1`, if your server can read 8 to 12 GB at a time | Included |
| Updates and backups | `./update.sh`, `./backup.sh` | Done for you |
| Price | Your server and your time | Free for one small website (3,000 visitors a month), more from $20 |

**You can change your mind.** In either one, Settings → Website → **Move** makes a link that takes a website along with every visit, sale, customer and goal. Paste it in the other one. Nothing counts twice.

## Keep it running

```bash
./update.sh            # the newest version; it makes a backup first
./backup.sh            # everything into one file
./restore.sh <file>    # and back
```

Settings live in `.env`. Each one says what it does in [`.env.example`](.env.example): mail, Google sign-in and Search Console, bought search data, daily backups to S3. [What changed](CHANGELOG.md) is written down for each version.

## What it is made of

[Bun](https://bun.sh) and [Hono](https://hono.dev) for the server, [ClickHouse](https://clickhouse.com) for visits, Postgres for accounts, React for the dashboard, and a tracking script without cookies.

```
apps/server         takes visits, answers the dashboard, speaks MCP
apps/dashboard      the dashboard
packages/tracker    the script on your website
packages/engine     the site check and the rules for Google and AI
packages/cli        the command line
packages/shared     what they share
```

To work on it:

```bash
bun install
bun run dev         # databases in Docker, the app on http://localhost:3300
bun test
```

[How it works](docs/how-it-works.md) is the map of the code, and [CONTRIBUTING.md](CONTRIBUTING.md) says how to send a change. Questions are welcome in the [discussions](https://github.com/ranktape/ranktape/discussions).

## Privacy

No cookies by default, and nothing that follows a visitor from day to day: a visitor is counted with a number made from address and browser that changes every day, and neither of the two is stored. Attribution mode, which you switch on yourself, keeps a random ID in the browser. Countries and cities come from a list on your own server: [IP Geolocation by DB-IP](https://db-ip.com), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Found a hole? [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). Use it, change it, run it for your clients. If you offer a changed version to others over the internet, share your changes under the same licence.

The script that goes on your website ([packages/tracker](packages/tracker)) is MIT, so it asks nothing of your website. The engine, the report and the command line are Apache-2.0, and also live on their own in [ranktape/seo-brain](https://github.com/ranktape/seo-brain). [NOTICE](NOTICE) names the work of others in here.

The name RankTape and its mark are not part of the licence: a service of your own needs a name of its own.
