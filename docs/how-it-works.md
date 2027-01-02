# How it works

For whoever wants to read or change the code.

## The way of one visit

1. The script ([packages/tracker](../packages/tracker)) sends a small JSON to `POST /api/event`.
2. [`ingest/collect.ts`](../apps/server/src/ingest/collect.ts) decides which website it belongs to, whether it is a robot ([`posing.ts`](../apps/server/src/ingest/posing.ts)), where it came from, and which visit it continues.
3. The address is used for the country and for a number that changes every day ([`identity.ts`](../apps/server/src/ingest/identity.ts)), and is then forgotten.
4. Rows wait a moment in memory and go to ClickHouse in batches ([`db/clickhouse.ts`](../apps/server/src/db/clickhouse.ts)). What can't be saved is kept on disk and tried again.
5. The dashboard asks [`api/stats.ts`](../apps/server/src/api/stats.ts). The live view hears of it at once over an open connection.

Visits live in ClickHouse. Accounts, websites, goals, funnels and everything else you set live in Postgres ([`db/schema.ts`](../apps/server/src/db/schema.ts) has each change in order; they run by themselves at the start).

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

`bun run dev` starts both databases in Docker, the server and the dashboard, and reloads when you save. `bun test` needs neither of them: Postgres runs in memory there, and ClickHouse is played by the tests.
