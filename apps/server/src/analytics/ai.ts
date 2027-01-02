import { captureState, testCapture } from '../ingest/bots';
import { cliRun } from '../lib/cli';
import { Hono } from 'hono';
import { z } from 'zod';
import { siteAccess, type AppEnv } from '../auth/middleware';
import type { Site } from '../db/app';
import { BOT_HITS, EVENTS, chTime, query } from '../db/clickhouse';
import { HttpError } from '../lib/http';
import { bucketKeys, resolvePeriod, type Period } from '../api/period';
import { breakdown, firstVisitAt, overview, scope } from '../api/stats';
import { confidenceOf, pDiff } from '../api/insights';
import { addTools, toolArgs } from '../mcp/server';
import { readerApp } from '@ranktape/shared';
import { NET_REVENUE } from './money';
import { ghosts } from './ghosts';
import { hiddenAi } from './hidden';

/**
 * AI answers: who came to the site from an AI chat, where they landed and what they did, as it happens. Also
 * which AI companies read the site. We can't see what someone asked the AI: no chat app shares that.
 */

interface AiVisit {
  at: number;
  engine: string;
  landing: string;
  country: string;
  device: string;
  pages: number;
  seconds: number;
  revenue: number;
  /** the exact page of the AI app, when it shares one */
  referrer: string;
}

/**
 * One time an AI app opened a page of the site because someone asked it something (ChatGPT-User,
 * Claude-User…).
 */
export interface AnswerRead {
  at: number;
  /** the AI app, named like the visits it sends (ChatGPT, Claude, Perplexity…) */
  app: string;
  org: string;
  bot: string;
  path: string;
}

async function aiReport(site: Site, p: Period) {
  const AI = { channel: 'ai_search' as const };
  const [everyone, ai, engines, pages, daily, recent, firstSeen, crawlers, crawledPages, answers] = await Promise.all([
    overview(site, p, {}),
    overview(site, p, AI),
    breakdown(site, p, AI, 'ai_engine', 12),
    breakdown(site, p, AI, 'entry_path', 12),
    aiDaily(site, p),
    aiRecent(site, 40),
    query<{ engine: string; first: number }>(
      `SELECT ai_engine AS engine, toUnixTimestamp64Milli(min(ts)) AS first FROM ${EVENTS} WHERE site_id = {site:String} AND channel = 'ai_search' AND ai_engine != '' GROUP BY engine`,
      { site: site.id },
    ),
    aiReaders(site, p),
    aiReadPages(site, p),
    answerReads(site, p),
  ]);
  const cur = ai.current;
  const all = everyone.current;
  const restN = Math.max(0, all.visitors - cur.visitors);
  const restX = Math.max(0, all.converted - cur.converted);
  const aiRate = cur.visitors ? cur.converted / cur.visitors : 0;
  const restRate = restN ? restX / restN : 0;
  const confident = confidenceOf(pDiff(cur.converted, cur.visitors, restX, restN));
  const firsts = new Map(firstSeen.map((f) => [f.engine, f.first]));
  return {
    period: { from: p.from.getTime(), to: p.to.getTime() },
    visitors: cur.visitors,
    /** in the days these are held against; null when nobody was counting for all of them */
    visitorsBefore: ai.counted_before === false ? null : ai.previous.visitors,
    revenue: cur.revenue,
    converted: cur.converted,
    everyone: all.visitors,
    share: all.visitors ? Math.round((cur.visitors / all.visitors) * 1000) / 10 : 0,
    /** how much likelier AI visitors are to buy than everyone else; null until we can be sure */
    timesBetter: confident && restRate > 0 && aiRate > restRate ? Math.round((aiRate / restRate) * 10) / 10 : null,
    engines: engines.map((e) => ({
      name: e.name,
      visitors: e.visitors,
      revenue: e.revenue,
      customers: e.customers,
      first: firsts.get(e.name) ?? 0,
      isNew: (firsts.get(e.name) ?? 0) >= p.from.getTime(),
    })),
    pages: pages.map((e) => ({ path: e.name, visitors: e.visitors, revenue: e.revenue })),
    daily,
    recent,
    crawlers,
    crawledPages,
    ...answers,
  };
}

/** Whether reads were being reported for all of the days these are held against. */
async function readsHeld(site: Site, p: Period): Promise<boolean> {
  const [r] = await query<{ first: number }>(
    `SELECT toUnixTimestamp64Milli(min(ts)) AS first FROM ${BOT_HITS} WHERE site_id = {site:String}`,
    { site: site.id },
  );
  const first = Number(r?.first ?? 0);
  return first > 0 && first <= p.prevFrom.getTime();
}

/**
 * Times an AI app opened a page here for someone asking it something, right then: the moment an answer about
 * the site is being written, before anyone clicks. Likely fakes (an AI's name from an address that isn't the
 * company's) are left out. ChatGPT's and Claude's readers never run scripts, so these only arrive once the
 * site's own server reports reads.
 */
async function answerReads(site: Site, p: Period) {
  const [cur, before, held] = await Promise.all([
    scope(site, p.from, p.to),
    scope(site, p.prevFrom, p.prevTo),
    readsHeld(site, p),
  ]);
  const READ = "purpose = 'user_fetch' AND verified != 2";
  const num = (v: unknown) => Number(v ?? 0);
  const [byBot, prev, latest] = await Promise.all([
    query<{ bot: string; org: string; n: number; paths: number; last: number }>(
      `SELECT bot, org, count() AS n, uniq(path) AS paths, toUnixTimestamp64Milli(max(ts)) AS last FROM ${BOT_HITS} WHERE ${cur.where} AND ${READ} GROUP BY bot, org`,
      cur.params,
    ),
    query<{ n: number }>(`SELECT count() AS n FROM ${BOT_HITS} WHERE ${before.where} AND ${READ}`, before.params),
    query<{ at: number; bot: string; org: string; path: string }>(
      `SELECT toUnixTimestamp64Milli(ts) AS at, bot, org, path FROM ${BOT_HITS}
       WHERE site_id = {site:String} AND ${READ} AND ts > now() - INTERVAL 30 DAY ORDER BY ts DESC LIMIT 20`,
      { site: site.id },
    ),
  ]);
  // Two readers can work for one app (ChatGPT-User and ChatGPT Agent): one line per app.
  const apps = new Map<string, { app: string; org: string; reads: number; pages: number; last: number }>();
  for (const r of byBot) {
    const app = readerApp(r.bot, r.org);
    const a = apps.get(app) ?? { app, org: r.org, reads: 0, pages: 0, last: 0 };
    a.reads += num(r.n);
    a.pages = Math.max(a.pages, num(r.paths));
    a.last = Math.max(a.last, num(r.last));
    apps.set(app, a);
  }
  return {
    /** times an AI app opened a page for someone asking, in the period */
    answerReads: [...apps.values()].reduce((t, a) => t + a.reads, 0),
    answerReadsBefore: held ? num(prev[0]?.n) : null,
    answerApps: [...apps.values()].sort((a, b) => b.reads - a.reads || b.last - a.last),
    /** the latest of them, over the last 30 days, newest first */
    answerRecent: latest.map(
      (r): AnswerRead => ({ at: num(r.at), app: readerApp(r.bot, r.org), org: r.org, bot: r.bot, path: r.path }),
    ),
  };
}

async function aiDaily(site: Site, p: Period) {
  const { where, params } = await scope(site, p.from, p.to, { channel: 'ai_search' });
  return query<{ day: string; engine: string; visitors: number }>(
    `SELECT toString(toDate(ts, {tz:String})) AS day, ai_engine AS engine, uniq(visitor_id) AS visitors
     FROM ${EVENTS} WHERE ${where} AND type = 'pageview' GROUP BY day, engine ORDER BY day`,
    { ...params, tz: site.timezone },
  );
}

async function aiRecent(site: Site, limit = 40, since?: number): Promise<AiVisit[]> {
  const params: Record<string, unknown> = { site: site.id, limit };
  let extra = '';
  if (since) {
    extra = " AND ts >= {since:DateTime64(3, 'UTC')}";
    params.since = chTime(since);
  }
  const rows = await query<{
    at: number;
    engine: string;
    landing: string;
    country: string;
    device: string;
    pages: number;
    ms: number;
    rev: number;
    ref: string;
  }>(
    `SELECT toUnixTimestamp64Milli(min(ts)) AS at, any(ai_engine) AS engine, any(entry_path) AS landing, any(country) AS country, any(device) AS device,
            countIf(type = 'pageview') AS pages, sum(engaged_ms) AS ms, round(${NET_REVENUE}, 2) AS rev,
            concat(any(referrer_host), any(referrer_path)) AS ref
     FROM ${EVENTS} WHERE site_id = {site:String} AND channel = 'ai_search' AND ts > now() - INTERVAL 30 DAY${extra}
     GROUP BY session_id HAVING pages > 0 ORDER BY at DESC LIMIT {limit:UInt32}`,
    params,
  );
  return rows.map((r) => ({
    at: r.at,
    engine: r.engine,
    landing: r.landing,
    country: r.country,
    device: r.device,
    pages: r.pages,
    seconds: Math.round(r.ms / 1000),
    revenue: r.rev,
    referrer: r.ref.replace(/\/$/, ''),
  }));
}

async function aiReaders(site: Site, p: Period) {
  const { where, params } = await scope(site, p.from, p.to);
  return query<{
    org: string;
    bot: string;
    purpose: string;
    hits: number;
    pages: number;
    last: number;
    missing: number;
  }>(
    `SELECT org, bot, any(purpose) AS purpose, count() AS hits, uniq(path) AS pages, toUnixTimestamp64Milli(max(ts)) AS last, countIf(status >= 400) AS missing
     FROM ${BOT_HITS} WHERE ${where} GROUP BY org, bot ORDER BY hits DESC LIMIT 30`,
    params,
  );
}

async function aiReadPages(site: Site, p: Period) {
  const { where, params } = await scope(site, p.from, p.to);
  return query<{ path: string; hits: number; orgs: number }>(
    `SELECT path, count() AS hits, uniq(org) AS orgs FROM ${BOT_HITS} WHERE ${where} GROUP BY path ORDER BY hits DESC LIMIT 12`,
    params,
  );
}

// AI crawls: every read by an AI or search company, page by page

interface CrawlReport {
  reads: number;
  /** in the days these are held against; null when nobody was reporting reads for all of them */
  readsBefore: number | null;
  /** pages read at least once */
  pages: number;
  orgs: number;
  /** reads from an address the company publishes as its own */
  verified: number;
  /** reads claiming to be a company whose published addresses they don't come from */
  fake: number;
  /** reads that hit a missing or broken page */
  missing: number;
  bots: Array<{
    org: string;
    bot: string;
    purpose: string;
    reads: number;
    pages: number;
    last: number;
    checked: number;
    fake: number;
    missing: number;
  }>;
  daily: Array<{ day: string; org: string; reads: number }>;
  pagesRead: Array<{ path: string; reads: number; orgs: string[]; last: number; missing: number }>;
  recent: Array<{
    at: number;
    org: string;
    bot: string;
    purpose: string;
    path: string;
    status: number;
    verified: number;
  }>;
  /** pages people visit that no AI read in this period */
  unread: Array<{ path: string; views: number }>;
}

/**
 * What AI and search companies read, from the reads the site's server reports, bots that run the tag, and the
 * tag's own files. Never counted as visits. Names here are never aliased to a column's own name: ClickHouse
 * would read the column, not the alias (see the alias trap in docs).
 */
async function crawlReport(site: Site, p: Period): Promise<CrawlReport> {
  const [{ where, params }, before, held] = await Promise.all([
    scope(site, p.from, p.to),
    scope(site, p.prevFrom, p.prevTo),
    readsHeld(site, p),
  ]);
  const num = (v: unknown) => Number(v ?? 0);
  const [tot, prev, bots, daily, pagesRead, recent, unread] = await Promise.all([
    query<{ n: number; paths: number; companies: number; ok: number; bad: number; broken: number }>(
      `SELECT count() AS n, uniq(path) AS paths, uniq(org) AS companies, countIf(verified = 1) AS ok, countIf(verified = 2) AS bad, countIf(status >= 400) AS broken
       FROM ${BOT_HITS} WHERE ${where}`,
      params,
    ),
    query<{ n: number }>(`SELECT count() AS n FROM ${BOT_HITS} WHERE ${before.where}`, before.params),
    query<{
      org: string;
      bot: string;
      why: string;
      n: number;
      paths: number;
      last: number;
      ok: number;
      bad: number;
      broken: number;
    }>(
      `SELECT org, bot, any(purpose) AS why, count() AS n, uniq(path) AS paths, toUnixTimestamp64Milli(max(ts)) AS last,
              countIf(verified = 1) AS ok, countIf(verified = 2) AS bad, countIf(status >= 400) AS broken
       FROM ${BOT_HITS} WHERE ${where} GROUP BY org, bot ORDER BY n DESC LIMIT 60`,
      params,
    ),
    query<{ day: string; org: string; n: number }>(
      `SELECT toString(toDate(ts, {tz:String})) AS day, org, count() AS n FROM ${BOT_HITS} WHERE ${where} AND verified != 2 GROUP BY day, org ORDER BY day`,
      { ...params, tz: site.timezone },
    ),
    query<{ path: string; n: number; companies: string[]; last: number; broken: number }>(
      `SELECT path, count() AS n, groupUniqArray(8)(org) AS companies, toUnixTimestamp64Milli(max(ts)) AS last, countIf(status >= 400) AS broken
       FROM ${BOT_HITS} WHERE ${where} AND verified != 2 GROUP BY path ORDER BY n DESC LIMIT 100`,
      params,
    ),
    query<{ at: number; org: string; bot: string; why: string; path: string; status: number; verified: number }>(
      `SELECT toUnixTimestamp64Milli(ts) AS at, org, bot, purpose AS why, path, status, verified FROM ${BOT_HITS} WHERE ${where} ORDER BY ts DESC LIMIT 80`,
      params,
    ),
    query<{ path: string; views: number }>(
      `SELECT path, count() AS views FROM ${EVENTS}
       WHERE ${where} AND type = 'pageview' AND path NOT IN (SELECT path FROM ${BOT_HITS} WHERE ${where} AND verified != 2)
       GROUP BY path ORDER BY views DESC LIMIT 12`,
      params,
    ),
  ]);
  const t = tot[0];
  return {
    reads: num(t?.n),
    readsBefore: held ? num(prev[0]?.n) : null,
    pages: num(t?.paths),
    orgs: num(t?.companies),
    verified: num(t?.ok),
    fake: num(t?.bad),
    missing: num(t?.broken),
    bots: bots.map((b) => ({
      org: b.org,
      bot: b.bot,
      purpose: b.why,
      reads: num(b.n),
      pages: num(b.paths),
      last: num(b.last),
      checked: num(b.ok),
      fake: num(b.bad),
      missing: num(b.broken),
    })),
    daily: daily.map((d) => ({ day: d.day, org: d.org, reads: num(d.n) })),
    pagesRead: pagesRead.map((r) => ({
      path: r.path,
      reads: num(r.n),
      orgs: r.companies,
      last: num(r.last),
      missing: num(r.broken),
    })),
    recent: recent.map((r) => ({
      at: num(r.at),
      org: r.org,
      bot: r.bot,
      purpose: r.why,
      path: r.path,
      status: num(r.status),
      verified: num(r.verified),
    })),
    unread: unread.map((u) => ({ path: u.path, views: num(u.views) })),
  };
}

/**
 * Reads on each day these are held against, to draw then beside now. Null when nobody was reporting them for
 * all of those days.
 */
async function readsPerDayBefore(site: Site, p: Period): Promise<Array<{ day: string; reads: number }> | null> {
  const [{ where, params }, held] = await Promise.all([scope(site, p.prevFrom, p.prevTo), readsHeld(site, p)]);
  if (!held) return null;
  const rows = await query<{ day: string; n: number }>(
    `SELECT toString(toDate(ts, {tz:String})) AS day, count() AS n FROM ${BOT_HITS} WHERE ${where} AND verified != 2 GROUP BY day ORDER BY day`,
    { ...params, tz: site.timezone },
  );
  const on = new Map(rows.map((r) => [r.day, Number(r.n)]));
  return bucketKeys({ ...p, from: p.prevFrom, to: p.prevTo, interval: 'day' }).map((day) => ({
    day,
    reads: on.get(day) ?? 0,
  }));
}

/**
 * How long one report from the site's own server says it is still reporting. The dashboard's "Reading live"
 * uses the same.
 */
const REPORTS_FOR_MS = 14 * 86_400_000;

/**
 * ChatGPT's and Claude's readers never run scripts, so without the site's own server reporting them we can't
 * see them. Then "no AI read this page" is something we don't know, and the list of unread pages is left out
 * rather than guessed.
 */
export function onlyWhatWeSee<T extends { unread: unknown[] }>(
  report: T,
  capture: { edgeAt?: number },
  now = Date.now(),
): T & { sees_ai_readers: boolean } {
  const sees = Boolean(capture.edgeAt && now - capture.edgeAt < REPORTS_FOR_MS);
  return { ...report, unread: sees ? report.unread : [], sees_ai_readers: sees };
}

/**
 * Every day of the dates, and when the site began: with only the days that had something, a chart draws two
 * visits three weeks apart side by side.
 */
const daysOf = async (site: Site, p: Period) => ({
  days: bucketKeys({ ...p, interval: 'day' }),
  first_visit_at: (await firstVisitAt(site)) ?? null,
});

export const aiRoutes = new Hono<AppEnv>();

aiRoutes.get('/:site/ai', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  const [report, days, capture] = await Promise.all([aiReport(site, p), daysOf(site, p), captureState(site.id)]);
  return c.json({ ...report, ...days, capture, reads_command: cliRun('reads') });
});

// People an AI sent whose visit names nobody: an estimate beside the counts, never in them (hidden.ts).
aiRoutes.get('/:site/ai/hidden', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const q = c.req.query();
  return c.json(await hiddenAi(site, resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to })));
});

// Addresses AI apps open for people that aren't there, and the page each was meant to be (ghosts.ts).
aiRoutes.get('/:site/ai/ghosts', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const q = c.req.query();
  return c.json(await ghosts(site, resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to })));
});

aiRoutes.get('/:site/ai/crawls', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  const [report, days, daily_before, capture] = await Promise.all([
    crawlReport(site, p),
    daysOf(site, p),
    readsPerDayBefore(site, p),
    captureState(site.id),
  ]);
  return c.json({ ...onlyWhatWeSee(report, capture), ...days, daily_before, capture, reads_command: cliRun('reads') });
});

// Asks the site for a page as a bot would, and waits for its server to report it. Proves AI reads are being
// captured.
aiRoutes.post('/:site/ai/test', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  return c.json(await testCapture(site));
});

addTools(({ tool, access: toolAccess }) => {
  tool(
    'get_ai_crawls',
    {
      title: 'What AI companies read on the site',
      description:
        "Every read of the site's pages by AI and search companies (ChatGPT, Claude, Perplexity, Google, Bing…) in a period: totals, each bot and its purpose (user_fetch = opened for someone asking right now, search = indexing for answers, training = collecting for a model), reads from the company's published addresses and fakes using its name, the pages each read, reads per day, the latest, and visited pages no AI read. ChatGPT's and Claude's readers only show once the site's server reports them (`ranktape reads`): while sees_ai_readers is false, few reads means we can't see them, and unread is left empty. missing_pages.rows are addresses an AI app opened for someone that don't exist on the site (404 or 410): how often, how many visitors AI sent there, and `to`, the real page it was probably meant to be (how: page) or the section it belongs to; null means people expect a page that isn't there. A permanent redirect to that page is the usual fix. missing_pages.caught answer now.",
    },
    { ...toolArgs.siteArg, ...toolArgs.periodArgs },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const [report, capture, missing_pages] = await Promise.all([
        crawlReport(site, p),
        captureState(site.id),
        ghosts(site, p),
      ]);
      return { ...toolArgs.periodInfo(p), ...onlyWhatWeSee(report, capture), missing_pages, capture };
    },
  );

  tool(
    'get_ai_answers',
    {
      title: 'Visitors from AI answers',
      description:
        'Who came from AI chats (ChatGPT, Perplexity, Claude, Gemini, Copilot…) and from Google\'s answers ("Google AI": AI Mode, AI Overviews and highlighted answers): visitors, revenue and how much likelier they are to buy than everyone else, each AI app, the pages they land on, the latest visits, and which AI companies read the site (search vs training). Also the times an AI app opened a page because someone asked it something, right then (answerReads, answerApps, answerRecent: ChatGPT-User, Claude-User, Perplexity-User…), the step before anyone clicks; those only show once the site\'s own server reports reads (capture.edgeAt is recent). What people asked the AI is not available: no chat app shares it. `hidden` estimates the visits an AI sent that name nobody, so they are counted as Direct: how many more people land on a page in the minutes after an AI opened it for someone than in the minutes before (estimate: likely, low, high; `visits` are the newest, each with its chance). It is an estimate beside the counts, never in them, given as a range. state none or early means nothing can be said, not zero.',
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      limit: z.number().int().min(1).max(40).optional().describe('How many of the latest visits'),
    },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const [r, capture, hidden] = await Promise.all([aiReport(site, p), captureState(site.id), hiddenAi(site, p)]);
      return { ...toolArgs.periodInfo(p), ...r, recent: r.recent.slice(0, a.limit ?? 20), hidden, capture };
    },
  );
});
