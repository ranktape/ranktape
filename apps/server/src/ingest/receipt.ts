import type { HitReceipt } from '@ranktape/shared';
import { chTime, EVENTS, INGEST_LEDGER, query } from '../db/clickhouse';
import { hitsAside } from '../robots/keepout';
import { HOUR, hourOf, ledger, REFUSAL_WORDS, REFUSALS } from './ledger';
import { lossOf, type Loss } from './loss';

export type Receipt = HitReceipt;

const chHour = (t: number) => chTime(t).slice(0, 19);
const ROBOTS = ['bot', 'posing', 'spam'].map((r) => `refused:${r}`);

export function receiptFrom(
  sums: Record<string, number>,
  rest: { from: number; to: number; neverArrived: Loss | null; newest: number | null; since: number | null },
  aside = 0,
): Receipt {
  const n = (k: string) => sums[k] ?? 0;
  const names = Math.min(aside, n('taken'));
  const kinds: Receipt['keptOut'] = REFUSALS.map((reason) => ({
    reason,
    words: REFUSAL_WORDS[reason],
    n: n(`refused:${reason}`),
  }));
  const keptOut = [...kinds, { reason: 'names', words: 'one robot under many names', n: names }]
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);
  const arrived = n('received');
  const counted = n('taken') - names;
  const parts = keptOut.reduce((s, r) => s + r.n, 0) + n('repeat') + n('pings') + counted;
  return {
    ...rest,
    arrived,
    keptOut,
    repeats: n('repeat'),
    pings: n('pings'),
    counted,
    lostHere: n('lost'),
    off: arrived - parts,
  };
}

export async function receiptOf(siteId: string, fromMs: number, toMs: number, now = Date.now()): Promise<Receipt> {
  const from = hourOf(fromMs);
  const to = Math.ceil(toMs / HOUR) * HOUR;
  const [saved, first, newest, neverArrived] = await Promise.all([
    query<{ kind: string; total: number | string }>(
      `SELECT kind, sum(n) AS total FROM ${INGEST_LEDGER}
       WHERE site_id = {site:String} AND hour >= {from:DateTime('UTC')} AND hour < {to:DateTime('UTC')}
       GROUP BY kind`,
      { site: siteId, from: chHour(from), to: chHour(to) },
    ),
    query<{ since: number | string }>(
      `SELECT toUnixTimestamp(min(hour)) * 1000 AS since FROM ${INGEST_LEDGER} WHERE site_id = {site:String} HAVING count() > 0`,
      { site: siteId },
    ),
    query<{ newest: number | string; rows: number | string }>(
      `SELECT toUnixTimestamp64Milli(max(ts)) AS newest, count() AS rows FROM ${EVENTS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`,
      { site: siteId, from: chTime(fromMs), to: chTime(toMs) },
    ),
    lossOf(siteId, fromMs, toMs).catch((e) => {
      console.error('[receipt] the loss meter for', siteId, (e as Error).message);
      return null;
    }),
  ]);
  const sums: Record<string, number> = {};
  for (const r of saved) sums[r.kind] = (sums[r.kind] ?? 0) + Number(r.total);
  for (const [kind, n] of Object.entries(ledger.unsaved(siteId, from, to, now))) sums[kind] = (sums[kind] ?? 0) + n;
  const top = newest[0];
  const since = first[0] ? Number(first[0].since) : Object.keys(sums).length > 0 ? hourOf(now) : null;
  const aside = since === null ? 0 : await hitsAside(siteId, Math.max(fromMs, since), toMs);
  return receiptFrom(
    sums,
    { from, to, neverArrived, since, newest: top && Number(top.rows) > 0 ? Number(top.newest) : null },
    aside,
  );
}

export async function robotsKeptOut(siteId: string, fromMs: number, toMs: number, now = Date.now()): Promise<number> {
  const from = hourOf(fromMs);
  const to = Math.ceil(toMs / HOUR) * HOUR;
  const [[saved], aside] = await Promise.all([
    query<{ total: number | string }>(
      `SELECT sum(n) AS total FROM ${INGEST_LEDGER}
       WHERE site_id = {site:String} AND hour >= {from:DateTime('UTC')} AND hour < {to:DateTime('UTC')} AND kind IN {kinds:Array(String)}`,
      { site: siteId, from: chHour(from), to: chHour(to), kinds: ROBOTS },
    ),
    hitsAside(siteId, fromMs, toMs),
  ]);
  const waiting = ledger.unsaved(siteId, from, to, now);
  return aside + Number(saved?.total ?? 0) + ROBOTS.reduce((s, k) => s + (waiting[k] ?? 0), 0);
}
