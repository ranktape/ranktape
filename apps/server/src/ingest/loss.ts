import { chTime, HIT_NUMBERS, query, type HitNumberRow } from '../db/clickhouse';

const LOAD_RE = /^[A-Za-z0-9_-]{8,16}$/;
const MOST = 100_000;

export function hitNumber(siteId: string, hit: { ld?: unknown; lq?: unknown }, at: number): HitNumberRow | null {
  if (typeof hit.ld !== 'string' || !LOAD_RE.test(hit.ld)) return null;
  if (typeof hit.lq !== 'number' || !Number.isInteger(hit.lq) || hit.lq < 1 || hit.lq > MOST) return null;
  return { site_id: siteId, ts: chTime(at), load_id: hit.ld, n: hit.lq };
}

export interface Loss {
  sent: number;
  arrived: number;
  lost: number;
  share: number | null;
}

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
