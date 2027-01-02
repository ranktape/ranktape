import { db, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { randomId } from '../lib/crypto';
import { globToRegex } from '../lib/http';
import type { Period } from '../api/period';
import { SESSION_DIMS, scope, type Filters, type SessionDim } from '../api/stats';
import { isMoment, MOMENT_WORDS, momentCondition } from './found';
import { getGoal, goalCondition, listGoals } from './goals';
import { PERSON, withKnown } from './person';

/**
 * Funnels: "of the people who did step 1, how many then did step 2, 3…", with the time between steps, a
 * breakdown by any dimension, and, for each drop, where people went instead. Steps are pages (globs like
 * /blog/*), events, saved goals, or moments we know by themselves (found.ts): came, signup, checkout, paid.
 * Window: one visit, or N days.
 */
export interface FunnelStep {
  kind: 'page' | 'event' | 'goal' | 'moment';
  match: string;
  label?: string;
}

export type FunnelWindow = 'session' | '1d' | '7d' | '30d';

interface SavedFunnel {
  id: string;
  site_id: string;
  name: string;
  steps: FunnelStep[];
  window: FunnelWindow;
  created_at: number;
}

export function cleanSteps(raw: unknown): FunnelStep[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 8) throw new Error('A funnel needs 2 to 8 steps.');
  return raw.map((s, i) => {
    const kind = (s as FunnelStep)?.kind;
    const match = String((s as FunnelStep)?.match ?? '')
      .trim()
      .slice(0, 200);
    if (!['page', 'event', 'goal', 'moment'].includes(kind) || !match)
      throw new Error(`Step ${i + 1} needs a page, event or goal.`);
    if (kind === 'moment' && !isMoment(match))
      throw new Error(`Step ${i + 1}: a moment is came, signup, checkout or paid.`);
    if (kind === 'page' && !match.startsWith('/')) throw new Error(`Step ${i + 1}: page paths start with /`);
    return { kind, match, label: String((s as FunnelStep).label ?? '').slice(0, 60) || undefined };
  });
}

function windowMs(w: FunnelWindow): number {
  return w === '1d' ? 86_400_000 : w === '7d' ? 7 * 86_400_000 : w === '30d' ? 30 * 86_400_000 : 2 * 86_400_000;
}

async function stepCondition(site: Site, s: FunnelStep, i: number, params: Record<string, unknown>): Promise<string> {
  if (s.kind === 'goal') {
    const g = await getGoal(site.id, s.match);
    if (!g) throw new Error(`Goal ${s.match} not found`);
    return goalCondition(g, `s${i}`, params);
  }
  if (s.kind === 'moment' && isMoment(s.match))
    return momentCondition(s.match, await listGoals(site.id), `s${i}`, params);
  if (s.kind === 'page') {
    params[`s${i}`] = globToRegex(s.match);
    return `(type = 'pageview' AND match(path, {s${i}:String}))`;
  }
  params[`s${i}`] = s.match;
  return `(type IN ('event', 'revenue') AND name = {s${i}:String})`;
}

/** SQL that computes, per visit/visitor, the time each step was first reached in order (0 = not reached). */
async function stepTimes(
  site: Site,
  p: Period,
  f: Filters,
  steps: FunnelStep[],
  w: FunnelWindow,
  dim: SessionDim | null,
  extraCols = '',
) {
  const { where, params } = await scope(site, p.from, p.to, f);
  const conds = await Promise.all(steps.map(async (s, i) => await stepCondition(site, s, i, params)));
  params.win = windowMs(w);
  // Over more than one visit it is the person who counts, before their sign-up and after it (person.ts).
  const [key, who] =
    w === 'session'
      ? ['session_id', '']
      : [
          PERSON,
          withKnown("site_id = {site:String} AND ts >= {from:DateTime64(3, 'UTC')} AND ts < {to:DateTime64(3, 'UTC')}"),
        ];
  const n = steps.length;
  const inner = `SELECT ${key} AS k, ${dim ?? "''"} AS dv0, toUnixTimestamp64Milli(ts) AS ms, path AS pth, type AS tp,
                 ${conds.map((c, i) => `${c} AS c${i + 1}`).join(', ')}
                 FROM ${EVENTS} ${who} WHERE ${where} AND (${conds.join(' OR ')}${extraCols ? " OR type = 'pageview'" : ''})`;
  const arrays = steps
    .slice(1)
    .map((_, j) => `arraySort(groupArrayIf(500)(ms, c${j + 2})) AS a${j + 2}`)
    .join(', ');
  const grouped = `SELECT k, any(dv0) AS dv, minIf(ms, c1) AS t1, ${arrays}${extraCols ? `, ${extraCols}` : ''}
                   FROM (${inner}) GROUP BY k HAVING countIf(c1) > 0`;
  const times = Array.from({ length: n - 1 }, (_, j) => {
    const i = j + 2;
    return `if(t${i - 1} > 0, arrayFirst(x -> x >= t${i - 1} AND x - t1 <= {win:UInt64}, a${i}), 0) AS t${i}`;
  }).join(', ');
  return { sql: `SELECT k, dv, t1, ${times}${extraCols ? ', pvs' : ''} FROM (${grouped})`, params };
}

interface FunnelResult {
  window: FunnelWindow;
  steps: Array<{
    label: string;
    kind: string;
    match: string;
    count: number;
    pct_of_start: number;
    pct_of_previous: number;
    dropped: number;
    median_seconds: number | null;
  }>;
  breakdown?: Array<{ name: string; counts: number[]; conversion: number }>;
}

export async function runFunnel(
  site: Site,
  p: Period,
  f: Filters,
  steps: FunnelStep[],
  w: FunnelWindow = 'session',
  breakdownBy?: string,
): Promise<FunnelResult> {
  const dim =
    breakdownBy && (SESSION_DIMS as readonly string[]).includes(breakdownBy) ? (breakdownBy as SessionDim) : null;
  const n = steps.length;
  const { sql, params } = await stepTimes(site, p, f, steps, w, dim);
  const counts = Array.from({ length: n }, (_, i) =>
    i === 0 ? 'count() AS n1' : `countIf(t${i + 1} > 0) AS n${i + 1}`,
  ).join(', ');
  const medians = Array.from(
    { length: n - 1 },
    (_, j) => `quantileExactIf(0.5)(t${j + 2} - t${j + 1}, t${j + 2} > 0) AS m${j + 2}`,
  ).join(', ');
  const [total] = await query<Record<string, number>>(`SELECT ${counts}, ${medians} FROM (${sql})`, params);
  const c = Array.from({ length: n }, (_, i) => Number(total?.[`n${i + 1}`] ?? 0));
  const result: FunnelResult = {
    window: w,
    steps: await Promise.all(
      steps.map(async (s, i) => ({
        label:
          s.label ||
          (s.kind === 'goal'
            ? ((await getGoal(site.id, s.match))?.name ?? s.match)
            : s.kind === 'moment' && isMoment(s.match)
              ? MOMENT_WORDS[s.match]
              : s.match),
        kind: s.kind,
        match: s.match,
        count: c[i]!,
        pct_of_start: c[0] ? Math.round((c[i]! / c[0]) * 1000) / 10 : 0,
        pct_of_previous: i === 0 ? 100 : c[i - 1] ? Math.round((c[i]! / c[i - 1]!) * 1000) / 10 : 0,
        dropped: i === 0 ? 0 : c[i - 1]! - c[i]!,
        median_seconds: i === 0 || !c[i] ? null : Math.round(Number(total?.[`m${i + 1}`] ?? 0) / 1000),
      })),
    ),
  };
  if (dim) {
    const rows = await query<Record<string, number | string>>(
      `SELECT dv AS name, ${counts} FROM (${sql}) GROUP BY dv ORDER BY n1 DESC LIMIT 12`,
      params,
    );
    result.breakdown = rows.map((r) => {
      const cs = Array.from({ length: n }, (_, i) => Number(r[`n${i + 1}`] ?? 0));
      return { name: String(r.name), counts: cs, conversion: cs[0] ? Math.round((cs[n - 1]! / cs[0]) * 1000) / 10 : 0 };
    });
  }
  return result;
}

/** People who reached step `at` (1-based) but not the next one: where did they go instead? */
export async function funnelDropoff(
  site: Site,
  p: Period,
  f: Filters,
  steps: FunnelStep[],
  w: FunnelWindow,
  at: number,
) {
  if (at < 1 || at >= steps.length) throw new Error('Pick a step that has a next step');
  const { sql, params } = await stepTimes(
    site,
    p,
    f,
    steps,
    w,
    null,
    `arraySort(x -> x.1, groupArrayIf(300)((ms, pth), tp = 'pageview')) AS pvs`,
  );
  const rows = await query<{ next: string; people: number }>(
    `SELECT if(nxt.1 = 0, '(left the site)', nxt.2) AS next, count() AS people
     FROM (SELECT t${at}, arrayFirst(x -> x.1 > t${at}, pvs) AS nxt FROM (${sql}) WHERE t${at} > 0 AND t${at + 1} = 0)
     GROUP BY next ORDER BY people DESC LIMIT 12`,
    params,
  );
  const total = rows.reduce((a, r) => a + r.people, 0);
  return {
    step: at,
    total,
    next: rows.map((r) => ({ ...r, pct: total ? Math.round((r.people / total) * 1000) / 10 : 0 })),
  };
}

// saved funnels
export async function listFunnels(siteId: string): Promise<SavedFunnel[]> {
  return (
    await db.all<SavedFunnel & { steps: string }>('SELECT * FROM funnels WHERE site_id = ? ORDER BY created_at', siteId)
  ).map((r) => ({ ...r, steps: JSON.parse(r.steps as unknown as string) }));
}

export async function saveFunnel(
  site: Site,
  input: { name?: string; steps: unknown; window?: FunnelWindow },
  by: string | null = null,
): Promise<SavedFunnel> {
  const steps = cleanSteps(input.steps);
  const w: FunnelWindow = ['session', '1d', '7d', '30d'].includes(input.window as string) ? input.window! : 'session';
  const id = randomId(10);
  await db.run(
    'INSERT INTO funnels (id, site_id, name, steps, "window", created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    String(input.name || steps.map((s) => s.label || s.match).join(' → ')).slice(0, 80),
    JSON.stringify(steps),
    w,
    by,
    Date.now(),
  );
  return (await listFunnels(site.id)).find((x) => x.id === id)!;
}

export async function deleteFunnel(siteId: string, id: string): Promise<void> {
  await db.run('DELETE FROM funnels WHERE site_id = ? AND id = ?', siteId, id);
}
