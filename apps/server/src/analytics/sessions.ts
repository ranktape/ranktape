import type { Site } from '../db/app';
import { OPENED_PAGE } from './counted';
import { EVENTS, SIGNALS, chTime, query } from '../db/clickhouse';
import { anonName } from '../lib/names';
import type { Period } from '../api/period';
import { HESITATION_SQL, keyPageRe, scope, type Filters } from '../api/stats';
import { getProfile, visitorsForUser } from '../ingest/identity';
import { STUCK_SQL, UNSURE_SQL, VERDICT_SQL, VERDICTS, RULES, type Verdict } from './verdict';
import { msOf, withEarlier, type Earlier } from './earlier';
import { NET_REVENUE, SALE } from './money';

/**
 * Every number in the dashboard can be opened to show the actual visits behind it. A visit's timeline reads
 * like a story: arrived from Reddit → read the blog for 3 min → hesitated on "Start Pro" → copied the price →
 * bought.
 */
export type SessionSort = 'recent' | 'value' | 'intent' | 'frustration' | 'duration' | 'pages';
export type SessionHas = 'revenue' | 'frustration' | 'hesitation' | 'conversion' | 'identified' | 'ready' | 'bounced';

export interface SessionRow {
  session_id: string;
  visitor_id: string;
  name: string;
  /** the animal in the name, so the screen can show its picture */
  animal?: string;
  hue: number;
  started: string;
  ended: string;
  duration_s: number;
  pages: number;
  events: number;
  revenue: number;
  channel: string;
  source: string;
  entry_path: string;
  exit_path: string;
  country: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  link_id: string;
  user_id: string;
  /** how they found the site, as told by the browser: the site and page that sent them, the campaign, the AI */
  referrer_host: string;
  referrer_path: string;
  utm_campaign: string;
  utm_term: string;
  ai_engine: string;
  region: string;
  /**
   * how the source is known: "link" for the owner's own tracked links, "in_app" for an app's own browser,
   * "tag", "referrer", "click_id"... On a visit with no trail, "reopen": a tab that was already open, picked
   * up again.
   */
  via: string;
  /**
   * Only on a visit that arrived with no trail (channel "direct"). An object: the person had been here
   * before, and this is what first brought them. null: this was their first visit. Left out: we can't tell
   * (see earlier.ts).
   */
  earlier?: Earlier | null;
  intent: number;
  frustration: number;
  hesitation: number;
  /** what the visit was, in a word (see verdict.ts) */
  verdict: Verdict;
  /** the last thing they did that the site counts, for verdict "acted" */
  did: string;
  /** seconds looking: the page in front and someone there. duration_s is time open. */
  looking_s: number;
  /** deepest scroll, % */
  scroll: number;
  angry_clicks: number;
  dead_clicks: number;
  errors: number;
  /** pauses of 1.5 s+ on a button without pressing it */
  pauses: number;
  /** times they went to another tab and came back */
  tab_switches: number;
  /** 1 if they moved the mouse up to leave */
  moved_to_leave: number;
  copies: number;
  /** buying pages seen (pricing, sign-up, checkout…) */
  buying_pages: number;
}

/** The facts as the database names them; tidy() gives them their readable names. */
interface RawSession
  extends Omit<
    SessionRow,
    | 'name'
    | 'hue'
    | 'animal'
    | 'looking_s'
    | 'scroll'
    | 'angry_clicks'
    | 'dead_clicks'
    | 'errors'
    | 'pauses'
    | 'tab_switches'
    | 'moved_to_leave'
    | 'copies'
    | 'buying_pages'
  > {
  ms: number;
  sc: number;
  rc: number;
  dc: number;
  er: number;
  hz: number;
  ta: number;
  ex: number;
  cp: number;
  key_pv: number;
  quiet_s: number;
}

function tidy(r: RawSession): SessionRow {
  const { ms, sc, rc, dc, er, hz, ta, ex, cp, key_pv, quiet_s: _quiet, ...rest } = r;
  const n = anonName(r.visitor_id);
  return {
    ...rest,
    name: n.name,
    animal: n.animal,
    hue: n.hue,
    looking_s: Math.round(ms / 1000),
    scroll: sc,
    angry_clicks: rc,
    dead_clicks: dc,
    errors: er,
    pauses: hz,
    tab_switches: ta,
    moved_to_leave: ex,
    copies: cp,
    buying_pages: key_pv,
  };
}

/**
 * A visit's facts and scores, one row per session_id. Never alias to a real column name here except the ones
 * already returned as such (revenue, channel…): see the ClickHouse note in clickhouse.ts.
 */
const SESSION_AGG = `
  any(visitor_id) AS visitor_id, toString(min(ts)) AS started, toString(max(ts)) AS ended,
  dateDiff('second', min(ts), max(ts)) AS duration_s, countIf(type = 'pageview') AS pages,
  countIf(type IN ('event', 'revenue') AND name NOT LIKE 'Outbound%') AS events, round(${NET_REVENUE}, 2) AS revenue,
  any(channel) AS channel, any(source) AS source, any(entry_path) AS entry_path, argMaxIf(path, ts, type = 'pageview') AS exit_path,
  any(country) AS country, any(city) AS city, any(device) AS device, any(browser) AS browser, any(os) AS os,
  any(link_id) AS link_id, max(user_id) AS user_id,
  anyIf(referrer_host, referrer_host != '') AS referrer_host, anyIf(referrer_path, referrer_path != '') AS referrer_path, anyIf(utm_campaign, utm_campaign != '') AS utm_campaign,
  anyIf(utm_term, utm_term != '') AS utm_term, anyIf(ai_engine, ai_engine != '') AS ai_engine, anyIf(region, region != '') AS region, anyIf(via, via != '') AS via,
  sumIf(engaged_ms, type = 'engagement') AS ms, max(scroll_pct) AS sc, sum(rage_clicks) AS rc, sum(dead_clicks) AS dc, sum(errors) AS er,
  sum(hesitations) AS hz, sum(tab_aways) AS ta, max(exit_intent) AS ex, sum(copies) AS cp,
  countIf(type = 'pageview' AND match(path, {keyRe:String})) AS key_pv,
  if(${NET_REVENUE} > 0, 100, least(100, (key_pv > 0) * 35 + (ms > 60000) * 15 + (sc >= 75) * 10 + (pages >= 3) * 15 + least(cp, 2) * 10 + (ta > 0 AND key_pv > 0) * 15)) AS intent,
  least(100, rc * 25 + dc * 15 + er * 20) AS frustration,
  ${HESITATION_SQL} AS hesitation,
  argMaxIf(name, ts, type = 'event' AND name NOT LIKE 'Outbound%') AS did,
  dateDiff('second', max(ts), now()) AS quiet_s`;

/** Wraps a query that groups by session_id with SESSION_AGG: adds the verdict, judged from those columns. */
const judged = (grouped: string) => `SELECT *, ${VERDICT_SQL} AS verdict FROM (${grouped})`;

export async function listSessions(
  site: Site,
  p: Period,
  f: Filters,
  o: {
    sort?: SessionSort;
    has?: SessionHas;
    limit?: number;
    offset?: number;
    visitor?: string;
    verdict?: string;
    earlier?: boolean;
  } = {},
): Promise<{ total: number; sessions: SessionRow[] }> {
  const { where, params } = await scope(site, p.from, p.to, f);
  params.keyRe = keyPageRe(site);
  params.limit = Math.min(200, Math.max(1, o.limit ?? 50));
  params.offset = Math.max(0, o.offset ?? 0);
  let extra = '';
  if (o.visitor) {
    params.visitor = o.visitor;
    extra = ' AND visitor_id = {visitor:String}';
  }
  // The same rules as the verdict, so "Got stuck" and "Hesitated" list exactly the visits the words are on.
  const having =
    o.has === 'revenue'
      ? 'revenue > 0'
      : o.has === 'frustration'
        ? STUCK_SQL
        : o.has === 'hesitation'
          ? UNSURE_SQL
          : o.has === 'ready'
            ? `intent >= ${RULES.close.intent} AND revenue <= 0`
            : o.has === 'conversion'
              ? 'events > 0'
              : o.has === 'identified'
                ? "user_id != ''"
                : // The bounce on the dashboard: one page, under 10 seconds, nothing done (stats.ts counts it the same
                  // way).
                  o.has === 'bounced'
                  ? 'pages <= 1 AND ms < 10000 AND events = 0'
                  : '1';
  const order =
    o.sort === 'value'
      ? 'revenue DESC, intent DESC'
      : o.sort === 'intent'
        ? 'intent DESC, started DESC'
        : o.sort === 'frustration'
          ? 'frustration DESC, started DESC'
          : o.sort === 'duration'
            ? 'ms DESC, duration_s DESC'
            : o.sort === 'pages'
              ? 'pages DESC, ms DESC'
              : 'started DESC';
  let only = '';
  if (o.verdict && (VERDICTS as readonly string[]).includes(o.verdict)) {
    params.verdict = o.verdict;
    only = ' AND verdict = {verdict:String}';
  }
  // Filters on aggregated values go in the outer query (aliases like "revenue" shadow real columns inside).
  const inner = `SELECT * FROM (${judged(`SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE ${where}${extra} GROUP BY session_id HAVING pages > 0`)}) WHERE ${having}${only}`;
  // The newest visits, with nothing to pick them by: the most asked (Home, the people behind a row). On a big
  // site, adding up every visit of the month to show the last five took seconds.
  const newest = order === 'started DESC' && having === '1' && !only;
  const [sessions, total] = await Promise.all([
    // While the visits are being counted, the ones with no trail are traced back to what first brought the
    // person.
    (newest
      ? newestVisits<RawSession>(
          where + extra,
          params,
          params.offset as number,
          params.limit as number,
          p.from.getTime(),
          p.to.getTime(),
        )
      : query<RawSession>(
          `SELECT * FROM (${inner}) ORDER BY ${order} LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
          params,
        )
    ).then((rows) => {
      const list = rows.map(tidy);
      return o.earlier === false ? list : withEarlier(site, list, p.from, p.to);
    }),
    // A visit is listed when it opened a page (HAVING pages > 0), so with nothing else to pick by, they are
    // counted straight from the page views.
    newest
      ? query<{ n: number }>(
          `SELECT uniqExact(session_id) AS n FROM ${EVENTS} WHERE ${where}${extra} AND ${OPENED_PAGE}`,
          params,
        )
      : query<{ n: number }>(`SELECT count() AS n FROM (${inner})`, params),
  ]);
  return { total: Number(total[0]?.n ?? 0), sessions };
}

/** How far back the newest visits are looked for first; each try looks 8 times further, up to the whole dates. */
const NEWEST_FIRST_LOOK_MS = 6 * 3_600_000;

/**
 * The newest visits in the dates (`skip` of them left out, then `take`), the same rows the full query gives,
 * without adding up every visit. The last few hours are looked at first: the visits that began in them,
 * newest first. A visit that began inside a stretch has all its rows there, so its facts are worked out over
 * the whole dates and match. When the stretch holds too few visits, or one of those picked began earlier (it
 * went on into the stretch, so it was picked by its later rows), it looks 8 times further back, ending with
 * the whole dates: the full query.
 */
export async function newestVisits<R extends { started: string }>(
  where: string,
  base: Record<string, unknown>,
  skip: number,
  take: number,
  from: number,
  to: number,
  ask: (sql: string, params: Record<string, unknown>) => Promise<Array<Record<string, unknown>>> = query,
): Promise<R[]> {
  const need = skip + take;
  const span = to - from;
  for (let back = Math.min(span, NEWEST_FIRST_LOOK_MS); ; back = Math.min(span, back * 8)) {
    if (back >= span) {
      return (await ask(
        `SELECT * FROM (${judged(`SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE ${where} GROUP BY session_id HAVING pages > 0`)}) ORDER BY started DESC LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
        { ...base, limit: take, offset: skip },
      )) as R[];
    }
    const since = to - back;
    const params = { ...base, since: chTime(since), need };
    const ids = (await ask(
      `SELECT session_id FROM ${EVENTS} WHERE ${where} AND ts >= {since:DateTime64(3, 'UTC')} GROUP BY session_id HAVING countIf(${OPENED_PAGE}) > 0 ORDER BY min(ts) DESC LIMIT {need:UInt32}`,
      params,
    )) as Array<{ session_id: string }>;
    if (ids.length < need) continue;
    const rows = (await ask(
      `SELECT * FROM (${judged(`SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE ${where} AND session_id IN {ids:Array(String)} GROUP BY session_id HAVING pages > 0`)}) ORDER BY started DESC`,
      { ...params, ids: ids.map((r) => r.session_id) },
    )) as R[];
    if (rows.length < need || rows.some((r) => Date.parse(`${r.started.replace(' ', 'T')}Z`) < since)) continue;
    return rows.slice(skip, need);
  }
}

/**
 * How many visits got each word, for the picture on Behaviour. `held`: also in the days these are held
 * against, so what grew and what shrank can be said; `before` is null where nobody was counting yet.
 */
export async function verdictMix(
  site: Site,
  p: Period,
  f: Filters,
  held?: { from: Date; to: Date },
): Promise<{
  total: number;
  before: number | null;
  mix: Array<{ verdict: Verdict; n: number; before: number | null }>;
}> {
  const count = async (from: Date, to: Date): Promise<Map<Verdict, number>> => {
    const { where, params } = await scope(site, from, to, f);
    params.keyRe = keyPageRe(site);
    const rows = await query<{ verdict: Verdict; n: number }>(
      `SELECT verdict, count() AS n FROM (${judged(`SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE ${where} GROUP BY session_id HAVING pages > 0`)}) GROUP BY verdict ORDER BY n DESC`,
      params,
    );
    return new Map(rows.map((r) => [r.verdict, Number(r.n)]));
  };
  const [now, then] = await Promise.all([count(p.from, p.to), held ? count(held.from, held.to) : null]);
  const all = (m: Map<Verdict, number>) => [...m.values()].reduce((a, n) => a + n, 0);
  const words = new Set([...now.keys(), ...(then?.keys() ?? [])]);
  return {
    total: all(now),
    before: then && all(then),
    mix: [...words].map((verdict) => ({ verdict, n: now.get(verdict) ?? 0, before: then && (then.get(verdict) ?? 0) })),
  };
}

interface TimelineItem {
  at: string;
  kind: 'page' | 'event' | 'revenue' | 'identify' | 'rage' | 'dead' | 'hesitate' | 'copy' | 'error' | 'exit';
  path: string;
  label: string;
  /** seconds on page / hover time / revenue amount */
  value?: number;
  detail?: Record<string, string | number>;
}

/** One visit, minute by minute. `around` (a timestamp) makes the lookup fast on big sites. */
export async function sessionTimeline(site: Site, sessionId: string, around?: number) {
  const params: Record<string, unknown> = { site: site.id, sid: sessionId, keyRe: keyPageRe(site) };
  let range = '';
  if (around && isFinite(around)) {
    params.a = chTime(around - 86_400_000);
    params.b = chTime(around + 86_400_000);
    range = " AND ts BETWEEN {a:DateTime64(3, 'UTC')} AND {b:DateTime64(3, 'UTC')}";
  }
  const [rows, sigs, summary] = await Promise.all([
    query<{
      ts: string;
      type: string;
      name: string;
      path: string;
      pageview_id: string;
      revenue: number;
      currency: string;
      props: Record<string, string>;
      engaged_ms: number;
      scroll_pct: number;
      lcp_ms: number;
    }>(
      `SELECT toString(ts) AS ts, type, name, path, pageview_id, revenue, currency, props, engaged_ms, scroll_pct, lcp_ms
       FROM ${EVENTS} WHERE site_id = {site:String} AND session_id = {sid:String}${range} ORDER BY ts LIMIT 2000`,
      params,
    ),
    query<{ ts: string; kind: string; path: string; selector: string; label: string; value: number }>(
      `SELECT toString(ts) AS ts, kind, path, selector, label, value FROM ${SIGNALS}
       WHERE site_id = {site:String} AND session_id = {sid:String}${range} ORDER BY ts LIMIT 500`,
      params,
    ),
    query<RawSession>(
      judged(
        `SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE site_id = {site:String} AND session_id = {sid:String}${range} GROUP BY session_id`,
      ),
      params,
    ),
  ]);
  if (!summary[0]) return null;
  // Time on each page = engagement reported for that pageview.
  const perPage = new Map<string, { ms: number; scroll: number; lcp: number }>();
  for (const r of rows) {
    if (r.type !== 'engagement') continue;
    const x = perPage.get(r.pageview_id) ?? { ms: 0, scroll: 0, lcp: 0 };
    x.ms += r.engaged_ms;
    x.scroll = Math.max(x.scroll, r.scroll_pct);
    x.lcp = Math.max(x.lcp, r.lcp_ms);
    perPage.set(r.pageview_id, x);
  }
  const items: TimelineItem[] = [];
  for (const r of rows) {
    if (r.type === 'pageview') {
      const e = perPage.get(r.pageview_id);
      items.push({
        at: r.ts,
        kind: 'page',
        path: r.path,
        label: r.path,
        value: e ? Math.round(e.ms / 1000) : undefined,
        detail: e ? { scroll: e.scroll, load_ms: e.lcp } : undefined,
      });
    } else if (r.type === 'event' || r.type === 'revenue') {
      if (r.name.startsWith('Outbound Link')) {
        items.push({ at: r.ts, kind: 'event', path: r.path, label: `left to ${r.props.url ?? 'another site'}` });
      } else {
        items.push({
          at: r.ts,
          kind: r.type === 'revenue' ? 'revenue' : 'event',
          path: r.path,
          label: r.name,
          value: r.revenue || undefined,
          detail: { ...r.props, ...(r.currency ? { currency: r.currency } : {}) },
        });
      }
    } else if (r.type === 'identify') {
      items.push({ at: r.ts, kind: 'identify', path: r.path, label: 'signed in' });
    }
  }
  for (const s of sigs) {
    const what =
      s.kind === 'rage'
        ? `kept pressing ${s.label || s.selector}`
        : s.kind === 'dead'
          ? `pressed ${s.label || s.selector}, nothing happened`
          : s.kind === 'hesitate'
            ? `hesitated on ${s.label || s.selector}`
            : s.kind === 'copy'
              ? `copied ${s.label === 'price' ? 'a price' : s.label === 'email' ? 'an email address' : 'text'}`
              : s.kind === 'error'
                ? `saw an error: ${s.selector}`
                : s.kind === 'typed'
                  ? `had their ${s.selector === 'phone' ? 'phone number' : s.selector} in the page's address`
                  : 'moved to leave the page';
    items.push({
      at: s.ts,
      kind: s.kind === 'typed' ? 'error' : (s.kind as TimelineItem['kind']),
      path: s.path,
      label: what,
      value: s.kind === 'hesitate' ? Math.round(s.value / 100) / 10 : undefined,
    });
  }
  items.sort((a, b) => a.at.localeCompare(b.at));
  const session = tidy(summary[0]);
  const began = msOf(session.started);
  const [traced] = await withEarlier(site, [session], began, began + 86_400_000);
  return { session: traced ?? session, timeline: items };
}

/** A visitor (or identified user) across all their visits. */
export async function visitorProfile(site: Site, opts: { visitorId?: string; userId?: string }) {
  let visitorIds: string[] = [];
  let profile = null;
  if (opts.userId) {
    profile = await getProfile(site.id, opts.userId);
    visitorIds = await visitorsForUser(site.id, opts.userId);
  }
  if (opts.visitorId) visitorIds.push(opts.visitorId);
  if (!visitorIds.length && !opts.userId) return null;
  const params: Record<string, unknown> = {
    site: site.id,
    vids: visitorIds,
    uid: opts.userId ?? '',
    keyRe: keyPageRe(site),
  };
  const who = `(visitor_id IN {vids:Array(String)}${opts.userId ? ' OR user_id = {uid:String}' : ''})`;
  const [totals, sessions] = await Promise.all([
    query<{
      first_seen: string;
      last_seen: string;
      sessions: number;
      pageviews: number;
      revenue: number;
      orders: number;
      first_channel: string;
      first_source: string;
      first_link: string;
      last_channel: string;
      last_source: string;
      countries: string[];
      devices: string[];
    }>(
      `SELECT toString(min(ts)) AS first_seen, toString(max(ts)) AS last_seen, uniqIf(session_id, ${OPENED_PAGE}) AS sessions, countIf(type = 'pageview') AS pageviews,
              round(${NET_REVENUE}, 2) AS revenue, countIf(${SALE}) AS orders,
              argMin(channel, ts) AS first_channel, argMin(source, ts) AS first_source, argMin(link_id, ts) AS first_link,
              argMax(channel, ts) AS last_channel, argMax(source, ts) AS last_source,
              groupUniqArray(5)(country) AS countries, groupUniqArray(3)(device) AS devices
       FROM ${EVENTS} WHERE site_id = {site:String} AND ${who}`,
      params,
    ),
    query<RawSession>(
      `SELECT * FROM (${judged(`SELECT session_id, ${SESSION_AGG} FROM ${EVENTS} WHERE site_id = {site:String} AND ${who} GROUP BY session_id HAVING pages > 0`)})
       ORDER BY started DESC LIMIT 50`,
      params,
    ),
  ]);
  const t = totals[0];
  if (!t || !t.sessions) return null;
  const anchor = visitorIds[0] ?? opts.userId ?? '';
  const n = anonName(anchor);
  return {
    visitor: {
      name: n.name,
      animal: n.animal,
      hue: n.hue,
      visitorIds,
      userId: opts.userId ?? null,
      box: profile?.box ?? '',
      roles: profile?.roles ?? [],
      customer: t.revenue > 0,
      ...t,
    },
    sessions: sessions.map(tidy),
  };
}
