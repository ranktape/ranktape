import { config } from '../config';
import type { Site } from '../db/app';
import { CLICKS, EVENTS, SIGNALS, chTime, query } from '../db/clickhouse';
import { hmac, safeEqual } from '../lib/crypto';
import { onlineOnPath } from '../live/live';
import type { Period } from '../api/period';
import { confidenceOf, pDiff } from '../api/insights';

/**
 * The live page view: the customer's real page with their visitors' clicks on it, and why people leave it. No
 * recordings, no mouse trails, no typed text. Only which element got clicked, how far people scrolled, and
 * whether the page was the last one they saw.
 *
 * "Why people leave" compares people who hit something with people who did not, on the same page. A reason
 * only shows when those who hit it really left more often.
 */

export interface PageFilters {
  device?: string;
  country?: string;
}

const clean = (v: string | undefined, max: number) => (v && v.length <= max ? v : undefined);

/** One page of the site, the way every Watch reader names it: starts with one slash, no slash at the end. */
export function cleanPath(p: string | undefined): string {
  if (!p || !p.startsWith('/') || p.startsWith('//') || p.length > 500) return '/';
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

export function readPageFilters(q: Record<string, string | undefined>): PageFilters {
  return { device: clean(q.device, 10), country: clean(q.country, 3)?.toUpperCase() };
}

function where(site: Site, p: Period, path: string | null, f: PageFilters) {
  const params: Record<string, unknown> = { site: site.id, from: chTime(p.from), to: chTime(p.to) };
  let w = "site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}";
  if (path) {
    w += ' AND path = {path:String}';
    params.path = path;
  }
  if (f.device) {
    w += ' AND device = {device:String}';
    params.device = f.device;
  }
  if (f.country) {
    w += ' AND country = {country:String}';
    params.country = f.country;
  }
  return { where: w, params };
}

// pages

interface WatchPage {
  path: string;
  views: number;
  visitors: number;
  /** people who ended their visit on this page */
  exits: number;
  exitRate: number;
  clicks: number;
  rage: number;
  dead: number;
  /** on it right now */
  online: number;
}

export async function watchPages(site: Site, p: Period, limit = 30): Promise<WatchPage[]> {
  const { where: w, params } = where(site, p, null, {});
  const [rows, clicks] = await Promise.all([
    query<{ path: string; views: number; visitors: number; exits: number }>(
      `SELECT path, count() AS views, uniq(visitor_id) AS visitors,
              countIf(pageview_id IN (${exitsOf(w)})) AS exits
       FROM ${EVENTS} WHERE ${w} AND type = 'pageview'
       GROUP BY path ORDER BY views DESC, path LIMIT {limit:UInt32}`,
      { ...params, limit },
    ),
    query<{ path: string; clicks: number; rage: number; dead: number }>(
      `SELECT path, countIf(kind = 'c') AS clicks, countIf(kind = 'r') AS rage, countIf(kind = 'd') AS dead FROM ${CLICKS} WHERE ${w} GROUP BY path`,
      params,
    ),
  ]);
  const byPath = new Map(clicks.map((c) => [c.path, c]));
  return rows.map((r) => {
    const c = byPath.get(r.path);
    return {
      ...r,
      exitRate: r.views ? Math.round((r.exits / r.views) * 1000) / 10 : 0,
      clicks: c?.clicks ?? 0,
      rage: c?.rage ?? 0,
      dead: c?.dead ?? 0,
      online: onlineOnPath(site.id, r.path),
    };
  });
}

// clicks on one page

interface ClickedElement {
  s: string;
  l: string;
  i: number;
  clicks: number;
  people: number;
  rage: number;
  dead: number;
  /** average position on the element and on the page, 0-1000 */
  ex: number;
  ey: number;
  px: number;
  py: number;
}
interface ClickPoint {
  s: string;
  ex: number;
  ey: number;
  px: number;
  py: number;
  k: string;
}

export async function pageClicks(site: Site, p: Period, path: string, f: PageFilters, opts: { points?: number } = {}) {
  const { where: w, params } = where(site, p, path, f);
  const [elements, points] = await Promise.all([
    query<ClickedElement>(
      `SELECT selector AS s, anyLast(label) AS l, max(interactive) AS i, countIf(kind = 'c') AS clicks, uniq(visitor_id) AS people,
              countIf(kind = 'r') AS rage, countIf(kind = 'd') AS dead,
              round(avg(ex)) AS ex, round(avg(ey)) AS ey, round(avg(px)) AS px, round(avg(py)) AS py
       FROM ${CLICKS} WHERE ${w} GROUP BY s ORDER BY if(clicks > 0, clicks, rage + dead) DESC, s LIMIT 60`,
      params,
    ),
    // No points asked for (the AI tool, the lens): no second trip to the database.
    opts.points === 0
      ? Promise.resolve([])
      : query<ClickPoint>(
          `SELECT selector AS s, ex, ey, px, py, kind AS k FROM ${CLICKS} WHERE ${w} ORDER BY rand() LIMIT {n:UInt32}`,
          { ...params, n: opts.points ?? 800 },
        ),
  ]);
  return { elements, points };
}

/**
 * % of page views that reached each tenth of the page: reached[0] = the top (100), reached[10] = the very
 * bottom.
 */
export async function scrollReach(site: Site, p: Period, path: string, f: PageFilters): Promise<number[]> {
  const { where: w, params } = where(site, p, path, f);
  const rows = await query<{ t: number; n: number }>(
    `SELECT intDiv(depth, 10) AS t, count() AS n FROM (
       SELECT pageview_id, max(scroll_pct) AS depth FROM ${EVENTS} WHERE ${w} AND type = 'engagement' GROUP BY pageview_id
     ) GROUP BY t ORDER BY t`,
    params,
  );
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (!total) return [];
  const out: number[] = [];
  for (let i = 0; i <= 10; i++)
    out.push(Math.round((rows.filter((r) => r.t >= i).reduce((a, r) => a + r.n, 0) / total) * 100));
  out[0] = 100;
  return out;
}

/**
 * Where the people who left the site from this page stopped: of the views that were the last page of a visit
 * that didn't buy (exitsOf), how many got no further down than each tenth of the page (left[0] = the top
 * tenth, left[10] = the very bottom). views and exits count the same views as whyLeave, so the lens on the
 * real page and the Watch screen say the same "left from here".
 */
export async function whereTheyLeave(
  site: Site,
  p: Period,
  path: string,
  f: PageFilters,
): Promise<{ views: number; exits: number; left: number[] }> {
  const { where: w, params } = where(site, p, path, f);
  const all = where(site, p, null, f);
  const rows = await query<{ t: number; n: number; x: number }>(
    `SELECT intDiv(least(depth, 100), 10) AS t, count() AS n, countIf(is_exit) AS x FROM (
       SELECT pageview_id, max(scroll_pct) AS depth, pageview_id IN (${exitsOf(all.where)}) AS is_exit, countIf(type = 'pageview') AS is_view
       FROM ${EVENTS} WHERE ${w} GROUP BY pageview_id HAVING is_view > 0
     ) GROUP BY t ORDER BY t`,
    params,
  );
  const left = Array.from({ length: 11 }, () => 0);
  let views = 0;
  let exits = 0;
  for (const r of rows) {
    views += Number(r.n);
    exits += Number(r.x);
    const t = Math.min(10, Math.max(0, Number(r.t)));
    left[t] = (left[t] ?? 0) + Number(r.x);
  }
  return { views, exits, left };
}

// why people leave

interface LeaveReason {
  id: string;
  /** which picture to show */
  kind:
    | 'slow'
    | 'angry'
    | 'dead'
    | 'error'
    | 'doubt'
    | 'compare'
    | 'unseen'
    | 'instant'
    | 'phone'
    | 'place'
    | 'source'
    | 'language'
    | 'away';
  /** three or four plain words */
  title: string;
  /** the number that tells the story, like 2.3× */
  stat: string;
  statLabel: string;
  /** one sentence: what is probably going on in their head */
  mind: string;
  /** one sentence: what to do */
  fix: string;
  /** people it touched */
  people: number;
  /** people who probably would have stayed. */
  lost: number;
  /** how it ranks against the others */
  weight: number;
  confidence: 'high' | 'medium' | 'low';
  /** where it happens on the page */
  element?: { s: string; l: string };
  /** who it is about */
  segment?: { dim: 'country' | 'device' | 'source' | 'lang'; value: string };
  /** rough money at stake per month */
  money?: number;
}

interface FlagRow {
  views: number;
  exits: number;
  [k: string]: number;
}

const FLAGS = {
  slow: 'lcp > 2500',
  fast: 'lcp > 0 AND lcp <= 2500',
  rage: 'rc > 0',
  dead: 'dc > 0',
  err: 'er > 0',
  doubt: 'hz > 0',
  away: 'ta > 0',
  price: 'pc > 0',
};

/** The last page of each visit that did not buy. Someone who paid and closed the tab did not leave on us. */
function exitsOf(wAll: string): string {
  return `SELECT argMax(pageview_id, ts) FROM ${EVENTS} WHERE ${wAll} AND type = 'pageview' AND session_id NOT IN (SELECT session_id FROM ${EVENTS} WHERE ${wAll} AND type = 'revenue') GROUP BY session_id`;
}

function flagColumns(): string {
  return Object.entries(FLAGS)
    .map(([k, cond]) => `countIf(${cond}) AS ${k}_n, countIf(${cond} AND is_exit) AS ${k}_x`)
    .join(', ');
}

/** One row per page view of this page, with what happened during it. */
function viewsQuery(w: string, wAll: string, wSignals: string): string {
  return `SELECT pageview_id, sum(rage_clicks) AS rc, sum(dead_clicks) AS dc, sum(errors) AS er, sum(hesitations) AS hz, sum(tab_aways) AS ta,
            max(lcp_ms) AS lcp, max(scroll_pct) AS depth, sum(engaged_ms) AS active_ms,
            pageview_id IN (SELECT pageview_id FROM ${SIGNALS} WHERE ${wSignals} AND kind = 'copy' AND label = 'price') AS pc,
            pageview_id IN (${exitsOf(wAll)}) AS is_exit,
            anyIf(session_id, type = 'pageview') AS sid,
            countIf(type = 'pageview') AS is_view
     FROM ${EVENTS} WHERE ${w} GROUP BY pageview_id HAVING is_view > 0`;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (a: number, b: number) => (b > 0 ? round1((a / b) * 100) : 0);

const WORDS = {
  slow: {
    title: 'The page felt slow',
    mind: 'Waiting feels like something is broken. People stop trusting a page that keeps them waiting.',
    fix: 'Make the main image or heading appear in under 2.5 seconds, starting with a smaller hero image.',
  },
  rage: {
    title: 'Angry repeat clicks',
    mind: 'They wanted to do something and it did not respond. Annoyance becomes doubt about the whole product.',
    fix: 'Open this page, click this element and make it respond within a moment.',
  },
  dead: {
    title: 'Clicks that do nothing',
    mind: 'It looks like a button, so they expected something to happen. They wanted more and got nothing.',
    fix: 'Make it do what it looks like it does, or stop making it look clickable.',
  },
  err: {
    title: 'The page broke for them',
    mind: 'A part of the page failed for them. Even when they cannot see why, the next step stops working.',
    fix: "Fix the error shown here. It happens in real visitors' browsers.",
  },
  doubt: {
    title: 'Almost clicked, then left',
    mind: 'They wanted it but were not sure. Usually the doubt is about price, effort or what happens after the click.',
    fix: 'Answer the doubt right beside the button: what it costs, what happens next, and that they can cancel.',
  },
  price: {
    title: 'Copied the price, then left',
    mind: 'They are comparing you with something else, and will decide somewhere you can no longer talk to them.',
    fix: 'Show the comparison yourself: why you, against what, for how much.',
  },
  away: {
    title: 'Went to look elsewhere',
    mind: 'They left the tab to check something: a rival, a review, the price. Many never come back.',
    fix: 'Put what they went looking for on this page: proof, comparison, reviews.',
  },
  unseen: {
    title: 'They never saw your button',
    mind: 'People decide from what they can see. A button below where they stop does not exist for them.',
    fix: 'Move the main button higher, or repeat it where people still are.',
  },
  instant: {
    title: 'Gone in 5 seconds',
    mind: 'A first impression takes seconds. They did not see what they came for, so the page failed its first job.',
    fix: 'Say what this is, who it is for and why it matters in the first line. Match what the link they clicked promised.',
  },
  phone: {
    title: 'Phones leave more',
    mind: 'What works with a mouse is often hard with a thumb: small buttons, long forms, slow loading.',
    fix: 'Try this page on a real phone with one thumb, and fix what makes you slow down.',
  },
  place: {
    title: 'Leave more from here',
    mind: 'Different places mean different languages, prices, habits and slower internet.',
    fix: 'Check this page from there: speed, language, currency and what proof means to them.',
  },
  source: {
    title: 'Expected something else',
    mind: 'The place that sent them promised something this page does not say. They feel misled and go back.',
    fix: 'Make the first line of this page match what that place promised, or send them to a better page.',
  },
  language: {
    title: 'Not their language',
    mind: 'Reading in a second language takes effort, and effort loses people.',
    fix: 'Translate the page, or at least the first screen and the pricing, for these visitors.',
  },
} as const;

interface WhyLeave {
  views: number;
  people: number;
  exits: number;
  exitRate: number;
  /** half of people left within this time */
  medianMs: number;
  /** of those who left, how many within 5 seconds */
  instantShare: number;
  bought: number;
  buyRate: number;
  lcpP75: number;
  reasons: LeaveReason[];
  countries: CountryRow[];
  devices: SegmentRow[];
  sources: SegmentRow[];
}

interface SegmentRow {
  name: string;
  views: number;
  exitRate: number;
}

export interface CountryRow extends SegmentRow {
  code: string;
  lcp: number;
  medianMs: number;
  buyRate: number;
  /** what stands out about this country, when something does */
  note: '' | 'slow' | 'leaves' | 'buys';
}

export async function whyLeave(site: Site, p: Period, path: string, f: PageFilters): Promise<WhyLeave> {
  const { where: w, params } = where(site, p, path, f);
  const all = where(site, p, null, f);
  // The signals table has no country or screen, so it is read by page and time only.
  const sig = where(site, p, path, {});
  const views = viewsQuery(w, all.where, sig.where);
  const moneyWhere = all.where;

  // Each read below works out the last page of every visit on the site again (exitsOf), the costly part on a
  // big site, so reads over the same rows are asked together: the page's totals with its flags, and the three
  // splits at once.
  const [[totals], elements, signals, errors, splits, countries, siteLang] = await Promise.all([
    query<
      {
        views: number;
        exits: number;
        people: number;
        median_ms: number;
        instant: number;
        lcp75: number;
        bought: number;
        revenue: number;
      } & FlagRow
    >(
      `SELECT count() AS views, countIf(is_exit) AS exits, uniqExact(sid) AS people,
              round(medianIf(active_ms, active_ms > 0)) AS median_ms,
              countIf(is_exit AND active_ms < 5000) AS instant,
              round(quantileIf(0.75)(lcp, lcp > 0)) AS lcp75,
              uniqExactIf(sid, sid IN (SELECT session_id FROM ${EVENTS} WHERE ${moneyWhere} AND type = 'revenue')) AS bought,
              (SELECT round(sum(revenue), 2) FROM ${EVENTS} WHERE ${moneyWhere} AND type = 'revenue' AND session_id IN (SELECT session_id FROM ${EVENTS} WHERE ${w} AND type = 'pageview')) AS revenue,
              ${flagColumns()}
       FROM (${views})`,
      params,
    ),
    query<{ s: string; l: string; rage: number; dead: number; py: number; clicks: number; i: number }>(
      `SELECT selector AS s, anyLast(label) AS l, countIf(kind = 'r') AS rage, countIf(kind = 'd') AS dead, countIf(kind = 'c') AS clicks, round(avg(py)) AS py, max(interactive) AS i
       FROM ${CLICKS} WHERE ${w} GROUP BY s ORDER BY clicks DESC, s LIMIT 60`,
      params,
    ),
    query<{ kind: string; s: string; l: string; n: number }>(
      `SELECT kind, selector AS s, anyLast(label) AS l, count() AS n FROM ${SIGNALS} WHERE ${sig.where} AND kind IN ('hesitate', 'rage', 'dead') GROUP BY kind, s ORDER BY n DESC LIMIT 12`,
      sig.params,
    ),
    query<{ s: string; n: number }>(
      `SELECT selector AS s, count() AS n FROM ${SIGNALS} WHERE ${sig.where} AND kind = 'error' GROUP BY s ORDER BY n DESC LIMIT 1`,
      sig.params,
    ),
    // Segments use the whole visit's attributes, stored on the page view row.
    query<SplitRow>(splitsSql(w, all.where), params),
    query<{ code: string; views: number; exits: number; lcp: number; median_ms: number; bought: number }>(
      `SELECT c AS code, count() AS views, countIf(is_exit) AS exits, round(quantileIf(0.75)(lcp, lcp > 0)) AS lcp, round(medianIf(active_ms, active_ms > 0)) AS median_ms, uniqExactIf(sid, bought_it) AS bought
       FROM (
         SELECT pageview_id, anyIf(country, type = 'pageview') AS c, max(lcp_ms) AS lcp, sum(engaged_ms) AS active_ms, anyIf(session_id, type = 'pageview') AS sid,
                pageview_id IN (${exitsOf(all.where)}) AS is_exit,
                anyIf(session_id, type = 'pageview') IN (SELECT session_id FROM ${EVENTS} WHERE ${all.where} AND type = 'revenue') AS bought_it,
                countIf(type = 'pageview') AS is_view
         FROM ${EVENTS} WHERE ${w} GROUP BY pageview_id HAVING is_view > 0
       ) WHERE c != '' GROUP BY code ORDER BY views DESC LIMIT 25`,
      params,
    ),
    query<{ lang: string }>(
      `SELECT lang_top AS lang FROM (SELECT lang AS lang_top, count() AS n FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' AND lang != '' AND ts > now() - INTERVAL 90 DAY GROUP BY lang_top ORDER BY n DESC LIMIT 1)`,
      { site: site.id },
    ),
  ]);

  const t = totals!;
  const fl: FlagRow = totals!;
  const devices = splitOf(splits, 'device', 5);
  const sources = splitOf(splits, 'source', 12);
  const langs = splitOf(splits, 'lang', 12);
  const days = Math.max(1, (p.to.getTime() - p.from.getTime()) / 86_400_000);
  // What one person who stays is worth on this page. Conservative: we expect to win back half.
  const stayed = Math.max(1, t.views - t.exits);
  const valuePerStay = t.revenue > 0 ? t.revenue / stayed : 0;
  const monthlyRevenue = (t.revenue / days) * 30;
  const moneyOf = (lost: number) =>
    valuePerStay ? Math.round(Math.min(((lost * valuePerStay * 0.5) / days) * 30, monthlyRevenue)) : undefined;

  const reasons: LeaveReason[] = [];

  /** A reason counts only when people who hit it clearly left more than people on this page who did not. */
  const compare = (nWith: number, xWith: number, nWithout: number, xWithout: number) => {
    if (nWith < 8 || nWithout < 8) return null;
    const a = xWith / nWith;
    const b = xWithout / nWithout;
    if (b <= 0 || a < b * 1.12) return null;
    const conf = confidenceOf(pDiff(xWith, nWith, xWithout, nWithout));
    if (!conf) return null;
    return { times: round1(a / b), lost: Math.max(1, Math.round(nWith * (a - b))), conf };
  };
  const withFlag = (
    id: keyof typeof WORDS,
    key: string,
    kind: LeaveReason['kind'],
    element?: { s: string; l: string },
  ) => {
    const n = fl[`${key}_n`] ?? 0;
    const x = fl[`${key}_x`] ?? 0;
    const c = compare(n, x, t.views - n, t.exits - x);
    if (!c) return;
    const words = WORDS[id];
    reasons.push({
      id,
      kind,
      title: words.title,
      stat: `${c.times}×`,
      statLabel: 'more likely to leave',
      mind: words.mind,
      fix: words.fix,
      people: n,
      lost: c.lost,
      weight: c.lost,
      confidence: c.conf,
      element,
      money: moneyOf(c.lost),
    });
  };

  const topElement = (k: 'rage' | 'dead') => {
    const e = [...elements].sort((a, b) => b[k] - a[k])[0];
    return e && e[k] > 0 ? { s: e.s, l: e.l } : undefined;
  };
  const topSignal = (k: string) => {
    const e = signals.find((x) => x.kind === k);
    return e ? { s: e.s, l: e.l } : undefined;
  };
  withFlag('rage', 'rage', 'angry', topElement('rage') ?? topSignal('rage'));
  withFlag('dead', 'dead', 'dead', topElement('dead') ?? topSignal('dead'));
  withFlag('err', 'err', 'error', errors[0] ? { s: '', l: errors[0].s } : undefined);
  withFlag('doubt', 'doubt', 'doubt', topSignal('hesitate'));
  withFlag('price', 'price', 'compare');
  withFlag('away', 'away', 'away');
  // Speed compares slow views with fast views (views with no speed reading are left out).
  {
    const c = compare(fl.slow_n ?? 0, fl.slow_x ?? 0, fl.fast_n ?? 0, fl.fast_x ?? 0);
    if (c)
      reasons.push({
        id: 'slow',
        kind: 'slow',
        title: WORDS.slow.title,
        stat: `${c.times}×`,
        statLabel: 'more likely to leave',
        mind: WORDS.slow.mind,
        fix: WORDS.slow.fix,
        people: fl.slow_n ?? 0,
        lost: c.lost,
        weight: c.lost,
        confidence: c.conf,
        money: moneyOf(c.lost),
      });
  }

  // The main button sits below where most people stop.
  const reach = await scrollReach(site, p, path, f);
  const mainButton = elements.filter((e) => e.i && e.clicks > 0 && e.py > 150).sort((a, b) => b.clicks - a.clicks)[0];
  if (mainButton && reach.length) {
    const seen = reach[Math.min(10, Math.round(mainButton.py / 100))] ?? 100;
    if (seen < 60 && t.views >= 30) {
      const missed = Math.round((t.views * (100 - seen)) / 100);
      reasons.push({
        id: 'unseen',
        kind: 'unseen',
        title: WORDS.unseen.title,
        stat: `${100 - seen}%`,
        statLabel: 'stop before it',
        mind: WORDS.unseen.mind,
        fix: WORDS.unseen.fix,
        people: missed,
        lost: 0,
        weight: Math.round(missed * 0.1),
        confidence: t.views >= 100 ? 'high' : 'medium',
        element: { s: mainButton.s, l: mainButton.l },
      });
    }
  }

  // Leaving within seconds is a fact, not a comparison: show it when it is a big part of everyone leaving.
  const instantShare = t.exits ? Math.round((t.instant / t.exits) * 100) : 0;
  if (t.exits >= 20 && instantShare >= 30) {
    reasons.push({
      id: 'instant',
      kind: 'instant',
      title: WORDS.instant.title,
      stat: `${instantShare}%`,
      statLabel: 'of people who left',
      mind: WORDS.instant.mind,
      fix: WORDS.instant.fix,
      people: t.instant,
      lost: 0,
      weight: Math.round(t.instant * 0.1),
      confidence: t.exits >= 100 ? 'high' : 'medium',
    });
  }

  // Groups of people who leave more than everyone else on this page.
  const segment = (
    id: 'phone' | 'place' | 'source' | 'language',
    kind: LeaveReason['kind'],
    dim: NonNullable<LeaveReason['segment']>['dim'],
    value: string,
    n: number,
    x: number,
    title: string,
  ) => {
    const c = compare(n, x, t.views - n, t.exits - x);
    if (!c || n < 20) return;
    const words = WORDS[id];
    reasons.push({
      id: `${id}:${value}`,
      kind,
      title,
      stat: `${c.times}×`,
      statLabel: 'more likely to leave',
      mind: words.mind,
      fix: words.fix,
      people: n,
      lost: c.lost,
      weight: c.lost,
      confidence: c.conf,
      segment: { dim, value },
      money: moneyOf(c.lost),
    });
  };
  if (!f.device) {
    const phone = devices.find((d) => d.name === 'mobile');
    if (phone) segment('phone', 'phone', 'device', 'mobile', phone.views, phone.exits, WORDS.phone.title);
  }
  if (!f.country) {
    for (const c of countries.slice(0, 8))
      segment('place', 'place', 'country', c.code, c.views, c.exits, WORDS.place.title);
  }
  for (const s of sources.slice(0, 6)) {
    if (s.name && s.name !== 'Direct')
      segment('source', 'source', 'source', s.name, s.views, s.exits, WORDS.source.title);
  }
  const home = siteLang[0]?.lang;
  if (home)
    for (const l of langs)
      if (l.name && l.name !== home)
        segment('language', 'language', 'lang', l.name, l.views, l.exits, WORDS.language.title);

  reasons.sort((a, b) => b.weight - a.weight);
  // Don't let one kind of reason fill the list: at most two sources and two countries.
  const seen: Record<string, number> = {};
  const varied = reasons.filter((r) => {
    if (r.kind !== 'source' && r.kind !== 'place') return true;
    seen[r.kind] = (seen[r.kind] ?? 0) + 1;
    return seen[r.kind]! <= 2;
  });

  // Countries: what stands out compared with everyone else on this page. Only real differences get a note.
  const countryRows: CountryRow[] = countries.map((c) => {
    let note: CountryRow['note'] = '';
    if (c.views >= 15) {
      const leavesMore =
        c.exits / c.views > ((t.exits - c.exits) / Math.max(1, t.views - c.views)) * 1.08 &&
        confidenceOf(pDiff(c.exits, c.views, t.exits - c.exits, t.views - c.views));
      const buysMore =
        c.bought >= 3 &&
        c.bought / c.views > ((t.bought - c.bought) / Math.max(1, t.views - c.views)) * 1.25 &&
        confidenceOf(pDiff(c.bought, c.views, t.bought - c.bought, t.views - c.views));
      if (t.lcp75 && c.lcp > 2500 && c.lcp > t.lcp75 * 1.1) note = 'slow';
      else if (leavesMore) note = 'leaves';
      else if (buysMore) note = 'buys';
    }
    return {
      code: c.code,
      name: c.code,
      views: c.views,
      exitRate: pct(c.exits, c.views),
      lcp: c.lcp,
      medianMs: c.median_ms,
      buyRate: pct(c.bought, c.views),
      note,
    };
  });

  return {
    views: t.views,
    people: t.people,
    exits: t.exits,
    exitRate: pct(t.exits, t.views),
    medianMs: t.median_ms,
    instantShare,
    bought: t.bought,
    buyRate: pct(t.bought, t.people),
    lcpP75: t.lcp75,
    reasons: varied.slice(0, 8),
    countries: countryRows,
    devices: devices.map((d) => ({ name: d.name, views: d.views, exitRate: pct(d.exits, d.views) })),
    sources: sources.map((s) => ({ name: s.name, views: s.views, exitRate: pct(s.exits, s.views) })),
  };
}

type SplitDim = 'device' | 'source' | 'lang';
interface SplitRow {
  /** which split the row belongs to: grouping(device, source, lang) is 3 for device, 5 for source, 6 for lang */
  g: number;
  device: string;
  source: string;
  lang: string;
  views: number;
  exits: number;
}
const SPLIT_OF: Record<SplitDim, number> = { device: 3, source: 5, lang: 6 };

/**
 * This page's views and exits by device, by source and by language, in one read (one exitsOf instead of
 * three).
 */
function splitsSql(w: string, wAll: string): string {
  return `SELECT grouping(device, source, lang) AS g, device, source, lang, count() AS views, countIf(pageview_id IN (${exitsOf(wAll)})) AS exits
          FROM ${EVENTS} WHERE ${w} AND type = 'pageview' GROUP BY GROUPING SETS ((device), (source), (lang))`;
}

/** One split's rows, the most viewed first, as many as were asked for. */
export function splitOf(
  rows: SplitRow[],
  dim: SplitDim,
  limit: number,
): Array<{ name: string; views: number; exits: number }> {
  return rows
    .filter((r) => Number(r.g) === SPLIT_OF[dim])
    .map((r) => ({ name: r[dim], views: Number(r.views), exits: Number(r.exits) }))
    .sort((a, b) => b.views - a.views)
    .slice(0, limit);
}

// raw data for the customer's own AI

export const RAW_KINDS = ['clicks', 'pageviews'] as const;
export type RawKind = (typeof RAW_KINDS)[number];

/** Raw rows, for the customer's own AI. Visitors stay anonymous: a visit id, never a person. */
export async function rawRows(
  site: Site,
  p: Period,
  kind: RawKind,
  opts: { path?: string; limit?: number } & PageFilters,
): Promise<unknown[]> {
  const { where: w, params } = where(site, p, opts.path ?? null, opts);
  const limit = Math.min(Math.max(opts.limit ?? 500, 1), 5000);
  if (kind === 'clicks') {
    return query(
      `SELECT ts, session_id AS visit, path, kind, selector, label, interactive, ex, ey, px, py, device, country, source, channel FROM ${CLICKS} WHERE ${w} ORDER BY ts DESC LIMIT {limit:UInt32}`,
      { ...params, limit },
    );
  }
  return query(
    `SELECT min(ts) AS started, anyIf(session_id, type = 'pageview') AS visit, anyIf(path, type = 'pageview') AS page, anyIf(country, type = 'pageview') AS place,
            anyIf(device, type = 'pageview') AS screen, anyIf(source, type = 'pageview') AS came_from, anyIf(lang, type = 'pageview') AS language,
            sum(engaged_ms) AS active_ms, max(scroll_pct) AS scrolled_pct, sum(rage_clicks) AS angry_clicks, sum(dead_clicks) AS dead_clicks, sum(hesitations) AS hesitated,
            sum(tab_aways) AS tab_aways, sum(copies) AS copies, sum(errors) AS script_errors, max(lcp_ms) AS load_ms, max(inp_ms) AS response_ms,
            pageview_id IN (SELECT argMax(pageview_id, ts) FROM ${EVENTS} WHERE ${where(site, p, null, opts).where} AND type = 'pageview' GROUP BY session_id) AS last_page_of_visit,
            anyIf(session_id, type = 'pageview') IN (SELECT session_id FROM ${EVENTS} WHERE ${where(site, p, null, opts).where} AND type = 'revenue') AS visit_bought,
            countIf(type = 'pageview') AS is_view
     FROM ${EVENTS} WHERE ${w} GROUP BY pageview_id HAVING is_view > 0 ORDER BY started DESC LIMIT {limit:UInt32}`,
    { ...params, limit },
  );
}

// signed links

const sign = (kind: string, body: string) => hmac(config.appSecret, `${kind}|${body}`, 'hex').slice(0, 24);

/** Lets our script on the customer's real page read that site's click map for a short while. Nothing else. */
export function viewToken(site: Site, now = Date.now(), ttlMs = 2 * 3_600_000): string {
  const body = `${site.id}.${Math.floor((now + ttlMs) / 1000).toString(36)}`;
  return `${body}.${sign('view', body)}`;
}

export function readViewToken(token: string, now = Date.now()): string | null {
  const [id, exp, sig] = token.split('.');
  if (!id || !exp || !sig) return null;
  if (!safeEqual(sig, sign('view', `${id}.${exp}`))) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  return id;
}
