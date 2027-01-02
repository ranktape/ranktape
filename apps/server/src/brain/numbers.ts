import {
  answersByApp,
  BOTS,
  hostOf,
  isBrandSearch,
  updatesBetween,
  type AgedReport,
  type AiAnswer,
  type MadeReport,
} from '@ranktape/engine';
import type { LookId, WeekJob } from '@ranktape/shared';
import { OPENED_PAGE } from '../analytics/counted';
import { NEW_SALE, SALE } from '../analytics/money';
import { climb } from '../analytics/standing';
import { localDateKey, localMidnight, resolvePeriod, type Period } from '../api/period';
import { keyPageRe } from '../api/stats';
import type { AuditSummary } from '../audit/audit';
import { watchedAnswers } from '../aiwatch/answers';
import { squashName } from '../aiwatch/read';
import { db, type Site } from '../db/app';
import { chTime, EVENTS, GSC, query, SIGNALS } from '../db/clickhouse';
import { googleUpdates } from '../google/updates';
import { buildPlan } from '../grow/build';
import { rivalsOf } from '../grow/racing';
import { latestTest } from '../grow/store';
import { library, NOT_A_TARGET, whoIs } from '../grow/traffic';
import { addDays, daysFrom, FINAL_READ } from '../gsc/fresh';
import { gscState, normalizePage, searchWindow } from '../gsc/gsc';
import { whatIf } from '../gsc/whatif';
import { whyClicks } from '../gsc/whyread';
import { domainView, linkFrom, placeWithout } from '../linkmap/watch';
import { orElse } from '../lib/fellback';
import type { Reading } from './judge';
import {
  afterLook,
  buildLook,
  googleLook,
  lifts,
  linksLook,
  madeLook,
  namedLook,
  oldLook,
  placeLook,
  type AfterFacts,
  type Answered,
  type LinkFacts,
  type PageClicks,
  type ReadByAi,
  type ShutOut,
  type Win,
} from './looks';
import type { TheWeek } from './news';

/**
 * One website's own numbers for the eight questions of the week (looks.ts has the rules). Each question is
 * read apart from the others: one that fails is logged and its answer is "couldn't be read", which is never
 * shown as good.
 *
 * All of it is about the last four whole weeks, ending yesterday in the website's own time zone, or on
 * Google's last finished day for Google's numbers.
 */

const DAYS = 28;
const DAY = 86_400_000;

const dayAgo = (site: Pick<Site, 'timezone'>, now: number) =>
  addDays(localDateKey(new Date(now), site.timezone || 'UTC'), -1);

/** The four whole weeks up to yesterday. */
function fourWeeksTo(site: Pick<Site, 'timezone'>, now: number): Period {
  const to = dayAgo(site, now);
  return resolvePeriod('custom', site.timezone || 'UTC', new Date(now), { from: addDays(to, 1 - DAYS), to });
}

export function pathOf(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return url;
  }
  try {
    path = decodeURIComponent(path);
  } catch {}
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

const part = <T>(site: Site, what: string, read: () => Promise<T>): Promise<T | undefined> =>
  read().catch(orElse(undefined, `[week] ${what}`, site.domain));

// Google

const LONG = 7 * 16;
const TOTALS_SQL = `
SELECT toString(date) AS w_day, sum(clicks) AS w_clicks FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query = '' AND page = '' AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}
GROUP BY w_day ORDER BY w_day`;

async function googleNumbers(site: Site, p: Period) {
  const [state, w] = await Promise.all([gscState(site), searchWindow(site, p)]);
  const connected = Boolean(state.connected && state.property) || w !== null;
  if (!w)
    return { connected, why: connected ? ({ available: false, why: 'none' } as const) : null, days: [], last: null };
  const [why, days] = await Promise.all([
    whyClicks(site, p),
    query<{ w_day: string; w_clicks: number }>(TOTALS_SQL, { site: site.id, from: addDays(w.to, 1 - LONG), to: w.to }),
  ]);
  return { connected, why, days: days.map((d) => ({ date: d.w_day, clicks: Number(d.w_clicks) })), last: w.to };
}

/** Where a lift takes a search: the middle of the next part of the road, not its top. */
const TARGET = { one: 8, three: 3, first: 1, two: 15 } as const;

async function placeNumbers(site: Site, p: Period) {
  const c = await climb(site, p);
  const wins = new Map<string, Win>();
  // One small question each: at most two searches from each part of the road.
  await Promise.all(
    lifts(c).map(async (d) => {
      if (d.into === 'back') return;
      const said = await part(site, 'what a better place would bring', () => whatIf(site, d.q, d.page));
      const spot = said?.available
        ? said.spots.find((s) => s.position === TARGET[d.into as keyof typeof TARGET])
        : undefined;
      if (!said?.available) return;
      const known = spot && spot.clicks !== null && spot.lo !== null && spot.hi !== null;
      wins.set(d.q, {
        more: known ? spot.clicks! - said.now.clicks : null,
        lo: known ? Math.max(0, spot.lo! - said.now.clicks) : null,
        hi: known ? Math.max(0, spot.hi! - said.now.clicks) : null,
        up: said.up,
      });
    }),
  );
  return { climb: c, wins };
}

// after the click

/** Visits from Google and from AI apps: the two doors the week is about. */
const FOUND = "channel IN ('organic_search', 'ai_search')";
const IN_DATES = "site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}";
/**
 * One visit a row. "Left right away" is the same rule as everywhere: one page, under ten seconds, nothing
 * done.
 */
const VISITS_SQL = `
  SELECT session_id AS w_visit, any(entry_path) AS w_entry, any(channel) = 'ai_search' AS w_ai, any(visitor_id) AS w_who,
    countIf(${OPENED_PAGE}) AS w_pages, sumIf(engaged_ms, type = 'engagement') AS w_ms,
    countIf(type IN ('event', 'revenue', 'identify') AND NOT startsWith(name, 'Outbound')) AS w_acts,
    max(${OPENED_PAGE} AND match(path, {keyRe:String})) AS w_looked, max(${NEW_SALE}) AS w_paid
  FROM ${EVENTS} WHERE ${IN_DATES} AND ${FOUND} GROUP BY session_id HAVING w_pages > 0`;
const LEFT = 'w_pages <= 1 AND w_ms < 10000 AND w_acts = 0';

const AFTER_SQL = `
SELECT grouping(w_entry) AS w_all, w_entry, count() AS came, countIf(${LEFT}) AS gone, countIf(w_looked) AS looked, countIf(w_paid) AS paid, uniqExactIf(w_who, w_ai) AS ai
FROM (${VISITS_SQL}) GROUP BY GROUPING SETS ((w_entry), ()) ORDER BY came DESC LIMIT 1000`;

const DEAD_SQL = `
SELECT selector AS w_sel, any(label) AS w_label, topK(1)(path)[1] AS w_path, uniqExact(session_id) AS w_visits FROM ${SIGNALS}
WHERE ${IN_DATES} AND kind = 'dead' AND session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${IN_DATES} AND ${FOUND} AND ${OPENED_PAGE})
GROUP BY w_sel ORDER BY w_visits DESC, w_sel LIMIT 20`;

/** What this site has at all, whoever came: visits, a page where people buy, sales. */
const HAS_SQL = `
SELECT countIf(${OPENED_PAGE}) AS visits, countIf(${OPENED_PAGE} AND match(path, {keyRe:String})) AS keys, countIf(${SALE}) AS sales
FROM ${EVENTS} WHERE ${IN_DATES}`;

async function afterNumbers(
  site: Site,
  p: Period,
): Promise<{ facts: AfterFacts | null; anyVisits: boolean; people: number }> {
  const params = { site: site.id, from: chTime(p.from), to: chTime(p.to), keyRe: keyPageRe(site) };
  const [rows, dead, [has], paid] = await Promise.all([
    query<{ w_all: number; w_entry: string; came: number; gone: number; looked: number; paid: number; ai: number }>(
      AFTER_SQL,
      params,
    ),
    query<{ w_sel: string; w_label: string; w_path: string; w_visits: number }>(DEAD_SQL, params),
    query<{ visits: number; keys: number; sales: number }>(HAS_SQL, params),
    db.get<{ one: number }>('SELECT 1 AS one FROM payments WHERE site_id = ? LIMIT 1', site.id),
  ]);
  let anyVisits = Number(has?.visits ?? 0) > 0;
  // Quiet for four weeks is not the same as never set up.
  if (!anyVisits)
    anyVisits =
      (
        await query<{ one: number }>(`SELECT 1 AS one FROM ${EVENTS} WHERE site_id = {site:String} LIMIT 1`, {
          site: site.id,
        })
      ).length > 0;
  const all = rows.find((r) => Number(r.w_all));
  const facts: AfterFacts = {
    came: Number(all?.came ?? 0),
    left: Number(all?.gone ?? 0),
    looked: Number(has?.keys ?? 0) > 0 ? Number(all?.looked ?? 0) : null,
    paid: Number(has?.sales ?? 0) > 0 || paid ? Number(all?.paid ?? 0) : null,
    entries: rows
      .filter((r) => !Number(r.w_all))
      .map((r) => ({ path: r.w_entry || '/', came: Number(r.came), left: Number(r.gone) })),
    dead: dead.map((d) => ({ label: d.w_label, selector: d.w_sel, path: d.w_path || '/', visits: Number(d.w_visits) })),
  };
  return { facts, anyVisits, people: Number(all?.ai ?? 0) };
}

// the AI apps

/** Every answer we have since `from`: the ones read for the site, and the ones the owner's own AI logged. */
async function answersSince(site: Site, from: number, now: number): Promise<AiAnswer[]> {
  const [logged, watched] = await Promise.all([
    library.read<AiAnswer[]>(site.id, 'ai', []),
    watchedAnswers(site.id, (now - from) / DAY, now),
  ]);
  return [...logged.filter((a) => a.at > from && a.at <= now), ...watched];
}

/** Pages AI apps read in answers that named others and left the site out, the most read first. */
export function readWithoutYou(answers: AiAnswer[], own: string, rivals: string[]): ReadByAi[] {
  const taken = (host: string) => [own, ...rivals].some((h) => host === h || host.endsWith(`.${h}`));
  const by = new Map<string, ReadByAi>();
  for (const a of answers) {
    if (a.named || !a.others.length) continue;
    for (const url of new Set(a.sources)) {
      const host = hostOf(url).replace(/^www\./, '');
      // A rival's own page won't name you, and nobody can be added to a search engine or a video site by
      // writing to it.
      if (!host || taken(host) || NOT_A_TARGET.test(host)) continue;
      const key = url.replace(/[?#].*$/, '');
      const p = by.get(key) ?? { url: key, host, answers: 0, question: a.question };
      p.answers++;
      by.set(key, p);
    }
  }
  return [...by.values()].sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url));
}

/** The readers of AI search the site's last test found shut out, by its robots.txt or by its server. */
export async function shutOut(site: Site): Promise<{ at: number; shut: ShutOut[] } | null> {
  const test = await latestTest(site.id);
  if (!test || test.report.local) return null;
  const shut: ShutOut[] = [];
  for (const [id, by] of [
    ['ai-robots', 'robots'],
    ['ai-firewall', 'server'],
  ] as const) {
    const c = test.report.checks.find((x) => x.id === id);
    if (c?.status !== 'fail') continue;
    const saw = (c.evidence ?? []).map((e) => e.saw ?? '').join('\n');
    for (const b of BOTS)
      if (b.purpose === 'answers' && !b.onlyWhenAsked && new RegExp(`(^|[^\\w-])${b.token}($|[^\\w-])`, 'm').test(saw))
        shut.push({ token: b.token, label: b.label, by });
  }
  return { at: test.at, shut };
}

async function namedNumbers(site: Site, now: number) {
  const [answers, who, rivals, watching, doors] = await Promise.all([
    answersSince(site, now - DAYS * DAY, now),
    whoIs(site),
    rivalsOf(site),
    db.get<{ one: number }>('SELECT 1 AS one FROM ai_watch WHERE site_id = ? LIMIT 1', site.id),
    shutOut(site),
  ]);
  const others = new Map<string, { name: string; n: number }>();
  for (const a of answers) {
    // One answer names a product once, however it writes it.
    for (const [key, name] of new Map(
      a.others.filter((o) => o && !isBrandSearch(o, who.names)).map((o) => [squashName(o), o]),
    )) {
      const o = others.get(key) ?? { name, n: 0 };
      o.n++;
      others.set(key, o);
    }
  }
  return {
    asks: Boolean(watching) || answers.length > 0,
    answers: {
      asked: answers.length,
      named: answers.filter((a) => a.named).length,
      apps: answersByApp(answers),
      others: [...others.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    },
    brand: who.brand,
    places: readWithoutYou(
      answers,
      site.domain.replace(/^www\./, ''),
      rivals.map((r) => r.host),
    ),
    shut: doors?.shut ?? [],
  };
}

// its links

/** What the Domain screen shows, and where this domain stood before the links of these four weeks. */
async function linkNumbers(site: Site, now: number): Promise<LinkFacts> {
  const view = await domainView(site, now);
  return { view, without: view.domain ? placeWithout(view.domain, now - DAYS * DAY) : null };
}

// the pages themselves

/** The last reading of the site's own pages: its test, or its deeper check, whichever is newer and saw more. */
export interface Check {
  at: number;
  made: MadeReport | null;
  aged: AgedReport | null;
  /** the pages it opened, to tell "that page is fine now" from "that page wasn't read this time" */
  opened: () => Promise<Set<string>>;
}

/** The deeper check reads more pages, so it is believed over a newer small test for this long. */
const DEEPER_FOR = 14 * DAY;

async function lastCheck(site: Site): Promise<Check | null> {
  const [audit, test] = await Promise.all([
    db.get<{ id: string; at: number; summary: string }>(
      "SELECT id, finished_at AS at, summary FROM audits WHERE site_id = ? AND status = 'done' AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1",
      site.id,
    ),
    latestTest(site.id),
  ]);
  const found: Array<Check & { read: number }> = [];
  if (audit) {
    const s = JSON.parse(audit.summary || '{}') as Partial<AuditSummary>;
    if (s.made || s.aged) {
      const opened = async () =>
        new Set(
          (
            await db.all<{ url: string }>('SELECT url FROM audit_pages WHERE audit_id = ? AND status = 200', audit.id)
          ).map((r) => pathOf(r.url)),
        );
      found.push({
        at: Number(audit.at),
        made: s.made ?? null,
        aged: s.aged ?? null,
        opened,
        read: s.aged?.read ?? s.made?.read ?? 0,
      });
    }
  }
  // A test of a site on somebody's own computer says nothing about the pages people see.
  if (test && !test.report.local && (test.report.made || test.report.aged)) {
    const { made, aged, pages } = test.report;
    found.push({
      at: test.at,
      made: made ?? null,
      aged: aged ?? null,
      opened: async () => new Set(pages.map((x) => pathOf(x.url))),
      read: aged?.read ?? made?.read ?? 0,
    });
  }
  const [a, b] = found.sort((x, y) => y.at - x.at);
  return (b && b.read > a!.read && a!.at - b.at < DEEPER_FOR ? b : a) ?? null;
}

const PAGES_SQL = `
SELECT page AS w_page, sumIf(clicks, date >= {from:Date}) AS c1, sumIf(clicks, date < {from:Date}) AS c0 FROM ${GSC} FINAL
WHERE site_id = {site:String} AND query != '' AND date >= {far:Date} AND date <= {to:Date} AND has({pages:Array(String)}, page) AND ${FINAL_READ}
GROUP BY w_page`;

async function pageNumbers(site: Site, p: Period, check: Check | null, first: string | null, last: string | null) {
  const aged = check?.aged?.pages.map((x) => x.url) ?? [];
  const copies = check?.made?.groups.flatMap((g) => g.pages.map((x) => x.url)) ?? [];
  const urls = [...new Set([...aged, ...copies])].slice(0, 2_000);
  if (!urls.length) return { clicks: null, visits: null };
  const googleRows = async (): Promise<Map<string, PageClicks> | null> => {
    if (!last || !first || !aged.length) return null;
    const from = addDays(last, 1 - DAYS);
    const far = addDays(from, -3 * DAYS);
    const rows = await query<{ w_page: string; c1: number; c0: number }>(PAGES_SQL, {
      site: site.id,
      from,
      far,
      to: last,
      pages: aged.map(normalizePage),
    });
    const by = new Map(rows.map((r) => [r.w_page, r]));
    // Google's days before these four weeks, as many as we hold: under four weeks of them say nothing about
    // "before".
    const held = Math.min(3 * DAYS, daysFrom(first > far ? first : far, from));
    return new Map(
      aged.map((u) => {
        const r = by.get(normalizePage(u));
        return [
          pathOf(u),
          { now: Number(r?.c1 ?? 0), before: held >= DAYS ? (Number(r?.c0 ?? 0) * DAYS) / held : null },
        ];
      }),
    );
  };
  const visitRows = async () => {
    const rows = await query<{ w_path: string; w_visits: number }>(
      `SELECT path AS w_path, uniqExact(session_id) AS w_visits FROM ${EVENTS} WHERE ${IN_DATES} AND ${OPENED_PAGE} AND has({paths:Array(String)}, path) GROUP BY w_path`,
      { site: site.id, from: chTime(p.from), to: chTime(p.to), paths: urls.map(pathOf) },
    );
    return new Map(rows.map((r) => [r.w_path, Number(r.w_visits)]));
  };
  const [clicks, visits] = await Promise.all([
    part(site, 'the clicks of its older pages', googleRows),
    part(site, 'the visits of its copies', visitRows),
  ]);
  return { clicks: clicks ?? null, visits: visits ?? null };
}

// all eight

export interface Numbers {
  answers: Record<LookId, Answered>;
  check: Check | null;
  /** things a job may ask for that the site has now, as those jobs are called: "build:calculator:fee late" */
  built: Set<string>;
}

export async function readNumbers(site: Site, now: number, shared: TheWeek): Promise<Numbers> {
  const p = fourWeeksTo(site, now);
  const google = shared.week.google;
  const [g, place, after, named, links, checked, build, updates] = await Promise.all([
    part(site, 'its clicks from Google', () => googleNumbers(site, p)),
    part(site, 'its places on Google', () => placeNumbers(site, p)),
    part(site, 'what people did after the click', () => afterNumbers(site, p)),
    part(site, 'what AI apps answered', () => namedNumbers(site, now)),
    part(site, 'who links to it', () => linkNumbers(site, now)),
    part(site, 'the last check of its pages', async () => ({ check: await lastCheck(site) })),
    part(site, 'what it could build', () => buildPlan(site, now)),
    googleUpdates(),
  ]);
  const check = checked?.check ?? null;
  const pages = await pageNumbers(site, p, check, g?.days[0]?.date ?? null, g?.last ?? null);
  const connected = g?.connected ?? true;
  return {
    check,
    built: new Set(build?.plan.have.map((h) => `build:${h.id}`)),
    answers: {
      google: googleLook({ connected, why: g?.why ?? null, days: g?.days ?? [], updates, google }),
      place: placeLook({ connected, climb: place?.climb, wins: place?.wins ?? new Map(), google }),
      named: namedLook({
        asks: named?.asks ?? true,
        answers: named?.answers,
        brand: named?.brand ?? '',
        places: named?.places ?? [],
        people: after?.people ?? null,
        shut: named?.shut ?? [],
      }),
      links: linksLook({ links, now }),
      old: oldLook({ unread: !checked, aged: check?.aged ?? null, clicks: pages.clicks, visits: pages.visits, pathOf }),
      made: madeLook({ unread: !checked, made: check?.made ?? null, visits: pages.visits, pathOf }),
      after: afterLook({ facts: after?.facts, anyVisits: after?.anyVisits ?? true }),
      build: buildLook({ connected, facts: build }),
    },
  };
}

// after a job was done

/** The local midnight a day starts at, for reading the visits after a job was done. */
const startOf = (site: Pick<Site, 'timezone'>, day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return localMidnight(y, m, d, site.timezone || 'UTC');
};

async function lastFinalDay(site: Site): Promise<string | null> {
  const [last] = await query<{ d: string }>(
    `SELECT toString(max(date)) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  return last?.d && last.d !== '1970-01-01' ? last.d : null;
}

/**
 * The number a job is judged by, over the days after it was done (`done`, YYYY-MM-DD in the site's own time
 * zone). null: there is nothing to read yet. It throws when it couldn't be read.
 */
export async function readSince(
  site: Site,
  job: Pick<WeekJob, 'measure'>,
  done: string,
  now: number,
  check: Check | null,
): Promise<Reading | null> {
  const { what, of } = job.measure;
  const after = addDays(done, 1);
  if (what === 'place' || what === 'clicks') {
    const last = await lastFinalDay(site);
    if (!last || last < after) return null;
    const days = daysFrom(after, last) + 1;
    if (what === 'place') {
      const [r] = await query<{ imp: number; pos: number }>(
        `SELECT sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos FROM ${GSC} FINAL
         WHERE site_id = {site:String} AND query = {q:String} AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}`,
        { site: site.id, q: of, from: days > DAYS ? addDays(last, 1 - DAYS) : after, to: last },
      );
      return { days, now: Math.round(Number(r?.pos ?? 0) * 10) / 10, of: Number(r?.imp ?? 0) };
    }
    const [r] = await query<{ n: number }>(
      `SELECT sum(clicks) AS n FROM ${GSC} FINAL WHERE site_id = {site:String} AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}
         AND if({page:String} = '', query = '' AND page = '', query != '' AND page = {page:String})`,
      {
        site: site.id,
        page: of ? normalizePage(`https://${site.domain}${of}`) : '',
        from: addDays(last, 1 - DAYS),
        to: last,
      },
    );
    return { days, now: Number(r?.n ?? 0), of: Number(r?.n ?? 0) };
  }
  if (what === 'links') {
    const l = await linkFrom(site, of);
    return {
      days: daysFrom(done, localDateKey(new Date(now), site.timezone || 'UTC')),
      now: l.there ? 1 : 0,
      of: 1,
      ...(l.from && l.to ? { moved: { from: l.from, to: l.to } } : {}),
    };
  }
  if (what === 'shut') {
    const doors = await shutOut(site);
    if (!doors || doors.at <= Date.parse(`${done}T23:59:59Z`)) return null;
    const asked = of.split(', ');
    return {
      days: Math.max(1, daysFrom(done, new Date(doors.at).toISOString().slice(0, 10))),
      now: doors.shut.filter((s) => asked.includes(s.token)).length,
      of: asked.length,
    };
  }
  if (what === 'copies') {
    if (!check?.made || check.at <= Date.parse(`${done}T23:59:59Z`)) return null;
    const left = check.made.groups.find((g) => g.shared === of)?.pages.length ?? 0;
    return {
      days: Math.max(1, daysFrom(done, new Date(check.at).toISOString().slice(0, 10))),
      now: left,
      of: check.made.read,
    };
  }
  const yesterday = dayAgo(site, now);
  if (yesterday < after) return null;
  const days = daysFrom(after, yesterday) + 1;
  const from = startOf(site, after);
  const to = startOf(site, addDays(yesterday, 1));
  if (what === 'named') {
    const answers = await answersSince(site, from.getTime(), now);
    const named = answers.filter((a) => a.named).length;
    return { days, now: answers.length ? Math.round((named / answers.length) * 100) : 0, of: answers.length };
  }
  const params = { site: site.id, from: chTime(from), to: chTime(to), keyRe: keyPageRe(site) };
  if (what === 'presses') {
    const selector = of.slice(of.indexOf(' ') + 1);
    const [r] = await query<{ n: number }>(
      `SELECT uniqExact(session_id) AS n FROM ${SIGNALS} WHERE ${IN_DATES} AND kind = 'dead' AND selector = {sel:String}
         AND session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${IN_DATES} AND ${FOUND} AND ${OPENED_PAGE})`,
      { ...params, sel: selector },
    );
    return { days, now: Number(r?.n ?? 0), of: Number(r?.n ?? 0) };
  }
  const count = async (a: Date, b: Date) => {
    const [r] = await query<{ came: number; gone: number }>(
      `SELECT count() AS came, countIf(${LEFT}) AS gone FROM (${VISITS_SQL}) WHERE w_entry = {entry:String}`,
      { ...params, from: chTime(a), to: chTime(b), entry: of },
    );
    return { left: Number(r?.gone ?? 0), of: Number(r?.came ?? 0) };
  };
  const doneAt = startOf(site, done);
  const [since, before] = await Promise.all([count(from, to), count(new Date(doneAt.getTime() - DAYS * DAY), doneAt)]);
  return { days, now: since.of ? Math.round((since.left / since.of) * 100) : 0, of: since.of, before };
}

/**
 * Google's own update that ran between two days: said beside a place or clicks that moved. A core one before
 * a spam one, it moves more; then the newest.
 */
export async function updateBetween(from: string, to: string): Promise<string | null> {
  const ran = updatesBetween(await googleUpdates(), from, to);
  return (ran.find((u) => /\bcore\b/i.test(u.name)) ?? ran[0])?.name ?? null;
}
