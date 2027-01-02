import type { HitReceipt } from '@ranktape/shared';
import { chTime, EVENTS, INGEST_LEDGER, query } from '../db/clickhouse';
import { hitsAside } from '../robots/keepout';
import { HOUR, hourOf, ledger, REFUSAL_WORDS, REFUSALS } from './ledger';
import { lossOf, type Loss } from './loss';

/**
 * The receipt under Home's numbers: how they were made, from the ledger every hit is written in (ledger.ts).
 *
 *   arrived = kept out (bots, …) + repeats + pings + counted
 *
 * where a robot that was let in and found out later (robots/keepout.ts) moves from "counted" to "kept out".
 *
 * holds by construction: the door writes a hit's arrival and its outcome in the same moment, and every save
 * carries both. `off` is what is left over, and is 0; anything else is shown, never hidden. Around the
 * equation: hits that never arrived (the loss meter, loss.ts, a floor), rows lost on our side after counting
 * (both stores refused), and how fresh the newest saved row is.
 *
 * The ledger counts by the hour a hit arrived (UTC hours), so for a site whose clock is half an hour off UTC
 * (India, +5:30) the receipt starts at the hour holding the first moment of the dates: up to 30 minutes more
 * than the numbers.
 */
export type Receipt = HitReceipt;

const chHour = (t: number) => chTime(t).slice(0, 19);
/** The reasons that are a robot: one that gives its name, one posing as a person, one sent by a spam link. */
const ROBOTS = ['bot', 'posing', 'spam'].map((r) => `refused:${r}`);

/** Pure: the saved rows plus what this server has not saved yet, as a receipt. */
export function receiptFrom(
  sums: Record<string, number>,
  rest: { from: number; to: number; neverArrived: Loss | null; newest: number | null; since: number | null },
  aside = 0,
): Receipt {
  const n = (k: string) => sums[k] ?? 0;
  // Let in at the door, found out later: never more than were let in.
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

/**
 * The receipt for a site's dates. Three small reads at once: the ledger's sums, the newest row, the loss
 * meter.
 */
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
    // When this site's receipts begin: the ledger is newer than most visits, and a site's older dates must
    // say so, never show "0 arrived" under real numbers.
    query<{ since: number | string }>(
      `SELECT toUnixTimestamp(min(hour)) * 1000 AS since FROM ${INGEST_LEDGER} WHERE site_id = {site:String} HAVING count() > 0`,
      { site: siteId },
    ),
    query<{ newest: number | string; rows: number | string }>(
      `SELECT toUnixTimestamp64Milli(max(ts)) AS newest, count() AS rows FROM ${EVENTS}
       WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`,
      { site: siteId, from: chTime(fromMs), to: chTime(toMs) },
    ),
    // The loss meter is a part of its own: when it can't be read, the receipt still stands, and says it
    // doesn't know.
    lossOf(siteId, fromMs, toMs).catch((e) => {
      console.error('[receipt] the loss meter for', siteId, (e as Error).message);
      return null;
    }),
  ]);
  const sums: Record<string, number> = {};
  for (const r of saved) sums[r.kind] = (sums[r.kind] ?? 0) + Number(r.total);
  for (const [kind, n] of Object.entries(ledger.unsaved(siteId, from, to, now))) sums[kind] = (sums[kind] ?? 0) + n;
  const top = newest[0];
  // A site whose first hits came after this server's last save: its receipts begin this hour.
  const since = first[0] ? Number(first[0].since) : Object.keys(sums).length > 0 ? hourOf(now) : null;
  // Visits from before receipts began were never in the ledger, so they can't leave it.
  const aside = since === null ? 0 : await hitsAside(siteId, Math.max(fromMs, since), toMs);
  return receiptFrom(
    sums,
    { from, to, neverArrived, since, newest: top && Number(top.rows) > 0 ? Number(top.newest) : null },
    aside,
  );
}

/**
 * How many hits of robots were kept out of these dates' numbers: the receipt's own lines, for the button that
 * opens it.
 */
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
