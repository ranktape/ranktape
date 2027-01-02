import { chTime, HIT_NUMBERS, query, type HitNumberRow } from '../db/clickhouse';

/**
 * The loss meter: how many hits never reached us. The tracker numbers every hit of a page load (1, 2, 3…,
 * pings aside); we write down each number we take (hit_numbers). Below the highest number of a load, a
 * missing one is a hit that left the browser, or tried to, and never arrived: blocked, dropped by the
 * network, or lost with a tab closed mid-send. A retry that did arrive fills its gap, so only real losses
 * count.
 *
 * What it can't see: hits after the last one that arrived (a load whose final hits all failed looks
 * complete), and pages whose tag never ran at all (a blocker that stops the script). So it is a floor: at
 * least this many were lost.
 */

const LOAD_RE = /^[A-Za-z0-9_-]{8,16}$/;
/** A page load numbers a few hundred hits at most; anything far above is not ours. */
const MOST = 100_000;

/**
 * The number a hit carries, as a row to save, or null when it has none (an older tracker) or it isn't one we
 * made.
 */
export function hitNumber(siteId: string, hit: { ld?: unknown; lq?: unknown }, at: number): HitNumberRow | null {
  if (typeof hit.ld !== 'string' || !LOAD_RE.test(hit.ld)) return null;
  if (typeof hit.lq !== 'number' || !Number.isInteger(hit.lq) || hit.lq < 1 || hit.lq > MOST) return null;
  return { site_id: siteId, ts: chTime(at), load_id: hit.ld, n: hit.lq };
}

export interface Loss {
  /** hits the page loads numbered, up to the highest number that arrived */
  sent: number;
  /** of those, how many arrived */
  arrived: number;
  lost: number;
  /** lost / sent, or null with nothing numbered yet */
  share: number | null;
}

/**
 * The same sums the database makes, for a list of (load, number) pairs: used by checks and to explain the
 * SQL.
 */
export function lossFrom(rows: Iterable<{ load_id: string; n: number }>): Loss {
  const loads = new Map<string, Set<number>>();
  for (const r of rows) {
    let s = loads.get(r.load_id);
    if (!s) loads.set(r.load_id, (s = new Set()));
    s.add(r.n);
  }
  let sent = 0;
  let arrived = 0;
  for (const s of loads.values()) {
    sent += Math.max(...s);
    arrived += s.size;
  }
  return shaped(sent, arrived);
}

function shaped(sent: number, arrived: number): Loss {
  const lost = Math.max(0, sent - arrived);
  return { sent, arrived, lost, share: sent > 0 ? lost / sent : null };
}

/**
 * Loss for page loads that began in [from, to), on one site or (null) every site. A load is read whole: a day
 * either side of the window is read too, and only loads whose first hit is inside it are summed, so a load
 * cut by the window's edge never looks like a loss.
 */
export async function lossOf(siteId: string | null, from: number, to: number): Promise<Loss> {
  const rows = await query<{ sent: number | string; arrived: number | string }>(
    `SELECT sum(top) AS sent, sum(got) AS arrived FROM (
       SELECT site_id, load_id, max(n) AS top, uniqExact(n) AS got
       FROM ${HIT_NUMBERS}
       WHERE ({site:String} = '' OR site_id = {site:String})
         AND ts >= {from:DateTime64(3, 'UTC')} - INTERVAL 1 DAY AND ts < {to:DateTime64(3, 'UTC')} + INTERVAL 1 DAY
       GROUP BY site_id, load_id
       HAVING min(ts) >= {from:DateTime64(3, 'UTC')} AND min(ts) < {to:DateTime64(3, 'UTC')}
     )`,
    { site: siteId ?? '', from: chTime(from), to: chTime(to) },
  );
  return shaped(Number(rows[0]?.sent ?? 0), Number(rows[0]?.arrived ?? 0));
}
