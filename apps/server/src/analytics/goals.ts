import { closestName, type Seen } from '@ranktape/shared';
import { FOUND_EVENTS } from '@ranktape/shared/src/found';
import { OPENED_PAGE } from './counted';
import { db, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { randomId } from '../lib/crypto';
import { globToRegex } from '../lib/http';
import type { Period } from '../api/period';
import { countedBefore, firstVisitAt, scope, type Filters } from '../api/stats';
import { NEW_SALE } from './money';

export interface Goal {
  id: string;
  site_id: string;
  name: string;
  kind: 'event' | 'page';
  match: string;
  value: number | null;
  /** who made it: a person's id, or FOUND_BY */
  created_by: string | null;
  created_at: number;
}

/** A goal nobody made: the tag saw the moment happen (found.ts). */
export const FOUND_BY = 'found';

export async function listGoals(siteId: string): Promise<Goal[]> {
  return await db.all<Goal>('SELECT * FROM goals WHERE site_id = ? ORDER BY created_at', siteId);
}

export async function getGoal(siteId: string, id: string): Promise<Goal | null> {
  return await db.get<Goal>('SELECT * FROM goals WHERE site_id = ? AND id = ?', siteId, id);
}

function check(input: { name?: string; kind?: string; match?: string; value?: number | null }) {
  const kind = input.kind === 'page' ? 'page' : 'event';
  const match = String(input.match || '')
    .trim()
    .slice(0, 200);
  if (!match)
    throw new Error(kind === 'page' ? 'Enter a page path, like /thank-you' : 'Enter the event name, like Signup');
  if (kind === 'page' && !match.startsWith('/')) throw new Error('Page paths start with /');
  const value =
    input.value === null || input.value === undefined || (input.value as unknown) === '' ? null : Number(input.value);
  if (value !== null && (!isFinite(value) || value < 0 || value > 1_000_000))
    throw new Error('Value must be a positive number');
  return {
    kind,
    match,
    value,
    name: String(input.name || match)
      .trim()
      .slice(0, 80),
  };
}

export async function createGoal(
  site: Site,
  input: { name?: string; kind?: string; match?: string; value?: number | null },
  by: string | null = null,
): Promise<Goal> {
  const g = check(input);
  if ((await listGoals(site.id)).length >= 50) throw new Error('You can have up to 50 goals per site.');
  const id = randomId(10);
  await db.run(
    'INSERT INTO goals (id, site_id, name, kind, match, value, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    g.name,
    g.kind,
    g.match,
    g.value,
    by,
    Date.now(),
  );
  return (await getGoal(site.id, id))!;
}

export async function updateGoal(
  siteId: string,
  id: string,
  input: { name?: string; kind?: string; match?: string; value?: number | null },
): Promise<Goal> {
  const cur = await getGoal(siteId, id);
  if (!cur) throw new Error('Goal not found');
  const g = check({ ...cur, ...input });
  await db.run(
    'UPDATE goals SET name = ?, kind = ?, match = ?, value = ? WHERE id = ?',
    g.name,
    g.kind,
    g.match,
    g.value,
    id,
  );
  return (await getGoal(siteId, id))!;
}

export async function deleteGoal(siteId: string, id: string): Promise<void> {
  await db.run('DELETE FROM goals WHERE site_id = ? AND id = ?', siteId, id);
}

/** SQL condition for a goal (with its own parameter names). */
export function goalCondition(g: Pick<Goal, 'kind' | 'match'>, p: string, params: Record<string, unknown>): string {
  if (g.kind === 'page') {
    params[p] = globToRegex(g.match);
    return `(type = 'pageview' AND match(path, {${p}:String}))`;
  }
  params[p] = g.match;
  return `(type IN ('event', 'revenue') AND name = {${p}:String})`;
}

/** Event-name goals with a value: used to give sites without payments a "value" number. */
export async function valuedEventGoals(siteId: string): Promise<Array<{ name: string; value: number }>> {
  return (await listGoals(siteId))
    .filter((g) => g.kind === 'event' && g.value)
    .map((g) => ({ name: g.match, value: g.value! }));
}

export interface GoalStat extends GoalHealth {
  id: string;
  name: string;
  kind: string;
  match: string;
  value: number | null;
  completions: number;
  visitors: number;
  conversion_rate: number;
  total_value: number;
  revenue: number;
  top_channel: string;
  /** it made itself, from something the tag saw (found.ts) */
  found?: true;
  /**
   * when asked to compare: how often it happened in the days these are held against (period.ts); null when
   * they weren't all counted
   */
  before?: number | null;
}

/** Is the goal working? Said on the Goals page, to the owner's AI, and by a goal's alert. */
interface GoalHealth {
  /** the last time it happened, within 90 days (ms), or null */
  last_at: number | null;
  /** it happened every day and stopped in the last day, while visitors kept coming: something on the way broke */
  stopped: { last_week: number } | null;
  /** never happened in 90 days: the real event or page it was probably meant to be ("sinnup" → "signup") */
  hint: Seen | null;
}

/** Event names that really happened in the last 90 days, most frequent first. */
export async function seenEvents(site: Site): Promise<Seen[]> {
  const rows = await query<{ name: string; n: number }>(
    `SELECT name, count() AS n FROM ${EVENTS}
     WHERE site_id = {site:String} AND type IN ('event', 'revenue') AND ts > now() - INTERVAL 90 DAY AND name != ''
     GROUP BY name ORDER BY n DESC LIMIT 300`,
    { site: site.id },
  );
  return rows.map((r) => ({ name: r.name, count: Number(r.n) }));
}

/** Pages people really opened in the last 90 days, most visited first. */
export async function seenPages(site: Site): Promise<Seen[]> {
  const rows = await query<{ p: string; n: number }>(
    `SELECT path AS p, count() AS n FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'pageview' AND status < 400 AND ts > now() - INTERVAL 90 DAY
     GROUP BY path ORDER BY n DESC LIMIT 500`,
    { site: site.id },
  );
  return rows.map((r) => ({ name: r.p, count: Number(r.n) }));
}

/**
 * One look at 90 days for every goal: when it last happened, whether it just stopped, and for one that never
 * did, what was meant.
 */
export async function goalHealth(
  site: Site,
  goals: Array<Pick<Goal, 'id' | 'kind' | 'match'>>,
): Promise<Map<string, GoalHealth>> {
  const out = new Map<string, GoalHealth>();
  if (!goals.length) return out;
  const params: Record<string, unknown> = { site: site.id };
  const cols = goals.map((g, i) => {
    const c = goalCondition(g, `h${i}`, params);
    return [
      `toUnixTimestamp64Milli(maxIf(ts, ${c})) AS l${i}`,
      `countIf(${c} AND ts > now() - INTERVAL 1 DAY) AS d${i}`,
      `countIf(${c} AND ts > now() - INTERVAL 8 DAY AND ts <= now() - INTERVAL 7 DAY) AS w${i}`,
      `countIf(${c} AND ts > now() - INTERVAL 15 DAY AND ts <= now() - INTERVAL 14 DAY) AS x${i}`,
    ].join(', ');
  });
  const [r = {}] = await query<Record<string, number>>(
    `SELECT uniqIf(visitor_id, type = 'pageview' AND ts > now() - INTERVAL 1 DAY) AS v, ${cols.join(', ')}
     FROM ${EVENTS} WHERE site_id = {site:String} AND ts > now() - INTERVAL 90 DAY`,
    params,
  );
  const num = (k: string) => Number(r[k] ?? 0) || 0;
  const never = goals.filter((_, i) => !num(`l${i}`));
  const [events, pages] = await Promise.all([
    never.some((g) => g.kind === 'event') ? seenEvents(site) : Promise.resolve([]),
    never.some((g) => g.kind === 'page' && !g.match.includes('*')) ? seenPages(site) : Promise.resolve([]),
  ]);
  goals.forEach((g, i) => {
    const last = num(`l${i}`);
    const [today, weekAgo, twoWeeksAgo] = [num(`d${i}`), num(`w${i}`), num(`x${i}`)];
    // The same day of the week, twice in a row, had it at least three times: an empty day now isn't chance.
    const stopped = last && !today && weekAgo >= 3 && twoWeeksAgo >= 3 && num('v') > 0 ? { last_week: weekAgo } : null;
    const hint = last
      ? null
      : g.kind === 'event'
        ? closestName(g.match, events)
        : g.match.includes('*')
          ? null
          : closestName(g.match, pages);
    out.set(g.id, { last_at: last || null, stopped, hint });
  });
  return out;
}

/**
 * What a new or changed goal will see: has it ever happened, and if not, the real name it was probably meant
 * to be.
 */
export async function checkGoal(
  site: Site,
  g: Pick<Goal, 'id' | 'kind' | 'match'>,
): Promise<{ seen: boolean; nearest: Seen | null; note?: string }> {
  const h = (await goalHealth(site, [g])).get(g.id)!;
  if (h.last_at) return { seen: true, nearest: null };
  const what = g.kind === 'event' ? `done "${g.match}"` : `opened ${g.match}`;
  return {
    seen: false,
    nearest: h.hint,
    note: h.hint
      ? `Nobody has ${what} in the last 90 days. The closest real ${g.kind === 'event' ? 'event' : 'page'} is "${h.hint.name}" (${h.hint.count} times): if that's what was meant, change the goal to it.`
      : `Nobody has ${what} in the last 90 days. It starts counting the moment the site ${g.kind === 'event' ? `sends it: window.ranktape?.('${g.match}') right after it happens, or data-ranktape-event="${g.match}" on the button` : 'gets a visit there'}.`,
  };
}

export async function goalStats(
  site: Site,
  p: Period,
  f: Filters,
  o: { compare?: boolean } = {},
): Promise<{ visitors: number; goals: GoalStat[] }> {
  const goals = await listGoals(site.id);
  const { where, params } = await scope(site, p.from, p.to, f);
  const [tot] = await query<{ visitors: number }>(
    `SELECT uniqIf(visitor_id, ${OPENED_PAGE}) AS visitors FROM ${EVENTS} WHERE ${where}`,
    params,
  );
  const visitors = tot?.visitors ?? 0;
  if (!goals.length) return { visitors, goals: [] };
  // People follow the one rule (counted.ts): someone who did a goal counts when they opened a page in these
  // dates, as at the top of the dashboard. A signup from a tab left open since yesterday is still a
  // completion.
  const seen = `SELECT visitor_id FROM ${EVENTS} WHERE ${where} AND ${OPENED_PAGE}`;
  const parts = goals.map((g, i) => {
    const cond = goalCondition(g, `g${i}`, params);
    return `SELECT '${g.id}' AS id, count() AS completions, uniqIf(visitor_id, visitor_id IN (${seen})) AS visitors, round(sum(revenue), 2) AS revenue,
              topK(1)(channel)[1] AS top_channel
            FROM ${EVENTS} WHERE ${where} AND ${cond}`;
  });
  const [rows, health, before] = await Promise.all([
    query<{ id: string; completions: number; visitors: number; revenue: number; top_channel: string }>(
      parts.join(' UNION ALL '),
      params,
    ),
    goalHealth(site, goals),
    o.compare ? doneBefore(site, p, f, goals) : undefined,
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    visitors,
    goals: goals.map((g) => {
      const r = byId.get(g.id) ?? { completions: 0, visitors: 0, revenue: 0, top_channel: '' };
      return {
        id: g.id,
        name: g.name,
        kind: g.kind,
        match: g.match,
        value: g.value,
        completions: r.completions,
        visitors: r.visitors,
        conversion_rate: visitors ? Math.round((r.visitors / visitors) * 1000) / 10 : 0,
        total_value: Math.round(((g.value ?? 0) * r.completions + r.revenue) * 100) / 100,
        revenue: r.revenue,
        top_channel: r.top_channel,
        ...(g.created_by === FOUND_BY ? { found: true as const } : {}),
        ...(before === undefined ? {} : { before: before && (before.get(g.id) ?? 0) }),
        ...(health.get(g.id) ?? { last_at: null, stopped: null, hint: null }),
      };
    }),
  };
}

/**
 * How often each goal happened in the days a period is held against. null: nobody was counting for all of
 * them.
 */
async function doneBefore(site: Site, p: Period, f: Filters, goals: Goal[]): Promise<Map<string, number> | null> {
  if (!countedBefore(await firstVisitAt(site), p)) return null;
  const { where, params } = await scope(site, p.prevFrom, p.prevTo, f);
  const rows = await query<{ id: string; n: number }>(
    goals
      .map(
        (g, i) =>
          `SELECT '${g.id}' AS id, count() AS n FROM ${EVENTS} WHERE ${where} AND ${goalCondition(g, `g${i}`, params)}`,
      )
      .join(' UNION ALL '),
    params,
  );
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** Pages that look like the end of something (thank you, success, welcome…): where people land after doing it. */
const FINISH = '(?i)(thank|success|welcome|confirm|complete|done|receipt|order-?received|signed-?up|verified|onboard)';

/** Events and finish-line pages seen recently that aren't goals yet: one tap makes one a goal. */
export async function suggestGoals(
  site: Site,
): Promise<Array<{ name: string; count: number; kind: 'event' | 'page' }>> {
  const goals = await listGoals(site.id);
  const has = (kind: string, match: string) => goals.some((g) => g.kind === kind && g.match === match);
  const [events, pages] = await Promise.all([
    query<{ name: string; n: number }>(
      `SELECT name, count() AS n FROM ${EVENTS}
       WHERE site_id = {site:String} AND (type = 'event' OR (${NEW_SALE})) AND ts > now() - INTERVAL 30 DAY AND name != ''
         AND name NOT LIKE 'Outbound Link%' AND name != {login:String}
       GROUP BY name ORDER BY n DESC LIMIT 20`,
      { site: site.id, login: FOUND_EVENTS.login },
    ),
    query<{ p: string; n: number }>(
      `SELECT path AS p, uniq(visitor_id) AS n FROM ${EVENTS}
       WHERE site_id = {site:String} AND type = 'pageview' AND ts > now() - INTERVAL 30 DAY AND match(path, {finish:String})
       GROUP BY path ORDER BY n DESC LIMIT 5`,
      { site: site.id, finish: FINISH },
    ),
  ]);
  return [
    ...events
      .filter((r) => !has('event', r.name))
      .map((r) => ({ name: r.name, count: Number(r.n), kind: 'event' as const })),
    ...pages.filter((r) => !has('page', r.p)).map((r) => ({ name: r.p, count: Number(r.n), kind: 'page' as const })),
  ];
}
