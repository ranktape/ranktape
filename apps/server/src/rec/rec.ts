import { sitesForTeams, type RecSettings, type Site } from '../db/app';
import { recAreas } from '../areas/areas';
import { RECORDINGS, chTime, query, recordingBuffer } from '../db/clickhouse';
import { carriedBy, type Plan } from '../spend/room';
import { visitOf, type HitContext } from '../ingest/collect';
import { config } from '../config';
import { roomIsShort } from '../ops/room';

/**
 * Sealed recordings.
 *
 * A visitor's browser records the visit (packages/tracker/src/rec.ts) and locks every piece with the public
 * half of the owner's key before sending it (packages/shared/src/seal.ts). This file takes those locked
 * boxes, ties each to a visit that was already counted, and keeps them 30 days. It never sees what's inside:
 * no key that opens a box ever reaches the server. The owner's browser fetches the boxes and opens them
 * itself.
 *
 * What we do see, and say so on the "What we can see" list: which visit and page a box belongs to, its size
 * and when it came.
 */

/** A box bigger than this is refused: the tracker stops recording that page. */
export const MAX_BOX_BYTES = 512 * 1024;
/** All the boxes of one visit together. */
export const MAX_VISIT_BYTES = 25 * 1024 * 1024;
/** The sender's one-time key (65 bytes) and AES-GCM's tag (16): anything smaller isn't a box. */
const MIN_BOX_BYTES = 65 + 16 + 1;
/** Boxes waiting to be saved. Past this the server says "busy" instead of holding more in its 1 GB of memory. */
const MOST_WAITING = 32;
const PART_RE = /^[a-z0-9]{8,24}$/;
export const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{87}$/;
/** How long boxes are kept (the table's TTL says the same). */
export const KEEP_DAYS = 30;

export const REC_DEFAULTS = { rate: 0.25, text: 'show' as const };

/** The site's recording settings when recording is on and a key exists; null otherwise. */
function recordingOn(site: Site): RecSettings | null {
  const r = site.settings.rec;
  return r?.on && PUBLIC_KEY_RE.test(r.key ?? '') ? r : null;
}

/**
 * What the tracker on the site needs to start recording (widget/widget.ts hands it out with the other
 * extras).
 */
export function recExtra(
  site: Site,
  base = config.appUrl,
):
  | { src: string; api: string; key: string; rate: number; text: 'show' | 'hide'; areas?: Array<[string, 0 | 1]> }
  | undefined {
  const r = recordingOn(site);
  if (!r) return undefined;
  // The parts of the app the owner chose not to record: the recorder pauses there (the server refuses them
  // too).
  const areas = recAreas(site);
  return {
    src: `${base}/js/rec.js`,
    api: `${base}/api/rec`,
    key: r.key,
    rate: r.rate,
    text: r.text,
    ...(areas.length ? { areas } : {}),
  };
}

/** A change the owner asks for, checked. Throws with a sentence they can read. */
export function cleanRecPatch(body: unknown, current: RecSettings | undefined, now = Date.now()): RecSettings {
  const b = (body ?? {}) as Partial<Record<keyof RecSettings, unknown>>;
  const key = b.key === undefined ? (current?.key ?? '') : String(b.key);
  if (key && !PUBLIC_KEY_RE.test(key)) throw new Error('That is not a recording key.');
  const on = b.on === undefined ? Boolean(current?.on) : b.on === true;
  if (on && !key) throw new Error('Make your key first: recordings are locked with it.');
  const rate = b.rate === undefined ? (current?.rate ?? REC_DEFAULTS.rate) : Number(b.rate);
  if (!Number.isFinite(rate) || rate < 0.01 || rate > 1) throw new Error('Record between 1% and 100% of visits.');
  const text = b.text === undefined ? (current?.text ?? REC_DEFAULTS.text) : b.text;
  if (text !== 'show' && text !== 'hide') throw new Error('Words on the page are either shown or hidden.');
  return { on, key, keySince: key === current?.key ? current.keySince : now, rate: Math.round(rate * 100) / 100, text };
}

// how many this month

const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

const GB = 1_000_000_000;
interface Month {
  visits: number;
  bytes: number;
}
type Carries = Pick<Plan, 'recordings' | 'recordingGb'>;
/** Recordings started this month and their size, per team: counted in ClickHouse once, then kept here. */
const months = new Map<
  string,
  { from: number; used: Promise<Month>; extra: Month; limit: Carries | null; limitAt: number }
>();
/**
 * Visits already counted as a recording, and the bytes they sent: their next boxes are free. Forgotten an
 * hour after their last box.
 */
const counted = new Map<string, { at: number; bytes: number }>();
let sweptAt = 0;

async function usedThisMonth(siteIds: string[], from: number): Promise<Month> {
  if (!siteIds.length) return { visits: 0, bytes: 0 };
  const rows = await query<{ visits: number; size: number }>(
    `SELECT uniqExact(session_id) AS visits, sum(bytes) AS size FROM ${RECORDINGS} WHERE site_id IN {ids:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')}`,
    { ids: siteIds, from: chTime(from) },
  );
  return { visits: Number(rows[0]?.visits ?? 0), bytes: Number(rows[0]?.size ?? 0) };
}

/** How this month's count is read: ClickHouse, except in unit tests. */
export const recCount = { used: usedThisMonth };

/** Whether one more recording fits in the team's month, by number and by size, and counts it if so. */
async function takeOne(site: Site, now: number): Promise<boolean> {
  const owner = site.team_id ?? `site:${site.id}`;
  const from = monthStart(now);
  let m = months.get(owner);
  if (!m || m.from !== from) {
    const ids = site.team_id ? sitesForTeams([site.team_id]).map((s) => s.id) : [site.id];
    m = { from, used: recCount.used(ids, from), extra: { visits: 0, bytes: 0 }, limit: null, limitAt: 0 };
    months.set(owner, m);
    // A count that failed is asked again next time instead of being kept as zero.
    m.used.catch((e) => {
      console.error('[rec] counting this month', (e as Error).message);
      if (months.get(owner) === m) months.delete(owner);
    });
  }
  if (!m.limit || now - m.limitAt > 10 * 60_000) {
    m.limit = await carriedBy(site.team_id, now);
    m.limitAt = now;
  }
  const { limit } = m;
  const had = await m.used;
  if (had.visits + m.extra.visits >= limit.recordings || had.bytes + m.extra.bytes >= limit.recordingGb * GB)
    return false;
  m.extra.visits++;
  return true;
}

/** This month's recordings of a workspace (or of a website without one): how many, and how many gigabytes. */
async function recordedBy(
  owner: { team: string } | { site: string },
  now = Date.now(),
): Promise<{ visits: number; gb: number }> {
  const from = monthStart(now);
  const m = months.get('team' in owner ? owner.team : `site:${owner.site}`);
  const had =
    m && m.from === from
      ? await m.used
      : await recCount.used('team' in owner ? sitesForTeams([owner.team]).map((s) => s.id) : [owner.site], from);
  const more = m && m.from === from ? m.extra : { visits: 0, bytes: 0 };
  return { visits: had.visits + more.visits, gb: Math.round(((had.bytes + more.bytes) / GB) * 100) / 100 };
}

export async function recUsage(
  site: Site,
  now = Date.now(),
): Promise<{ used: number; limit: number; gb: number; gbLimit: number }> {
  const [r, plan] = await Promise.all([
    recordedBy(site.team_id ? { team: site.team_id } : { site: site.id }, now),
    carriedBy(site.team_id, now),
  ]);
  return { used: r.visits, limit: plan.recordings, gb: r.gb, gbLimit: plan.recordingGb };
}

function sweep(now: number): void {
  if (now - sweptAt < 60_000) return;
  sweptAt = now;
  for (const [k, v] of counted) if (now - v.at > 3_600_000) counted.delete(k);
}

// taking a box

interface BoxQuery {
  s?: string;
  part?: string;
  n?: string;
  u?: string;
  vid?: string;
}

/**
 * What the tracker is told. 204 kept; 409 the visit isn't known yet (keep it, and go again once a later one
 * is taken); anything else: stop.
 */
type BoxAnswer = { status: 204 | 400 | 403 | 404 | 409 | 413 | 429; why?: string };

export async function takeBox(
  site: Site | undefined,
  q: BoxQuery,
  box: Uint8Array,
  ctx: HitContext,
): Promise<BoxAnswer> {
  if (!site) return { status: 404, why: 'unknown site' };
  if (!recordingOn(site)) return { status: 403, why: 'recordings are off' };
  const n = Number(q.n);
  if (!q.part || !PART_RE.test(q.part) || !Number.isInteger(n) || n < 0 || n > 999 || !q.u)
    return { status: 400, why: 'bad piece' };
  if (box.length > MAX_BOX_BYTES) return { status: 413, why: 'too big' };
  if (box.length < MIN_BOX_BYTES) return { status: 400, why: 'not a box' };
  if (recordingBuffer.size >= MOST_WAITING) return { status: 429, why: 'busy' };
  if (roomIsShort()) return { status: 429, why: 'no room for recordings now' };
  const visit = await visitOf(site, q.u, q.vid, ctx);
  if ('refused' in visit)
    return visit.refused === 'stale' ? { status: 409, why: 'no open visit' } : { status: 403, why: visit.refused };
  const key = site.id + '|' + visit.sessionId;
  const sent = counted.get(key)?.bytes ?? 0;
  if (sent + box.length > MAX_VISIT_BYTES) return { status: 413, why: 'this visit is long enough' };
  if (!counted.has(key) && !(await takeOne(site, ctx.now)))
    return { status: 429, why: 'this month’s recordings are used up' };
  counted.set(key, { at: ctx.now, bytes: (counted.get(key)?.bytes ?? 0) + box.length });
  const month = months.get(site.team_id ?? `site:${site.id}`);
  if (month) month.extra.bytes += box.length;
  sweep(ctx.now);
  recordingBuffer.push({
    site_id: site.id,
    ts: chTime(ctx.now),
    session_id: visit.sessionId,
    visitor_id: visit.visitorId,
    part: q.part,
    n,
    path: visit.path.slice(0, 500),
    bytes: box.length,
    box: Buffer.from(box).toString('base64'),
  });
  return { status: 204 };
}

// reading, for the owner's own browser

export interface RecordedVisit {
  session_id: string;
  visitor_id: string;
  started: string;
  ended: string;
  /** page loads recorded */
  parts: number;
  bytes: number;
  path: string;
}

/** Recorded visits, newest first; with `sessions`, only those visits (to put a play button on them). */
export async function recordedVisits(
  site: Site,
  opts: { sessions?: string[]; limit?: number } = {},
): Promise<RecordedVisit[]> {
  const only = opts.sessions?.length ? 'AND session_id IN {ids:Array(String)}' : '';
  const rows = await query<{
    session_id: string;
    who: string;
    first_at: string;
    last_at: string;
    pages: number;
    size: number;
    first_path: string;
  }>(
    `SELECT session_id, any(visitor_id) AS who, min(ts) AS first_at, max(ts) AS last_at, uniqExact(part) AS pages, sum(bytes) AS size, argMin(path, ts) AS first_path
     FROM ${RECORDINGS}
     WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} ${only}
     GROUP BY session_id
     ORDER BY max(ts) DESC
     LIMIT {limit:UInt32}`,
    {
      site: site.id,
      from: chTime(Date.now() - KEEP_DAYS * 86_400_000),
      ids: opts.sessions ?? [],
      limit: Math.min(Math.max(opts.limit ?? 50, 1), 200),
    },
  );
  return rows.map((r) => ({
    session_id: r.session_id,
    visitor_id: r.who,
    started: r.first_at,
    ended: r.last_at,
    parts: Number(r.pages),
    bytes: Number(r.size),
    path: r.first_path,
  }));
}

export interface RecordedPart {
  part: string;
  started: string;
  ended: string;
  boxes: number;
  bytes: number;
  path: string;
}

/** The page loads of one recorded visit, in order. Empty when the visit wasn't recorded. */
export async function partsOf(site: Site, sessionId: string): Promise<RecordedPart[]> {
  const rows = await query<{
    part: string;
    first_at: string;
    last_at: string;
    pieces: number;
    size: number;
    first_path: string;
  }>(
    `SELECT part, min(ts) AS first_at, max(ts) AS last_at, count() AS pieces, sum(bytes) AS size, argMin(path, n) AS first_path
     FROM ${RECORDINGS}
     WHERE site_id = {site:String} AND session_id = {session:String}
     GROUP BY part
     ORDER BY min(ts)
     LIMIT 100`,
    { site: site.id, session: sessionId },
  );
  return rows.map((r) => ({
    part: r.part,
    started: r.first_at,
    ended: r.last_at,
    boxes: Number(r.pieces),
    bytes: Number(r.size),
    path: r.first_path,
  }));
}

/** The locked boxes of one page load, in order, as they came: base64, for the owner's browser to open. */
export async function boxesOf(site: Site, sessionId: string, part: string): Promise<Array<{ n: number; box: string }>> {
  if (!PART_RE.test(part)) return [];
  const rows = await query<{ i: number; box: string }>(
    `SELECT n AS i, box FROM ${RECORDINGS}
     WHERE site_id = {site:String} AND session_id = {session:String} AND part = {part:String}
     ORDER BY n
     LIMIT 1 BY n
     LIMIT 1000`,
    { site: site.id, session: sessionId, part },
  );
  return rows.map((r) => ({ n: Number(r.i), box: r.box }));
}

/** For tests: start counting from nothing. */
export function forgetCounts(): void {
  months.clear();
  counted.clear();
}
