#!/usr/bin/env bun
/**
 * Are the real days that `bun run claims` uses really Wikipedia's? Asks Wikimedia again and compares every
 * day.
 *
 *   bun scripts/wikipedia.ts        five articles, picked at random
 *   bun scripts/wikipedia.ts 300    all of them: about forty minutes, at the speed Wikimedia allows
 */
import { DAYS, FIRST_DAY, wikipedia } from './lib/wikipedia';

const many = Math.min(300, Math.max(1, Math.floor(Number(process.argv[2] ?? 5)) || 5));
const stamp = (i: number) =>
  new Date(Date.parse(FIRST_DAY) + i * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
const API = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user';

async function views(title: string): Promise<number[]> {
  const url = `${API}/${encodeURIComponent(title.replaceAll(' ', '_'))}/daily/${stamp(0)}/${stamp(DAYS - 1)}`;
  for (;;) {
    const r = await fetch(url, { headers: { 'user-agent': 'daily-views-check/1 (run by hand)' } });
    if (r.status === 429) {
      await Bun.sleep((Number(r.headers.get('retry-after')) || 60) * 1000);
      continue;
    }
    if (!r.ok) throw new Error(`Wikimedia answered ${r.status} for ${title}`);
    const { items } = (await r.json()) as { items: Array<{ timestamp: string; views: number }> };
    const by = new Map(items.map((x) => [x.timestamp.slice(0, 8), x.views]));
    return Array.from({ length: DAYS }, (_, i) => by.get(stamp(i)) ?? 0);
  }
}

const articles = (await wikipedia()).sort(() => Math.random() - 0.5).slice(0, many);
let other = 0;
for (const a of articles) {
  const now = await views(a.title);
  const off = now.filter((n, i) => n !== a.views[i]).length;
  other += off;
  console.log(
    `${off ? 'NO ' : 'ok '} ${a.title}: ${off ? `${off} of ${DAYS} days differ` : `all ${DAYS} days as in the file`}`,
  );
  await Bun.sleep(6000);
}
process.exit(other ? 1 : 0);
