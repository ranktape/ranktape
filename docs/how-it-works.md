# How it works

For whoever wants to read or change the code. How the numbers are worked out has [its own page](calculations.md).

## The way of one visit

<picture><source media="(prefers-color-scheme: dark)" srcset="images/a-visit-dark.svg"><img src="images/a-visit.svg" alt="Script, door, queue, ClickHouse, with the disk behind the queue, and the ledger" width="760"></picture>

1. The script ([packages/tracker](../packages/tracker)) sends a small JSON to `POST /api/event`.
2. [`ingest/collect.ts`](../apps/server/src/ingest/collect.ts) decides which website it belongs to, whether it is a robot ([`posing.ts`](../apps/server/src/ingest/posing.ts)), where it came from, and which visit it continues.
3. The address is used for the country and for a number that changes every day ([`identity.ts`](../apps/server/src/ingest/identity.ts)), and is then forgotten.
4. Rows wait a moment in memory and go to ClickHouse in batches ([`db/clickhouse.ts`](../apps/server/src/db/clickhouse.ts)). What can't be saved is kept on disk and tried again.
5. The dashboard asks [`api/stats.ts`](../apps/server/src/api/stats.ts). The live view hears of it at once over an open connection.

Visits live in ClickHouse. Accounts, websites, goals, funnels and everything else you set live in Postgres ([`db/schema.ts`](../apps/server/src/db/schema.ts) has each change in order; they run by themselves at the start).

## The way of one release

<picture><source media="(prefers-color-scheme: dark)" srcset="images/from-vercel-dark.svg"><img src="images/from-vercel.svg" alt="A deployment becomes a release that is looked at once a day; a robot in the log becomes a reading" width="760"></picture>

1. A release comes from Vercel's or GitHub's webhook, whose signature is checked before a word of it is read ([`vercel/vercel.ts`](../apps/server/src/vercel/vercel.ts), [`connect/github.ts`](../apps/server/src/connect/github.ts)), or from `npx ranktape deploy`.
2. Whoever made it can lock what they expect first. Postgres itself refuses to change that row ([`grow/predictions.ts`](../apps/server/src/grow/predictions.ts)).
3. Lines about AI robots in Vercel's log, or a few lines on your own server, say which AI has read the pages again. Each address is held against the list its company publishes ([`grow/seen.ts`](../apps/server/src/grow/seen.ts), [`vercel/drain.ts`](../apps/server/src/vercel/drain.ts)).
4. From day 7 the verdict is asked for once a day: helped, hurt, no clear change, or too small to tell ([`grow/proof.ts`](../apps/server/src/grow/proof.ts)).

## The way of one sentence

<picture><source media="(prefers-color-scheme: dark)" srcset="images/the-brain-dark.svg"><img src="images/the-brain.svg" alt="Six steps every night: guard, detect, diagnose, doubt, explain, verify. Most nights end at the second" width="760"></picture>

Each step is a file in [`notice/`](../apps/server/src/notice): `detect.ts`, `diagnose.ts`, `doubt.ts`, `explain.ts` and `verify.ts`; `think.ts` calls them. Each number is scored first, because that is cheap, and only one that stands out pays for the other questions. They take numbers and give back facts, so each can be tried without a database. The last step gets the sentence and the facts, and throws the sentence away when a number or a name in it isn't among them.

## The server, folder by folder

| `apps/server/src/` | |
| --- | --- |
| `ingest` `robots` | takes visits, keeps robots out |
| `api` `analytics` `journey` | the numbers on the dashboard: visits, sources, goals, funnels, paths, retention |
| `revenue` `attribution` | payments, refunds, and the visit or post behind each |
| `gsc` `google` | Search Console, and Google's own updates |
| `grow` `getfound` `growth` `audit` | the jobs, the site check, keywords, rivals |
| `linkmap` `rewind` `mentions` `aiwatch` `atlas` | who links to whom, how others grew, who mentions you, what AI answers say |
| `notice` `brain` `night` | looks at yesterday every night and says what is out of the ordinary |
| `live` `watch` `rec` `widget` | people right now, clicks on the real page, recordings, the globe for your site |
| `mcp` `guide` | the tools for AI assistants, and the picture guides |
| `auth` `sites` `setup` `connect` `vercel` `move` | sign-in, teams, websites, connecting other services, moving a website |
| `alerts` `reports` `push` `letters` | alerts, the daily PDF, notifications |
| `spend` `suppliers` | search data you buy, and its limit |
| `db` `ops` `lib` | the two databases, background jobs, backups, shared helpers |

The dashboard is in [`apps/dashboard/src`](../apps/dashboard/src): a page each in `pages`, what they share in `components`. Code that both sides use is in [`packages/shared`](../packages/shared).

## Rules that keep the numbers right

- A person or a visit counts when a page was opened in the dates you look at. That rule stands once, in [`analytics/counted.ts`](../apps/server/src/analytics/counted.ts).
- What a sale, a refund and revenue are stands once, in [`analytics/money.ts`](../apps/server/src/analytics/money.ts). A refund is a payment below zero, never an order.
- Every question to ClickHouse goes through `query()`. It waits its turn, and a slow one is stopped before it holds up the others.
- After a `GROUP BY`, don't sort by a name that is also a column: ClickHouse is set up to take the column. Write `ORDER BY sum(impressions)`.
- Every address of the API needs a sign-in, unless it stands in the list in [`routes-guard.test.ts`](../apps/server/src/routes-guard.test.ts) with its reason.

## Trying things out

`bun run dev` starts both databases in Docker, the server and the dashboard, and reloads when you save. `bun run test` needs neither of them: Postgres runs in memory there, and ClickHouse is played by the tests. `bun run claims` tries the engines on made-up websites. `./demo.sh --build` shows your change on a made-up shop.
