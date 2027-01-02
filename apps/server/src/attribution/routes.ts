import { Hono } from 'hono';
import { z } from 'zod';
import { resolvePeriod } from '../api/period';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { db, type Site } from '../db/app';
import { chTime, EVENTS, query } from '../db/clickhouse';
import { HttpError } from '../lib/http';
import { addTools, toolArgs } from '../mcp/server';
import { want, type FinderState } from './finder';
import { matcher, type PostMatch } from './match';
import { CONFIDENCES, POST_PLATFORMS, postKey, type Confidence, type SocialPost } from './posts';
import { postsFor } from './store';
import { NET_REVENUE } from '../analytics/money';

/**
 * Which post sent each visit, and which platform, post and visit brought each new person. Everything is
 * worked out when a report is read, from the visits and the posts known for their platform, so nothing extra
 * is stored per visit, and old visits benefit from posts found later.
 */

const DAY = 86_400_000;
const inPeriod = "ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}";

const postLine = (p: SocialPost) => ({
  platform: p.platform,
  kind: p.kind,
  title: p.title,
  url: p.url,
  find_url: p.find_url ?? '',
  author: p.author,
  community: p.community,
  posted_at: p.posted_at,
  score: p.score,
  comments: p.comments,
});

const better = (a: Confidence, b: Confidence): Confidence => (CONFIDENCES.indexOf(a) <= CONFIDENCES.indexOf(b) ? a : b);

// posts

interface VisitRow {
  session_id: string;
  visitor_id: string;
  user_id: string;
  src: string;
  host: string;
  path: string;
  landing: string;
  at: number;
  rev: number;
}

async function postsReport(site: Site, from: Date, to: Date, limit = 60) {
  const visits = await query<VisitRow>(
    `SELECT session_id, any(visitor_id) AS visitor_id, max(user_id) AS user_id, any(source) AS src, any(referrer_host) AS host, any(referrer_path) AS path,
            anyHeavyIf(entry_path, entry_path != '') AS landing, toUnixTimestamp64Milli(min(ts)) AS at, ${NET_REVENUE} AS rev
     FROM ${EVENTS}
     WHERE site_id = {site:String} AND ${inPeriod} AND source IN {platforms:Array(String)} AND channel != 'internal'
     GROUP BY session_id ORDER BY at DESC LIMIT 5000`,
    { site: site.id, from: chTime(from), to: chTime(to), platforms: POST_PLATFORMS },
  );
  const platforms = [...new Set(visits.map((v) => v.src))];
  // Someone is looking and these platforms sent visitors: that's when a search is worth doing.
  const finder: Record<string, FinderState> = {};
  for (const name of platforms) finder[name] = await want(site, name);

  const match = matcher(await postsFor(site.id, platforms));
  const rows = new Map<
    string,
    {
      post: SocialPost;
      confidence: Confidence;
      why: string;
      visits: number;
      exact: number;
      people: Set<string>;
      signups: Set<string>;
      revenue: number;
      last: number;
    }
  >();
  let unknown = 0;
  for (const v of visits) {
    const m = match({ at: v.at, platform: v.src, host: v.host, path: v.path, landing: v.landing });
    if (!m) {
      unknown++;
      continue;
    }
    const key = postKey(m.post);
    const row = rows.get(key) ?? {
      post: m.post,
      confidence: m.confidence,
      why: m.why,
      visits: 0,
      exact: 0,
      people: new Set<string>(),
      signups: new Set<string>(),
      revenue: 0,
      last: 0,
    };
    if (better(m.confidence, row.confidence) === m.confidence) {
      row.confidence = m.confidence;
      row.why = m.why;
    }
    row.visits++;
    if (m.confidence === 'exact') row.exact++;
    row.people.add(v.visitor_id);
    if (v.user_id) row.signups.add(v.user_id);
    row.revenue += Number(v.rev) || 0;
    row.last = Math.max(row.last, v.at);
    rows.set(key, row);
  }
  return {
    finder,
    /** visits from these platforms that nothing ties to one post */
    unknown,
    posts: [...rows.values()]
      .sort((a, b) => b.visits - a.visits || b.revenue - a.revenue)
      .slice(0, limit)
      .map((r) => ({
        ...postLine(r.post),
        confidence: r.confidence,
        why: r.why,
        visits: r.visits,
        exact_visits: r.exact,
        people: r.people.size,
        signups: r.signups.size,
        revenue: r.revenue,
        last_visit: r.last,
      })),
  };
}

// people

interface TouchRow {
  visitor_id: string;
  session_id: string;
  src: string;
  chan: string;
  host: string;
  path: string;
  lid: string;
  camp: string;
  landing: string;
  at: number;
  rev: number;
}

interface Person {
  /** user: told us who they are (ranktape.identify) · buyer: paid, without being identified */
  kind: 'user' | 'buyer';
  id: string;
  label: string;
  /** user: their id and details, locked with the owner's key (only the owner's browser opens it) */
  box?: string;
  at: number;
  source: string;
  channel: string;
  landing: string;
  campaign: string;
  session_id: string;
  post: (ReturnType<typeof postLine> & { confidence: Confidence; why: string }) | null;
  revenue: number;
}

const direct = (t: Pick<TouchRow, 'chan'>) => t.chan === 'direct' || t.chan === '';

/**
 * The visit that gets the credit: the first one with a known source before they signed up, or the first one
 * at all.
 */
export function creditedTouch<T extends Pick<TouchRow, 'chan' | 'at'>>(
  touches: T[],
  signedUpAt: number,
): T | undefined {
  const sorted = [...touches].sort((a, b) => a.at - b.at);
  const before = sorted.filter((t) => t.at <= signedUpAt + 60_000);
  return before.find((t) => !direct(t)) ?? before[0] ?? sorted[0];
}

/** Totals by platform are worked out from this many people at most; the list shows fewer. */
const PEOPLE_CAP = 1000;

async function peopleReport(site: Site, from: Date, to: Date, limit = 100) {
  const users = await db.all<{ user_id: string; box: string; first_seen: number }>(
    'SELECT user_id, box, first_seen FROM profiles WHERE site_id = ? AND first_seen >= ? AND first_seen < ? ORDER BY first_seen DESC LIMIT ?',
    site.id,
    from.getTime(),
    to.getTime(),
    PEOPLE_CAP,
  );
  const everIdentified =
    users.length > 0 || Boolean(await db.get('SELECT 1 AS yes FROM profiles WHERE site_id = ? LIMIT 1', site.id));
  const visitorsOf = new Map<string, string[]>();
  if (users.length) {
    const marks = users.map(() => '?').join(', ');
    const links = await db.all<{ user_id: string; visitor_id: string }>(
      `SELECT user_id, visitor_id FROM identities WHERE site_id = ? AND user_id IN (${marks})`,
      site.id,
      ...users.map((u) => u.user_id),
    );
    for (const l of links) visitorsOf.set(l.user_id, [...(visitorsOf.get(l.user_id) ?? []), l.visitor_id]);
  }
  const vids = [...new Set([...visitorsOf.values()].flat())];
  const touches = vids.length
    ? await query<TouchRow>(
        `SELECT visitor_id, session_id, any(source) AS src, any(channel) AS chan, any(referrer_host) AS host, any(referrer_path) AS path, any(link_id) AS lid, any(utm_campaign) AS camp,
                anyHeavyIf(entry_path, entry_path != '') AS landing, toUnixTimestamp64Milli(min(ts)) AS at, ${NET_REVENUE} AS rev
         FROM ${EVENTS}
         WHERE site_id = {site:String} AND visitor_id IN {vids:Array(String)} AND ts >= {hist:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')} AND channel != 'internal'
         GROUP BY visitor_id, session_id ORDER BY at LIMIT 50000`,
        { site: site.id, vids, hist: chTime(from.getTime() - 90 * DAY), to: chTime(to) },
      )
    : [];
  const buyers = await query<TouchRow>(
    `SELECT visitor_id, any(session_id) AS session_id, any(source) AS src, any(channel) AS chan, any(referrer_host) AS host, any(referrer_path) AS path, any(link_id) AS lid, any(utm_campaign) AS camp,
            anyHeavyIf(entry_path, entry_path != '') AS landing, toUnixTimestamp64Milli(min(ts)) AS at, sum(revenue) AS rev
     FROM ${EVENTS}
     WHERE site_id = {site:String} AND ${inPeriod} AND type = 'revenue' AND user_id = '' AND visitor_id != ''
     GROUP BY visitor_id ORDER BY at DESC LIMIT {limit:UInt32}`,
    { site: site.id, from: chTime(from), to: chTime(to), limit: PEOPLE_CAP },
  );

  const byVisitor = new Map<string, TouchRow[]>();
  for (const t of touches) byVisitor.set(t.visitor_id, [...(byVisitor.get(t.visitor_id) ?? []), t]);

  const credited: Array<{ person: Omit<Person, 'post'>; touch: TouchRow | undefined }> = [];
  for (const u of users) {
    const all = (visitorsOf.get(u.user_id) ?? []).flatMap((v) => byVisitor.get(v) ?? []);
    const touch = creditedTouch(all, u.first_seen);
    credited.push({
      touch,
      // Their name is in the box; the owner's browser opens it (we can't).
      person: {
        kind: 'user',
        id: u.user_id,
        label: 'Signed-in user',
        box: u.box || undefined,
        at: u.first_seen,
        source: touch?.src || 'Direct',
        channel: touch?.chan || 'direct',
        landing: touch?.landing ?? '',
        campaign: touch?.camp ?? '',
        session_id: touch?.session_id ?? '',
        revenue: all.reduce((n, t) => n + (Number(t.rev) || 0), 0),
      },
    });
  }
  for (const b of buyers) {
    credited.push({
      touch: b,
      person: {
        kind: 'buyer',
        id: b.visitor_id,
        label: 'Buyer',
        at: b.at,
        source: b.src || 'Direct',
        channel: b.chan || 'direct',
        landing: b.landing,
        campaign: b.camp,
        session_id: b.session_id,
        revenue: Number(b.rev) || 0,
      },
    });
  }

  const postPlatforms = [...new Set(credited.map((c) => c.touch?.src ?? '').filter((s) => POST_PLATFORMS.includes(s)))];
  const finder: Record<string, FinderState> = {};
  for (const name of postPlatforms) finder[name] = await want(site, name);
  const match = matcher(await postsFor(site.id, postPlatforms));
  const postOf = (t: TouchRow | undefined): PostMatch | null =>
    t && POST_PLATFORMS.includes(t.src)
      ? match({ at: t.at, platform: t.src, host: t.host, path: t.path, landing: t.landing })
      : null;

  const people: Person[] = credited
    .map(({ person, touch }) => {
      const m = postOf(touch);
      return { ...person, post: m ? { ...postLine(m.post), confidence: m.confidence, why: m.why } : null };
    })
    .sort((a, b) => b.at - a.at);

  const totals = new Map<string, { source: string; channel: string; people: number; revenue: number }>();
  for (const p of people) {
    const row = totals.get(p.source) ?? { source: p.source, channel: p.channel, people: 0, revenue: 0 };
    row.people++;
    row.revenue += p.revenue;
    totals.set(p.source, row);
  }
  return {
    total: people.length,
    capped: people.length >= PEOPLE_CAP,
    people: people.slice(0, limit),
    platforms: [...totals.values()].sort((a, b) => b.people - a.people || b.revenue - a.revenue),
    identified_ever: everIdentified,
    finder,
  };
}

// one visit

async function postForVisit(site: Site, sessionId: string) {
  const [v] = await query<Pick<VisitRow, 'src' | 'host' | 'path' | 'landing' | 'at'>>(
    `SELECT any(source) AS src, any(referrer_host) AS host, any(referrer_path) AS path, anyHeavyIf(entry_path, entry_path != '') AS landing, toUnixTimestamp64Milli(min(ts)) AS at
     FROM ${EVENTS} WHERE site_id = {site:String} AND session_id = {id:String} HAVING count() > 0`,
    { site: site.id, id: sessionId },
  );
  if (!v || !POST_PLATFORMS.includes(v.src)) return { post: null };
  void want(site, v.src);
  const m = matcher(await postsFor(site.id, [v.src]))({
    at: v.at,
    platform: v.src,
    host: v.host,
    path: v.path,
    landing: v.landing,
  });
  return { post: m ? { ...postLine(m.post), confidence: m.confidence, why: m.why } : null };
}

// routes

export const attributionRoutes = new Hono<AppEnv>();

attributionRoutes.get('/:site/posts', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'Posts are not part of shared dashboards.');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  return c.json(await postsReport(site, p.from, p.to));
});

attributionRoutes.get('/:site/onboarded', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'People are not part of shared dashboards.');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  return c.json(await peopleReport(site, p.from, p.to, Math.min(Math.max(Number(q.limit) || 100, 1), 200)));
});

attributionRoutes.get('/:site/visit-post', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'Posts are not part of shared dashboards.');
  return c.json(await postForVisit(site, (c.req.query('session') ?? '').slice(0, 64)));
});

addTools(({ tool, access: toolAccess }) => {
  tool(
    'get_posts',
    {
      title: 'Which posts sent visitors',
      description:
        'The exact posts (Reddit, Hacker News, Bluesky, Lobsters, Stack Overflow, and any visit whose address names its post) that sent visitors, with visits, sign-ups, revenue and how sure the match is: exact (the visit names the post), very_likely, likely or maybe. Each row says why.',
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      limit: z
        .number()
        .int()
        .min(1)
        .max(60)
        .optional()
        .describe('How many posts to return, most visits first (default 20)'),
    },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const r = await postsReport(site, p.from, p.to, a.limit ?? 20);
      return { ...toolArgs.periodInfo(p), ...r };
    },
  );
  tool(
    'get_people_attribution',
    {
      title: 'What brought each new person',
      description:
        'New people in the period (those the site identified with ranktape.identify, and buyers) with the platform, the post when known, the page they landed on and the revenue from them. Answers "where did my sign-ups and customers come from?" person by person.',
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('How many people to return, newest first (default 50)'),
    },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const r = await peopleReport(site, p.from, p.to, a.limit ?? 50);
      return { ...toolArgs.periodInfo(p), ...r };
    },
  );
});
