import { isBrandSearch } from '@ranktape/engine';
import type {
  ClientReport,
  ReportClimb,
  ReportDay,
  ReportFacts,
  ReportPart,
  ReportReplies,
  ReportStep,
  ReportWords,
  ReportWork,
} from '@ranktape/shared/src/clientReport';
import type { RaceView } from '@ranktape/shared/src/race';
import { namedBetween } from '../aiwatch/watch';
import { localDateKey, localMidnight, type Period } from '../api/period';
import { breakdown, overview, timeseries } from '../api/stats';
import { db, getSite, listSites, type Site } from '../db/app';
import { GSC, query } from '../db/clickhouse';
import { listDeploys } from '../grow/deploys';
import { raceView } from '../grow/racing';
import { changeResults } from '../grow/results';
import { metricsOf, whoIs } from '../grow/traffic';
import { addDays, daysFrom, FINAL_READ } from '../gsc/fresh';
import { randomToken } from '../lib/crypto';
import { orElse, tell } from '../lib/fellback';
import { busy } from '../lib/load';
import { publish } from '../live/live';

/**
 * The client report: a month of a site, gathered once and frozen (packages/shared/src/clientReport.ts says
 * what is in it).
 *
 * Everything in it is a number the dashboard already shows, worked out by the same code, over whole days that
 * are over, against the same number of days just before. Google's days end where Google calls them final, and
 * the report says which day that is. What a change did is the same careful verdict as in Before / after: "no
 * clear change" is an answer.
 */

/** Searches Google showed fewer times than this in the period say nothing about a place. */
const SHOWN_ENOUGH = 10;
const PAGE_ONE = 10.5;

export class ReportError extends Error {}

/** The searches of two windows side by side, Google's final days only. */
const CLIMB_SQL = `
SELECT query AS w_query,
  sumIf(clicks, date >= {from:Date}) AS c1,
  sumIf(impressions, date >= {from:Date}) AS i1, sumIf(impressions, date < {from:Date}) AS i0,
  sumIf(position * impressions, date >= {from:Date}) / greatest(sumIf(impressions, date >= {from:Date}), 1) AS p1,
  sumIf(position * impressions, date < {from:Date}) / greatest(sumIf(impressions, date < {from:Date}), 1) AS p0
FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query != '' AND date >= {prevFrom:Date} AND date <= {to:Date} AND ${FINAL_READ}
GROUP BY w_query HAVING sum(impressions) >= ${SHOWN_ENOUGH} ORDER BY sum(impressions) DESC LIMIT 20000`;

const DAILY_SQL = `
SELECT toString(date) AS w_day, sum(clicks) AS w_clicks, sum(impressions) AS w_shown FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {prevFrom:Date} AND date <= {to:Date}
GROUP BY w_day ORDER BY w_day`;

const lastFinal = async (site: Site): Promise<string | null> => {
  const [r] = await query<{ d: string }>(
    `SELECT toString(max(date)) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  return r?.d && r.d !== '1970-01-01' ? r.d : null;
};

/** The months that are over, newest first, and "28d". Six are plenty: a report is about now. */
export function reportPeriods(site: Pick<Site, 'timezone'>, now = Date.now()): string[] {
  const today = localDateKey(new Date(now), site.timezone || 'UTC');
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < 6; i++) {
    m--;
    if (!m) {
      m = 12;
      y--;
    }
    out.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return [...out, '28d'];
}

function range(site: Site, period: string, final: string | null, now: number): { from: string; to: string } {
  if (period === '28d') {
    const yesterday = addDays(localDateKey(new Date(now), site.timezone || 'UTC'), -1);
    // Google is two or three days behind: ending where it ends keeps every number on the same days.
    const to = final && final < yesterday && daysFrom(final, yesterday) <= 5 ? final : yesterday;
    return { from: addDays(to, -27), to };
  }
  if (!reportPeriods(site, now).includes(period))
    throw new ReportError('Pick a month that is over, from the last six.');
  const [y, m] = period.split('-').map(Number) as [number, number];
  return { from: `${period}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
}

const asPeriod = (site: Site, from: string, to: string): Period => {
  const tz = site.timezone || 'UTC';
  const at = (day: string) => {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number];
    return localMidnight(y, m, d, tz);
  };
  const n = daysFrom(from, to) + 1;
  return {
    key: 'custom',
    from: at(from),
    to: at(addDays(to, 1)),
    prevFrom: at(addDays(from, -n)),
    prevTo: at(from),
    interval: 'day',
    tz,
  };
};

interface ClimbRow {
  w_query: string;
  c1: number;
  i1: number;
  i0: number;
  p1: number;
  p0: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The searches that moved the most, worth showing first: most of them up, and the falls too, so the page can
 * be believed.
 */
export function climbOf(
  rows: ClimbRow[],
  names: string[],
  volumes: Map<string, { volume?: number }>,
): { climb: ReportClimb[]; pageOne: number; pageOneBefore: number } {
  const real = rows
    .map((r) => ({
      q: r.w_query,
      clicks: Number(r.c1),
      i1: Number(r.i1),
      i0: Number(r.i0),
      p1: Number(r.p1),
      p0: Number(r.p0),
    }))
    .filter((r) => !isBrandSearch(r.q, names));
  const pageOne = real.filter((r) => r.i1 >= SHOWN_ENOUGH && r.p1 <= PAGE_ONE).length;
  const pageOneBefore = real.filter((r) => r.i0 >= SHOWN_ENOUGH && r.p0 <= PAGE_ONE).length;
  const moved = real
    .filter((r) => r.i1 >= SHOWN_ENOUGH)
    .map((r) => {
      const from = r.i0 >= SHOWN_ENOUGH ? r.p0 : null;
      // Climbing from 12 to 4 is worth more than from 60 to 40, and more on a search many see.
      const depth = (p: number) => Math.log2(Math.min(p, 60) + 1);
      return { r, from, gain: ((from === null ? depth(20) : depth(from)) - depth(r.p1)) * Math.log10(r.i1 + r.i0 + 1) };
    });
  const up = moved
    .filter((m) => (m.from === null ? m.r.p1 <= 20 : m.from - m.r.p1 >= 0.5))
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 7);
  const down = moved
    .filter((m) => m.from !== null && m.r.p1 - m.from >= 0.5)
    .sort((a, b) => a.gain - b.gain)
    .slice(0, 3);
  const climb = [...up, ...down].map(({ r, from }) => ({
    q: r.q,
    from: from === null ? null : r1(from),
    to: r1(r.p1),
    clicks: r.clicks,
    volume: volumes.get(r.q.toLowerCase())?.volume ?? null,
  }));
  return { climb, pageOne, pageOneBefore };
}

async function gatherReport(
  site: Site,
  period: string,
  now = Date.now(),
): Promise<{ facts: ReportFacts; race: RaceView | null }> {
  const final = await lastFinal(site);
  const { from, to } = range(site, period, final, now);
  const days = daysFrom(from, to) + 1;
  const p = asPeriod(site, from, to);
  const AI = { channel: 'ai_search' };
  // Google's window: the same start, ending on its last final day when that is earlier, against as many days
  // before.
  const gTo = final && final < to ? final : to;
  const gDays = final && gTo >= from ? daysFrom(from, gTo) + 1 : 0;
  const g = { site: site.id, from, to: gTo, prevFrom: addDays(from, -gDays) };
  const [o, series, ai, engines, daily, searches, who, volumes, race, results, deploys, named] = await Promise.all([
    overview(site, p, {}),
    timeseries(site, p, {}, { compare: true }),
    overview(site, p, AI),
    breakdown(site, p, AI, 'ai_engine', 6),
    gDays ? query<{ w_day: string; w_clicks: number; w_shown: number }>(DAILY_SQL, g) : [],
    gDays ? query<ClimbRow>(CLIMB_SQL, g) : [],
    whoIs(site),
    metricsOf(site.id),
    raceView(site).catch(orElse<RaceView | null>(null, '[report] the rivals', site.domain)),
    changeResults(site, now),
    listDeploys(site.id, 200),
    namedBetween(site, from, to).catch(orElse(null, '[report] who AIs name', site.domain)),
  ]);
  const byDay = new Map(daily.map((d) => [d.w_day, { clicks: Number(d.w_clicks), shown: Number(d.w_shown) }]));
  const google: ReportFacts['google'] = gDays
    ? (() => {
        const list: ReportDay[] = Array.from({ length: gDays }, (_, i) => ({
          day: addDays(from, i),
          n: byDay.get(addDays(from, i))?.clicks ?? 0,
          was: byDay.get(addDays(g.prevFrom, i))?.clicks ?? 0,
        }));
        const shown = (start: string) =>
          Array.from({ length: gDays }, (_, i) => byDay.get(addDays(start, i))?.shown ?? 0).reduce((a, b) => a + b, 0);
        return {
          clicks: list.reduce((a, d) => a + d.n, 0),
          before: list.reduce((a, d) => a + d.was, 0),
          shown: shown(from),
          shownBefore: shown(g.prevFrom),
          to: gTo,
          daily: list,
          pageOne: 0,
          pageOneBefore: 0,
        };
      })()
    : null;
  const c = climbOf(searches, who.names, volumes);
  if (google) {
    google.pageOne = c.pageOne;
    google.pageOneBefore = c.pageOneBefore;
  }
  const points = new Map(series.points.map((x) => [x.bucket, x.visitors]));
  const prev = series.previous ?? [];
  const tz = site.timezone || 'UTC';
  // A change nobody described (the tag noticed a new version) tells a client nothing.
  const inside = deploys.filter((d) => {
    if (!d.message.trim()) return false;
    const at = localDateKey(new Date(d.at), tz);
    return at >= from && at <= to;
  });
  const resultOf = new Map(results.flatMap((r) => r.ids.map((id) => [id, r] as const)));
  const work: ReportWork[] = inside.slice(0, 12).map((d) => {
    // The longest look that is ready says the most; before the first one it is too early to say.
    const ready = [...(resultOf.get(d.id)?.checkpoints ?? [])].reverse().find((x) => x.verdict !== 'too_early');
    return {
      id: d.id,
      day: localDateKey(new Date(d.at), tz),
      what: d.message.trim().slice(0, 200),
      verdict: ready?.verdict ?? 'too_early',
      said: ready?.said ?? 'Too early to say what it did.',
    };
  });
  const money = Number(o.current.revenue) || 0;
  const moneyBefore = Number(o.previous.revenue) || 0;
  const facts: ReportFacts = {
    v: 1,
    domain: site.domain,
    name: who.brand || site.domain,
    currency: site.currency,
    period,
    from,
    to,
    days,
    google,
    visits: {
      people: Number(o.current.visitors) || 0,
      before: Number(o.previous.visitors) || 0,
      daily: Array.from({ length: days }, (_, i) => ({
        day: addDays(from, i),
        n: points.get(addDays(from, i)) ?? 0,
        was: prev[i]?.visitors ?? 0,
      })),
    },
    money: money || moneyBefore ? { made: money, before: moneyBefore, orders: Number(o.current.orders) || 0 } : null,
    climb: c.climb,
    rivals: race && race.rows.some((r) => r.fits) && race.racers.length > 1 ? race.racers : null,
    ai: {
      people: Number(ai.current.visitors) || 0,
      before: Number(ai.previous.visitors) || 0,
      from: engines.filter((e) => e.name).map((e) => ({ name: String(e.name), people: Number(e.visitors) })),
      named: named?.asked ? { asked: named.asked, names: named.names.sort((a, b) => b.times - a.times) } : null,
    },
    work,
  };
  return { facts, race };
}

/**
 * Up to three things to do next, from the race: what is in reach first, and a page that exists is made
 * better.
 */
export function stepsFrom(race: RaceView | null): ReportStep[] {
  const chase = (race?.rows ?? []).filter((r) => r.side !== 'ahead' && r.volume !== null);
  const seen = new Set<string>();
  const out: ReportStep[] = [];
  for (const r of [...chase.filter((x) => x.reach), ...chase.filter((x) => !x.reach)]) {
    if (out.length >= 3) break;
    // Two searches answered by one page are one piece of work.
    if (r.page && seen.has(r.page)) continue;
    if (r.page) seen.add(r.page);
    const lead = r.rivals[0];
    const name = race!.racers.find((x) => x.host === lead?.host)?.name;
    out.push({
      id: `s${out.length + 1}-${r.q.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}`,
      title: r.page ? `Make your page better for “${r.q}”` : `Write the page people look for with “${r.q}”`,
      why: `${r.volume!.toLocaleString('en-US')} searches a month.${name && lead ? ` ${name} is at ${Math.round(lead.place)}, you ${r.you ? `at ${Math.round(r.you.place)}` : 'aren’t there yet'}.` : ''}`,
    });
  }
  return out;
}

// kept

export interface ReportRow {
  id: string;
  site_id: string;
  token: string;
  period: string;
  facts: string;
  words: string;
  replies: string;
  made_at: number;
  made_by: string;
  sent_at: number | null;
  opens: number;
  first_open_at: number | null;
  last_open_at: number | null;
  /** when somebody of the team last looked at it: answers after this are news */
  read_at: number | null;
}

const PARTS: ReportPart[] = ['money', 'visits', 'climb', 'rivals', 'ai', 'work', 'made'];
const line = (x: unknown, most: number) =>
  typeof x === 'string'
    ? x
        .replace(/[ \t]+/g, ' ')
        .trim()
        .slice(0, most)
    : '';

/** What a person (or their AI) wrote, kept short and plain. What isn't given stays as it was. */
export function cleanWords(input: unknown, had: ReportWords): ReportWords {
  const x = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const by = (x.by && typeof x.by === 'object' ? x.by : null) as Record<string, unknown> | null;
  const site = by
    ? line(by.site, 100)
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
    : had.by.site;
  return {
    note: 'note' in x ? line(x.note, 1200) : had.note,
    by: by ? { name: line(by.name, 60), site: /^[a-z0-9.-]+\.[a-z]{2,}$/.test(site) ? site : '' } : had.by,
    next: Array.isArray(x.next)
      ? x.next
          .slice(0, 5)
          .map((s, i) => ({
            id: line((s as ReportStep)?.id, 60) || `own-${i + 1}-${randomToken(4)}`,
            title: line((s as ReportStep)?.title, 140),
            why: line((s as ReportStep)?.why, 260),
          }))
          .filter((s) => s.title)
      : had.next,
    hide: Array.isArray(x.hide) ? PARTS.filter((p) => (x.hide as unknown[]).includes(p)) : had.hide,
  };
}

const parse = <T>(raw: string, empty: T, what: string, who: string): T => {
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    // We wrote it: text that doesn't read back is damage, and it is said.
    tell(`[report] reading ${what}`, who, e);
    // A copy: what is written on this report must never show up on the next one.
    return structuredClone(empty);
  }
};
const NO_WORDS: ReportWords = { note: '', by: { name: '', site: '' }, next: [], hide: ['money'] };
const NO_REPLIES: ReportReplies = { yes: {}, says: [] };
export const wordsOf = (r: ReportRow): ReportWords =>
  parse(r.words, NO_WORDS, 'what was written on a report', r.site_id);
export const repliesOf = (r: ReportRow): ReportReplies =>
  parse(r.replies, NO_REPLIES, 'what a client answered', r.site_id);
export const factsOf = (r: ReportRow): ReportFacts | null =>
  parse<ReportFacts | null>(r.facts, null, 'a report', r.site_id);

/**
 * Who the last report this team made is from, and whether our name was off it: set once, on every report
 * after.
 */
async function lastFrom(site: Site): Promise<Pick<ReportWords, 'by' | 'hide'>> {
  if (!site.team_id) return NO_WORDS;
  const rows = await db.all<ReportRow>(
    'SELECT r.* FROM client_reports r JOIN sites s ON s.id = r.site_id WHERE s.team_id = ? ORDER BY r.made_at DESC LIMIT 5',
    site.team_id,
  );
  const last = rows.map(wordsOf).find((w) => w.by.name || w.by.site);
  return last
    ? { by: last.by, hide: [...NO_WORDS.hide, ...(last.hide.includes('made') ? (['made'] as const) : [])] }
    : NO_WORDS;
}

/**
 * Make (or make again) the report of a period. Made again, its numbers are new and its link, words and
 * answers stay.
 */
export async function makeReport(
  site: Site,
  period: string,
  by: string,
  words?: unknown,
  now = Date.now(),
): Promise<ReportRow> {
  const { facts, race } = await gatherReport(site, period, now);
  const had = await db.get<ReportRow>('SELECT * FROM client_reports WHERE site_id = ? AND period = ?', site.id, period);
  const start = had ? wordsOf(had) : { ...NO_WORDS, ...(await lastFrom(site)), next: stepsFrom(race) };
  const next = cleanWords(words, start);
  if (had)
    await db.run(
      'UPDATE client_reports SET facts = ?, words = ?, made_at = ? WHERE id = ?',
      JSON.stringify(facts),
      JSON.stringify(next),
      now,
      had.id,
    );
  else {
    await db.run(
      'INSERT INTO client_reports (id, site_id, token, period, facts, words, replies, made_at, made_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, period) DO NOTHING',
      randomToken(9),
      site.id,
      randomToken(18),
      period,
      JSON.stringify(facts),
      JSON.stringify(next),
      JSON.stringify(NO_REPLIES),
      now,
      by,
    );
  }
  publish(site.id, 'grow', { type: 'report' });
  return (await db.get<ReportRow>('SELECT * FROM client_reports WHERE site_id = ? AND period = ?', site.id, period))!;
}

export const listReports = (siteId: string): Promise<ReportRow[]> =>
  db.all<ReportRow>('SELECT * FROM client_reports WHERE site_id = ? ORDER BY made_at DESC LIMIT 60', siteId);
export const reportOf = async (siteId: string, id: string): Promise<ReportRow | null> =>
  (await db.get<ReportRow>('SELECT * FROM client_reports WHERE site_id = ? AND id = ?', siteId, id)) ?? null;
export const reportByToken = async (token: string): Promise<ReportRow | null> =>
  /^[\w-]{16,64}$/.test(token)
    ? ((await db.get<ReportRow>('SELECT * FROM client_reports WHERE token = ?', token)) ?? null)
    : null;

export async function writeOn(row: ReportRow, words: unknown): Promise<ReportRow> {
  await db.run(
    'UPDATE client_reports SET words = ? WHERE id = ?',
    JSON.stringify(cleanWords(words, wordsOf(row))),
    row.id,
  );
  return (await reportOf(row.site_id, row.id))!;
}

/** What the client gets: a part the maker hid is not in the answer at all. */
export function forClient(row: ReportRow, ownName = true): ClientReport | null {
  const facts = factsOf(row);
  if (!facts) return null;
  const { hide, ...words } = wordsOf(row);
  const off = new Set(hide);
  return {
    facts: {
      ...facts,
      money: off.has('money') ? null : facts.money,
      visits: off.has('visits') && facts.google ? { people: 0, before: 0, daily: [] } : facts.visits,
      climb: off.has('climb') ? [] : facts.climb,
      rivals: off.has('rivals') ? null : facts.rivals,
      ai: off.has('ai') ? { people: 0, before: 0, from: [], named: null } : facts.ai,
      work: off.has('work') ? [] : facts.work,
    },
    words,
    replies: repliesOf(row),
    madeAt: Number(row.made_at),
    made: !(ownName && off.has('made')),
  };
}

export async function noteOpen(row: ReportRow, now = Date.now()): Promise<void> {
  // One reading is one opening: a page reloaded within half an hour is the same person still reading.
  if (row.last_open_at && now - Number(row.last_open_at) < 30 * 60_000) return;
  await db.run(
    'UPDATE client_reports SET opens = opens + 1, first_open_at = COALESCE(first_open_at, ?), last_open_at = ? WHERE id = ?',
    now,
    now,
    row.id,
  );
  publish(row.site_id, 'grow', { type: 'report' });
}

/** What the client answered since anybody of the team last looked. */
export function newReplies(row: Pick<ReportRow, 'site_id' | 'replies' | 'read_at'>): {
  yes: number;
  says: ReportReplies['says'];
} {
  const r = parse(row.replies, NO_REPLIES, 'what a client answered', row.site_id);
  const read = Number(row.read_at ?? 0);
  return { yes: Object.values(r.yes).filter((at) => at > read).length, says: r.says.filter((m) => m.at > read) };
}

export const noteRead = async (row: ReportRow, now = Date.now()): Promise<void> => {
  const n = newReplies(row);
  if (n.yes || n.says.length) await db.run('UPDATE client_reports SET read_at = ? WHERE id = ?', now, row.id);
};

/** The client pressed "Go ahead" on a step, or wrote a line. Returns the step's title when it is a new yes. */
export async function reply(
  row: ReportRow,
  input: { step?: unknown; says?: unknown },
  now = Date.now(),
): Promise<{ replies: ReportReplies; said: string | null }> {
  const step = wordsOf(row).next.find((s) => s.id === input.step);
  const says = line(input.says, 600);
  if (!step && !says) throw new ReportError('Nothing to send.');
  let had = row.replies;
  let r = repliesOf(row);
  let fresh: string | null = null;
  // Two buttons pressed one after the other must both count: written only over what was read, or read again.
  for (let turn = 0; ; turn++) {
    fresh = step && !r.yes[step.id] ? step.title : null;
    if (step && fresh) r.yes[step.id] = now;
    if (says) r.says = [...r.says, { at: now, text: says }].slice(-20);
    if (
      (
        await db.run(
          'UPDATE client_reports SET replies = ? WHERE id = ? AND replies = ?',
          JSON.stringify(r),
          row.id,
          had,
        )
      ).changes
    )
      break;
    const again = await reportOf(row.site_id, row.id);
    if (!again || turn > 4) throw new ReportError('That could not be kept. Press it once more.');
    had = again.replies;
    r = repliesOf(again);
  }
  publish(row.site_id, 'grow', { type: 'report' });
  return { replies: r, said: fresh ? `Go ahead: ${fresh}` : says ? 'A message' : null };
}

// every month, by itself

/** From this day of the month Google's last days are final, so the report is whole. */
const READY_ON = 4;

/** Sites that send reports get last month's made for them, waiting for a look and a word before it is sent. */
async function makeDue(now = Date.now(), most = 5): Promise<number> {
  const rows = await db.all<{ site_id: string }>(
    'SELECT site_id FROM client_reports GROUP BY site_id HAVING max(sent_at) IS NOT NULL ORDER BY site_id',
  );
  const live = new Set(listSites().map((s) => s.id));
  let made = 0;
  for (const { site_id } of rows) {
    if (made >= most) break;
    const site = live.has(site_id) ? getSite(site_id) : null;
    if (!site || site.domain.endsWith('.local')) continue;
    const today = localDateKey(new Date(now), site.timezone || 'UTC');
    if (Number(today.slice(8)) < READY_ON) continue;
    const month = reportPeriods(site, now)[0]!;
    if (await db.get('SELECT id FROM client_reports WHERE site_id = ? AND period = ?', site_id, month)) continue;
    await makeReport(site, month, 'RankTape', undefined, now).then(
      () => made++,
      (e) => console.error('[report] the monthly one could not be made', site.domain, (e as Error).message),
    );
  }
  return made;
}

export function startClientReports(): () => void {
  let going = false;
  const t = setInterval(() => {
    if (going || busy()) return;
    going = true;
    void makeDue()
      .catch((e) => console.error('[report] monthly', (e as Error).message))
      .finally(() => {
        going = false;
      });
  }, 3_600_000);
  return () => clearInterval(t);
}
