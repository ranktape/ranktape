import { db, getSite, type Site } from '../db/app';
import { ARRIVALS, chTime, CLICKS, command, EVENTS, insertRows, query, SET_ASIDE, SIGNALS } from '../db/clickhouse';
import { dataChanged } from '../api/fresh';
import { publicVisitorId, randomId } from '../lib/crypto';
import { tell } from '../lib/fellback';
import { anonName, type AnonName } from '../lib/names';
import { forgetVisitors, onlineSessions, visitedSince } from '../live/live';
import { makeKey, PURE, swarmsIn, type Look, type Swarm } from './swarm';

const MIN = 60_000;
const DAY = 86_400_000;
const ROUND_MS = MIN;
const STUCK_MS = 10 * MIN;
const OVER_MS = 6 * MIN;
const GOODBYE_MS = MIN / 2;
const LOOK_GAP_MS = 2 * MIN;
const DAYS = 28;
const FIRST_DAYS = 92;
const MOST_VISITS = 30_000;
const SITES_A_ROUND = 300;
const WAKES_MS = 2 * 60 * MIN;

export const QUIET_MS = 4000;

const LOOK = `
  toUnixTimestamp64Milli(min(ts)) AS began, toUnixTimestamp64Milli(max(ts)) AS ended, any(visitor_id) AS who,
  any(country) AS land, any(lang) AS tongue, any(device) AS kit, any(browser) AS app, any(os) AS sys, max(screen_w) AS wide,
  any(entry_path) AS door, any(channel) AS way, any(link_id) AS tagged, any(referrer_host) AS sender, any(via) AS how,
  countIf(type = 'pageview') AS seen, countIf(type = 'engagement') AS byes, countIf(type NOT IN ('pageview', 'engagement')) AS did, sum(engaged_ms) AS stayed,
  sum(hesitations + copies + tab_aways + rage_clicks + dead_clicks) + max(hand) + countIf(user_id != '') AS life`;

interface LookRow {
  site: string;
  sid: string;
  began: number | string;
  ended: number | string;
  who: string;
  land: string;
  tongue: string;
  kit: string;
  app: string;
  sys: string;
  wide: number;
  door: string;
  way: string;
  tagged: string;
  sender: string;
  how: string;
  seen: number | string;
  byes: number | string;
  did: number | string;
  stayed: number | string;
  life: number | string;
}

const lookOf = (r: LookRow): Look => ({
  sid: r.sid,
  vid: r.who,
  at: Number(r.began),
  country: r.land,
  lang: r.tongue,
  device: r.kit,
  browser: r.app,
  os: r.sys,
  w: Number(r.wide),
  entry: r.door,
  bare: r.way === 'direct' && !r.tagged && !r.sender && r.how !== 'reopen',
  quiet: Number(r.seen) === 1 && Number(r.did) === 0 && Number(r.life) === 0 && Number(r.stayed) < QUIET_MS,
});

const isOver = (r: Pick<LookRow, 'ended' | 'byes'>, now: number) =>
  Number(r.ended) < now - (Number(r.byes) > 0 ? GOODBYE_MS : OVER_MS);

async function looksOf(siteId: string, from: number, now: number): Promise<Look[]> {
  const rows = await query<LookRow>(
    `SELECT site_id AS site, session_id AS sid, ${LOOK} FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND session_id != ''
     GROUP BY site_id, session_id
     HAVING seen > 0
     ORDER BY began DESC LIMIT ${MOST_VISITS}`,
    { site: siteId, from: chTime(from), to: chTime(now + MIN) },
  );
  const online = onlineSessions(siteId);
  return rows
    .map((r) => (isOver(r, now) && !online.has(r.sid) ? lookOf(r) : { ...lookOf(r), open: true as const }))
    .filter((v) => !v.quiet || !v.open);
}

async function alive(siteId: string, looks: Look[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < looks.length; i += 2000) {
    const part = looks.slice(i, i + 2000);
    const params = {
      site: siteId,
      sids: part.map((v) => v.sid),
      from: chTime(Math.min(...part.map((v) => v.at)) - MIN),
      to: chTime(Math.max(...part.map((v) => v.at)) + DAY),
    };
    const where = `site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND session_id IN {sids:Array(String)}`;
    const rows = await query<{ sid: string }>(
      `SELECT DISTINCT session_id AS sid FROM ${CLICKS} WHERE ${where} UNION ALL SELECT DISTINCT session_id AS sid FROM ${SIGNALS} WHERE ${where} AND kind NOT IN ('error', 'typed')`,
      params,
    );
    for (const r of rows) out.add(r.sid);
  }
  return out;
}

interface RobotRow {
  id: string;
  site_id: string;
  shape: Swarm['shape'];
  state: 'moving' | 'aside' | 'people';
  make: string;
  visits: number;
  pages: string;
  countries: string;
  look: string;
  sids: string;
  odds: number;
  first_at: number;
  last_at: number;
  found_at: number;
  decided_at: number | null;
}

const rowsOf = async (siteId: string): Promise<RobotRow[]> =>
  (await db.all<RobotRow>('SELECT * FROM robots WHERE site_id = ? ORDER BY last_at DESC LIMIT 2000', siteId)).map(
    numbers,
  );
const numbers = (r: RobotRow): RobotRow => ({
  ...r,
  visits: Number(r.visits),
  odds: Number(r.odds),
  first_at: Number(r.first_at),
  last_at: Number(r.last_at),
  found_at: Number(r.found_at),
});
const list = (json: string): string[] => JSON.parse(json) as string[];

export function judge(
  looks: Look[],
  known: Pick<RobotRow, 'state' | 'shape' | 'make' | 'visits' | 'sids'>[],
  days: number,
): Swarm[] {
  const people = known.filter((k) => k.state === 'people');
  const theirVisits = new Set(people.flatMap((k) => list(k.sids)));
  const theirMakes = new Set(people.filter((k) => k.shape === 'walk').map((k) => k.make));
  const open = looks.filter((v) => !theirVisits.has(v.sid) && !theirMakes.has(makeKey(v)));
  const out: Swarm[] = [];
  const gone = new Set<string>();
  const before = new Map<string, number>();
  for (const k of known)
    if (k.state === 'aside' && k.shape === 'walk') before.set(k.make, (before.get(k.make) ?? 0) + k.visits);
  for (const [make, had] of before) {
    const same = open.filter((v) => makeKey(v) === make);
    const quiet = same.filter((v) => v.quiet && v.bare).sort((a, b) => a.at - b.at);
    if (!quiet.length || quiet.length + had < PURE * (same.length + had)) continue;
    for (const v of quiet) gone.add(v.sid);
    out.push({
      shape: 'walk',
      visits: quiet,
      countries: [quiet[0]!.country],
      pages: new Set(quiet.map((v) => v.entry)).size,
      from: quiet[0]!.at,
      to: quiet.at(-1)!.at,
      odds: 0,
    });
  }
  return [
    ...out,
    ...swarmsIn(
      open.filter((v) => !gone.has(v.sid)),
      days,
    ),
  ];
}

const alone = new Map<string, Map<string, number>>();
export function foundAlone(siteId: string, sessionId: string, now = Date.now()): void {
  if (alone.size > 10_000) return;
  (alone.get(siteId) ?? alone.set(siteId, new Map()).get(siteId)!).set(sessionId, now);
  due.add(siteId);
}

export async function lookAt(
  site: Pick<Site, 'id' | 'team_id' | 'domain'>,
  now = Date.now(),
  days = DAYS,
): Promise<number> {
  let looks = await looksOf(site.id, now - days * DAY, now);
  const caught = alone.get(site.id);
  if (caught) {
    const them = looks.filter((v) => caught.has(v.sid) && !v.open);
    looks = looks.filter((v) => !caught.has(v.sid));
    for (const [sid, at] of caught) if (now - at > WAKES_MS || them.some((v) => v.sid === sid)) caught.delete(sid);
    if (!caught.size) alone.delete(site.id);
    for (const v of them)
      await setAside(
        site,
        {
          shape: 'alone',
          visits: [v],
          countries: [v.country].filter(Boolean),
          pages: 1,
          from: v.at,
          to: v.at,
          odds: 0,
        },
        now,
      );
    if (them.length) dataChanged(site.id);
    if (looks.length < 2) return them.length;
    return them.length + (await lookTogether(site, looks, now, days));
  }
  return looks.length < 2 ? 0 : lookTogether(site, looks, now, days);
}

async function lookTogether(
  site: Pick<Site, 'id' | 'team_id' | 'domain'>,
  given: Look[],
  now: number,
  days: number,
): Promise<number> {
  let looks = given;
  const span = looks.length < MOST_VISITS ? days : Math.max(1 / 24, (now - looks.at(-1)!.at) / DAY);
  const known = await rowsOf(site.id);
  let found = judge(looks, known, span);
  if (!found.length) return 0;
  const lives = await alive(
    site.id,
    found.flatMap((s) => s.visits),
  );
  if (lives.size) {
    looks = looks.map((v) => (lives.has(v.sid) ? { ...v, quiet: false } : v));
    found = judge(looks, known, span);
  }
  let n = 0;
  for (const s of found) n += await setAside(site, s, now);
  if (n) dataChanged(site.id);
  return n;
}

const FROM = { events: EVENTS, signals: SIGNALS, arrivals: ARRIVALS } as const;
type From = keyof typeof FROM;
const HOURS_AROUND = 2 * 60 * MIN;

const between = (r: Pick<RobotRow, 'site_id' | 'first_at' | 'last_at' | 'sids'>) => ({
  site: r.site_id,
  from: chTime(r.first_at - HOURS_AROUND),
  to: chTime(r.last_at + DAY),
  sids: list(r.sids),
});
const THEIRS = `site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND session_id IN {sids:Array(String)}`;

async function setAside(site: Pick<Site, 'id' | 'team_id'>, s: Swarm, now: number): Promise<number> {
  const one = s.visits[0]!;
  const row: RobotRow = {
    id: randomId(12),
    site_id: site.id,
    shape: s.shape,
    state: 'moving',
    make: makeKey(one),
    visits: s.visits.length,
    pages: JSON.stringify([...new Set(s.visits.map((v) => v.entry))].slice(0, 200)),
    countries: JSON.stringify(s.countries),
    look: JSON.stringify({ device: one.device, browser: one.browser, os: one.os, lang: one.lang }),
    sids: JSON.stringify(s.visits.map((v) => v.sid)),
    odds: s.odds,
    first_at: s.from,
    last_at: s.to,
    found_at: now,
    decided_at: null,
  };
  await db.run(
    'INSERT INTO robots (id, site_id, shape, state, make, visits, pages, countries, look, sids, odds, first_at, last_at, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    row.id,
    row.site_id,
    row.shape,
    row.state,
    row.make,
    row.visits,
    row.pages,
    row.countries,
    row.look,
    row.sids,
    row.odds,
    row.first_at,
    row.last_at,
    row.found_at,
  );
  for (const t of Object.keys(FROM) as From[]) {
    const rows = await query<Record<string, unknown> & { ts: string; session_id: string; type?: string }>(
      `SELECT * FROM ${FROM[t]} WHERE ${THEIRS} ORDER BY ts, session_id`,
      between(row),
    );
    if (t === 'events')
      if (rows.length)
        await insertRows(
          SET_ASIDE,
          rows.map((r) => ({
            site_id: site.id,
            robot: row.id,
            from_table: t,
            ts: r.ts,
            session_id: r.session_id,
            was: JSON.stringify(r),
          })),
          `aside:${row.id}:${t}`,
        );
  }
  await finish(row);
  const names = s.visits.map((v) => v.vid);
  forgetVisitors(site.id, names);
  return row.visits;
}

async function finish(r: RobotRow): Promise<boolean> {
  const [copied] = await query<{ n: number | string }>(
    `SELECT uniqExact(session_id) AS n FROM ${SET_ASIDE} WHERE site_id = {site:String} AND robot = {robot:String} AND from_table = 'events'`,
    { site: r.site_id, robot: r.id },
  );
  if (Number(copied?.n ?? 0) !== r.visits) {
    await command(`DELETE FROM ${SET_ASIDE} WHERE site_id = {site:String} AND robot = {robot:String}`, {
      site: r.site_id,
      robot: r.id,
    });
    await db.run('DELETE FROM robots WHERE id = ?', r.id);
    return false;
  }
  for (const table of Object.values(FROM)) await command(`DELETE FROM ${table} WHERE ${THEIRS}`, between(r));
  await db.run("UPDATE robots SET state = 'aside' WHERE id = ?", r.id);
  return true;
}

async function giveBack(r: RobotRow, now: number, here: ReadonlySet<string> = new Set()): Promise<void> {
  for (const t of Object.keys(FROM) as From[]) {
    const rows = await query<{ was: string }>(
      `SELECT was FROM ${SET_ASIDE} WHERE site_id = {site:String} AND robot = {robot:String} AND from_table = {t:String} ORDER BY ts, session_id, was`,
      { site: r.site_id, robot: r.id, t },
    );
    const back = rows
      .map(
        (x) => ({ ...(JSON.parse(x.was) as Record<string, unknown>), site_id: r.site_id }) as Record<string, unknown>,
      )
      .filter((x) => !here.has(String(x.session_id)));
    if (t === 'events') {
      back.filter((x) => x.type === 'pageview');
    }
    if (back.length) await insertRows(FROM[t], back, `back:${r.id}:${t}`);
  }
  await command(`DELETE FROM ${SET_ASIDE} WHERE site_id = {site:String} AND robot = {robot:String}`, {
    site: r.site_id,
    robot: r.id,
  });
}

export async function theseArePeople(siteId: string, ids: string[], who: string, now = Date.now()): Promise<number> {
  let n = 0;
  for (const r of await rowsOf(siteId)) {
    if (!ids.includes(r.id) || r.state !== 'aside') continue;
    await giveBack(r, now);
    await db.run("UPDATE robots SET state = 'people', decided_at = ?, decided_by = ? WHERE id = ?", now, who, r.id);
    n += r.visits;
  }
  if (n) dataChanged(siteId);
  return n;
}

export async function peopleThere(siteId: string, ids: string[], now = Date.now()): Promise<void> {
  for (const r of ids.length ? await rowsOf(siteId) : []) {
    if (!ids.includes(r.id) || r.state !== 'aside') continue;
    const here = await query<{ sid: string }>(
      `SELECT DISTINCT session_id AS sid FROM ${EVENTS} WHERE site_id = {site:String} AND session_id IN (SELECT session_id FROM ${SET_ASIDE} WHERE site_id = {site:String} AND robot = {robot:String})`,
      { site: siteId, robot: r.id },
    );
    await giveBack(r, now, new Set(here.map((x) => x.sid)));
    await db.run("UPDATE robots SET state = 'people', decided_at = ?, decided_by = 'moved' WHERE id = ?", now, r.id);
  }
}

async function wake(now: number): Promise<void> {
  const recent = (
    await db.all<RobotRow>(
      "SELECT * FROM robots WHERE state = 'aside' AND last_at > ? AND found_at > ?",
      now - WAKES_MS,
      now - WAKES_MS,
    )
  ).map(numbers);
  for (const r of recent) {
    try {
      const rows = await query<{ sid: string }>(
        `SELECT DISTINCT session_id AS sid FROM ${EVENTS} WHERE ${THEIRS}`,
        between(r),
      );
      if (!rows.length) continue;
      await giveBack(r, now);
      await db.run('DELETE FROM robots WHERE id = ?', r.id);
      dataChanged(r.site_id);
      due.add(r.site_id);
      if (r.shape === 'alone') foundAlone(r.site_id, list(r.sids)[0]!, now);
    } catch (e) {
      tell('[robots] putting back a visit that woke up', r.site_id, e);
    }
  }
}

const due = new Set<string>();
let looked: Map<string, number> | null = null;
let running = false;

async function withQuiet(siteIds: string[], now: number): Promise<string[]> {
  const rows = await query<{ site: string }>(
    `SELECT DISTINCT site FROM (
       SELECT site_id AS site, session_id AS sid, ${LOOK} FROM ${EVENTS}
       WHERE site_id IN {sites:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')} AND session_id != ''
       GROUP BY site_id, session_id
       HAVING seen = 1 AND did = 0 AND life = 0 AND stayed < ${QUIET_MS} AND way = 'direct' AND ended < if(byes > 0, {bye:Int64}, {over:Int64}))`,
    { sites: siteIds, from: chTime(now - 3 * 60 * MIN), over: now - OVER_MS, bye: now - GOODBYE_MS },
  );
  return rows.map((r) => r.site);
}

export async function round(now = Date.now()): Promise<number> {
  for (const r of (
    await db.all<RobotRow>("SELECT * FROM robots WHERE state = 'moving' AND found_at < ?", now - STUCK_MS)
  ).map(numbers)) {
    await finish(r)
      .then(() => dataChanged(r.site_id))
      .catch((e) => tell('[robots] finishing a move', r.site_id, e));
  }
  await wake(now);
  for (const id of visitedSince()) due.add(id);
  looked ??= new Map(
    (await db.all<{ site_id: string; looked_at: number }>('SELECT site_id, looked_at FROM robot_looks')).map((r) => [
      r.site_id,
      Number(r.looked_at),
    ]),
  );
  const batch: string[] = [];
  for (const id of due) {
    if (batch.length >= SITES_A_ROUND) break;
    if (now - (looked.get(id) ?? 0) >= LOOK_GAP_MS) batch.push(id);
  }
  if (!batch.length) return 0;
  const quiet = new Set(await withQuiet(batch, now));
  let n = 0;
  for (const id of batch) {
    due.delete(id);
    const site = getSite(id);
    const last = looked.get(id);
    if (!site || (last !== undefined && !quiet.has(id) && !alone.has(id) && now - last < DAY)) continue;
    try {
      n += await lookAt(site, now, last === undefined ? FIRST_DAYS : DAYS);
      await db.run(
        'INSERT INTO robot_looks (site_id, looked_at) VALUES (?, ?) ON CONFLICT (site_id) DO UPDATE SET looked_at = excluded.looked_at',
        id,
        now,
      );
      looked.set(id, now);
    } catch (e) {
      tell('[robots] looking at the visits together', site.domain, e);
    }
  }
  for (const id of batch) if (quiet.has(id) || alone.has(id) || onlineSessions(id).size) due.add(id);
  return n;
}

export function startRobots(): () => void {
  if (process.env.KEEP_ROBOTS_OUT === '0') return () => {};
  const go = async () => {
    if (running) return;
    running = true;
    try {
      const n = await round();
      if (n) console.log(`[robots] ${n} visits set aside`);
    } catch (e) {
      tell('[robots] a round', 'all sites', e);
    } finally {
      running = false;
    }
  };
  const t = setInterval(() => void go(), ROUND_MS);
  const first = setTimeout(() => void go(), MIN);
  return () => {
    clearInterval(t);
    clearTimeout(first);
  };
}

export interface Disguise extends AnonName {
  id: string;
  at: number;
  country: string;
  city: string;
  lat: number;
  lon: number;
  page: string;
}
export interface Robot {
  ids: string[];
  shape: Swarm['shape'];
  visits: number;
  pages: number;
  countries: string[];
  device: string;
  browser: string;
  os: string;
  first: number;
  last: number;
  faces: Disguise[];
}
export interface Robots {
  visits: number;
  robots: Robot[];
}

export async function robotsOf(siteId: string, from: number, to: number): Promise<Robots> {
  const rows = (await rowsOf(siteId)).filter((r) => r.state !== 'people' && r.last_at >= from && r.first_at < to);
  if (!rows.length) return { visits: 0, robots: [] };
  const inside = await query<{ robot: string; n: number | string; faces: string[] }>(
    `SELECT robot, uniqExact(session_id) AS n, groupArray(24)(was) AS faces FROM (
       SELECT robot, session_id, was FROM ${SET_ASIDE}
       WHERE site_id = {site:String} AND from_table = 'events' AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND JSONExtractString(was, 'type') = 'pageview'
       ORDER BY ts DESC)
     GROUP BY robot`,
    { site: siteId, from: chTime(from), to: chTime(to) },
  );
  const counted = new Map(inside.map((r) => [r.robot, r]));
  const by = new Map<string, Robot & { on: Set<string> }>();
  let single = 0;
  for (const r of rows) {
    const c = counted.get(r.id);
    if (!c) continue;
    if (r.shape === 'alone') {
      single += Number(c.n);
      continue;
    }
    const look = JSON.parse(r.look) as Pick<Robot, 'device' | 'browser' | 'os'>;
    const key = r.shape === 'walk' ? r.make : r.id;
    let one = by.get(key);
    if (!one)
      by.set(
        key,
        (one = {
          ids: [],
          shape: r.shape,
          visits: 0,
          pages: 0,
          countries: [],
          device: look.device,
          browser: look.browser,
          os: look.os,
          first: r.first_at,
          last: r.last_at,
          faces: [],
          on: new Set(),
        }),
      );
    one.ids.push(r.id);
    one.visits += Number(c.n);
    one.countries = [...new Set([...one.countries, ...list(r.countries)])];
    for (const p of list(r.pages)) one.on.add(p);
    one.first = Math.min(one.first, r.first_at);
    one.last = Math.max(one.last, r.last_at);
    for (const f of c.faces) {
      if (one.faces.length >= 24) break;
      const e = JSON.parse(f) as {
        visitor_id: string;
        ts: string;
        country: string;
        city: string;
        lat: number;
        lon: number;
        path: string;
      };
      one.faces.push({
        ...anonName(e.visitor_id),
        id: publicVisitorId(e.visitor_id),
        at: Date.parse(e.ts.replace(' ', 'T') + 'Z'),
        country: e.country,
        city: e.city,
        lat: e.lat,
        lon: e.lon,
        page: e.path,
      });
    }
  }
  const robots = [...by.values()].map(({ on, ...r }) => ({ ...r, pages: on.size })).sort((a, b) => b.visits - a.visits);
  return { visits: single + robots.reduce((s, r) => s + r.visits, 0), robots };
}

export async function hitsAside(siteId: string, from: number, to: number): Promise<number> {
  const [r] = await query<{ n: number | string }>(
    `SELECT count() AS n FROM ${SET_ASIDE} WHERE site_id = {site:String} AND from_table = 'events' AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}`,
    { site: siteId, from: chTime(from), to: chTime(to) },
  );
  return Number(r?.n ?? 0);
}
