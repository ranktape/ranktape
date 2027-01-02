# RankTape

Web analytics that shows its work, to you and to the coding agent that acts on it.

**[Live demo](https://ranktape.com/demo/)** · [Run it](#run-it) · [How the numbers are worked out](docs/calculations.md) · [Everything in it](docs/everything.md) · [Hosted for you](https://ranktape.com)

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/home.webp"><img src="docs/images/film.webp" alt="A made-up shop. Its newest release is too early to tell. An older one came with 35% more money, and the answer is still that it can't tell, because money from sales moves that much by itself. Then the people on the website right now, on a globe." width="100%"></picture>

Coding agents can read your analytics now, and they believe what they read. Ask one whether Tuesday's release helped: it finds 412 visits this week and 371 the week before, says yes, and builds on that. But a website moves that much by itself.

Here are the real daily readers of 300 Wikipedia articles, and one random day for each, on which nothing was released. How often would you have been told that something had changed?

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/wikipedia-dark.svg"><img src="docs/images/wikipedia.svg" alt="Out of 300, said that something changed: this week beside last week, 82. A t-test looked at every day, 196. RankTape looked at every day, 12. With the readers doubled from that day on, they noticed 300, 299 and 279." width="760"></picture>

Articles do get into the news, so some of those yeses may be right. The last line is the other half of the test: with the readers doubled from that day on, who notices within four weeks?

So an answer from RankTape says what it was held against, how sure it is, and *too small to tell* when that is the truth. You don't have to believe this page either. With [Bun](https://bun.sh), one command measures it again, on these articles and on made-up websites where the truth is known, with the code that judges yours. Another asks that code about your own website, from an export of whatever counts it today:

```bash
git clone --depth 1 https://github.com/ranktape/ranktape.git && cd ranktape && bun install
bun run claims              # 30 claims, half a minute
bun run yours visits.csv    # on which days did something really change? Do you remember what it was?
```

Neither needs a database, and nothing leaves your computer.

## Run it

You need [Docker](https://docs.docker.com/engine/install/) and 2 GB of memory.

```bash
git clone --depth 1 https://github.com/ranktape/ranktape.git && cd ranktape
./demo.sh                       # to look around: a made-up shop, on your own computer
./setup.sh stats.example.com    # for real: on a server, with its certificate
```

Then one line on your website:

```html
<script defer src="https://stats.example.com/tape.js" data-site="example.com"></script>
```

The first account you make owns the server, and sign-up closes behind it. Your own proxy, mail, Google, releases from Vercel and GitHub, backups and updates are in the [guide](docs/self-hosting.md).

## The unusual parts

Each has its formula, its limits, its code and its test on [one page](docs/calculations.md).

- **Did this release help?** The median of all weekday-to-weekday differences (Hodges and Lehmann, 1963), held against the same number on every quiet day of the past year. One line is set for all 22 daily looks together, so looking every day costs nothing. We also [held it against](docs/calculations.md#did-this-release-help) the kind of model statisticians use: neither sees clearly more, but that one needs another limit for every kind of website.
- **One prediction, locked.** Before the result is in, you or your agent say what should move, and by how much. Postgres refuses to change the row, and each carries the hash of the one before. It counts as right only when it moved further than that number moves by itself, so a good fortnight for sales proves nothing.
- **Who has read it since.** An AI can't answer from a page it hasn't read. For each page a release touched you see whether ChatGPT, Claude, Perplexity and Google came back, from Vercel's logs or a few lines on your server.
- **What happened yesterday?** A change has to survive seven ordinary explanations: the weekday, robots, a Google update, a broken script. Then the sentence is checked too, and the word *because* has to be earned. Most mornings it says nothing.
- **Visits an AI sent that don't say so.** They arrive as "Direct", minutes after the assistant opened that same page. The test that neuroscience uses to see whether one nerve cell fires another finds them, and gives a range.
- **Where the clicks from Google went.** Fewer people searched, your place fell, they pressed less often: each gets its Shapley value, and the lines add up to the change, to the click.
- **Books for visits.** Every hour, what arrived equals what was kept out, repeated and counted, and what was counted equals what is saved, waiting and lost. A test plays days of crashes, full disks and lost answers against it.
- **Money finds its visit** by an order number, a known customer, the page they came back to. By time only when a single visit was there, and then it says "likely". A sale that can't be tied gets a row of its own.
- **The public link map on your own disk.** 126 million websites and 1.5 billion links, five bytes each. What one more link would add is arithmetic.

## Your agent

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/a-release-dark.svg"><img src="docs/images/a-release.svg" alt="A release on day 0, a locked prediction, who read the pages again, and one look a day until the answer on day 16" width="760"></picture>

Settings → Connect AI connects Claude Code, Codex, Cursor and others to [126 tools](docs/tools.md) over MCP. Agents pick badly from long lists, so yours sees 25 and looks up the rest. 80 can only read, and [security](docs/security.md) says what a key can never do. Beside your code, `npx ranktape gate` sends the agent back when a page would vanish without a redirect, or a `noindex` was left in. It needs no account and no network.

## The usual parts

| | |
| --- | --- |
| ![Where people come from, and what each place earned](docs/images/sources.webp) | ![Every sale, and the visit that brought it](docs/images/money.webp) |
| ![Where people stop on the way to paying](docs/images/funnels.webp) | ![People on the website right now](docs/images/live.webp) |

Live visitors, funnels, journeys, retention, campaigns, recordings locked in the visitor's browser with a key only you have, Search Console beside your sales, nine payment companies, releases from Vercel and GitHub, alerts, a daily PDF, a site check. [One line for each thing](docs/everything.md).

## Where it is weak

- A release that brings a fifth more visits is noticed about one time in four on those articles, and one in seven on made-up websites. The other times it says that it can't tell.
- Without cookies, somebody who comes back tomorrow is a new visitor. Attribution mode, which you switch on, keeps an ID in the browser.
- A robot that comes alone, from a home address, and behaves like a person is counted as a person.
- Rankings, search volumes and asking the AIs need an account of yours at DataForSEO.
- It wants ClickHouse and Postgres. They come along in Docker, but it isn't one small file.

## Hosted, or your own

It is the same product. [RankTape Cloud](https://ranktape.com/pricing/) adds updates, backups, search data and the web map: free for one website up to 3,000 visitors a month, from $20 above that. A website can move between the two, both ways, with everything it has.

## Inside

[Bun](https://bun.sh) and [Hono](https://hono.dev), [ClickHouse](https://clickhouse.com) for visits, Postgres for accounts, React for the dashboard.

```
apps/server         takes visits, answers the dashboard, speaks MCP
apps/dashboard      the dashboard
packages/tracker    the script on your website
packages/engine     the site check and the rules for Google and AI
packages/cli        the command line
packages/shared     what they share
```

`bun run dev` starts it all, `bun run test` needs no database. [How it works](docs/how-it-works.md) is the map of the code, [troubleshooting](docs/troubleshooting.md) goes from what you see to what it is, and [CONTRIBUTING](CONTRIBUTING.md) says how to send a change.

## Privacy

No cookies by default. A visitor is counted with a number made from address and browser that changes every day, and neither of the two is stored. Names and emails of your signed-in users are sealed in their browser with your key. Countries come from a list on your own server: [IP Geolocation by DB-IP](https://db-ip.com), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Licence

[AGPL-3.0](LICENSE): use it, change it, run it for your clients, and if you offer a changed version to others, share the changes. The [script](packages/tracker) on your website is MIT. The engine, the report and the command line are Apache-2.0, and also live in [ranktape/seo-brain](https://github.com/ranktape/seo-brain). [NOTICE](NOTICE) names the work of others in here. The name RankTape and its mark are not part of the licence.
