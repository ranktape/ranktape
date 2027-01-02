import type { Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { valuedEventGoals } from '../analytics/goals';
import { NET_REVENUE } from '../analytics/money';

/**
 * "Estimated value" of a visitor who is on the site right now, learned from the site's own last 30 days.
 * Explainable on purpose:
 *
 *   value = revenue-per-visit for visits at the same stage (left after 1 page / exploring / reached a money page)
 *           × how this traffic channel performs compared with the average  (capped at one average order)
 *
 * Money pages are found automatically: pages whose visits convert at least twice as often as average. Revenue
 * includes payments plus the value of goals the owner gave a value to.
 */
interface ValueModel {
  at: number;
  sessions: number;
  revenue: number;
  /** average order value */
  aov: number;
  /** revenue per visit, overall */
  rps: number;
  byChannel: Record<string, number>;
  stage: { bounce: number; explore: number; money: number };
  moneyPages: string[];
}

const EMPTY: ValueModel = {
  at: 0,
  sessions: 0,
  revenue: 0,
  aov: 0,
  rps: 0,
  byChannel: {},
  stage: { bounce: 0, explore: 0, money: 0 },
  moneyPages: [],
};
const REFRESH_MS = 10 * 60_000;
/** visits needed before a channel/stage gets its own number (pulls small samples toward average) */
const PRIOR = 30;

const models = new Map<string, ValueModel>();
const loading = new Set<string>();

function revenueExpr(goals: Array<{ name: string; value: number }>, params: Record<string, unknown>): string {
  if (!goals.length) return NET_REVENUE;
  params.gNames = goals.map((g) => g.name);
  params.gValues = goals.map((g) => g.value);
  return `${NET_REVENUE} + sumIf(transform(name, {gNames:Array(String)}, {gValues:Array(Float64)}, 0), type = 'event')`;
}

async function buildModel(site: Site): Promise<ValueModel> {
  const params: Record<string, unknown> = { site: site.id };
  const rev = revenueExpr(await valuedEventGoals(site.id), params);
  const base = `SELECT session_id, any(channel) AS ch, countIf(type = 'pageview') AS pv, ${rev} AS rev,
                       groupUniqArrayIf(50)(path, type = 'pageview') AS paths
                FROM ${EVENTS} WHERE site_id = {site:String} AND ts > now() - INTERVAL 30 DAY
                GROUP BY session_id HAVING pv > 0`;
  const [overall] = await query<{ sessions: number; converted: number; revenue: number; orders: number }>(
    `SELECT count() AS sessions, countIf(rev > 0) AS converted, sum(rev) AS revenue, countIf(rev > 0) AS orders FROM (${base})`,
    params,
  );
  if (!overall || overall.sessions < 50 || overall.revenue <= 0)
    return { ...EMPTY, at: Date.now(), sessions: overall?.sessions ?? 0 };
  const baseRate = overall.converted / overall.sessions;
  const pages = await query<{ path: string; sessions: number; converted: number }>(
    `SELECT path, count() AS sessions, countIf(rev > 0) AS converted FROM (${base}) ARRAY JOIN paths AS path
     GROUP BY path HAVING sessions >= 30 ORDER BY converted DESC LIMIT 200`,
    params,
  );
  const moneyPages = pages
    .filter((p) => p.converted >= 3 && p.converted / p.sessions >= 2 * baseRate)
    .map((p) => p.path)
    .slice(0, 30);
  params.money = moneyPages;
  const groups = await query<{ ch: string; stage: string; sessions: number; revenue: number }>(
    `SELECT ch, multiIf(hasAny(paths, {money:Array(String)}), 'money', pv >= 2, 'explore', 'bounce') AS stage,
            count() AS sessions, sum(rev) AS revenue
     FROM (${base}) GROUP BY ch, stage`,
    params,
  );
  const rps = overall.revenue / overall.sessions;
  const smooth = (rev: number, n: number) => (rev + PRIOR * rps) / (n + PRIOR);
  const byChannel: Record<string, number> = {};
  const chTotals = new Map<string, { s: number; r: number }>();
  const stTotals = { bounce: { s: 0, r: 0 }, explore: { s: 0, r: 0 }, money: { s: 0, r: 0 } } as Record<
    string,
    { s: number; r: number }
  >;
  for (const g of groups) {
    const c = chTotals.get(g.ch) ?? { s: 0, r: 0 };
    c.s += g.sessions;
    c.r += g.revenue;
    chTotals.set(g.ch, c);
    const st = stTotals[g.stage]!;
    st.s += g.sessions;
    st.r += g.revenue;
  }
  for (const [ch, t] of chTotals) byChannel[ch] = smooth(t.r, t.s);
  return {
    at: Date.now(),
    sessions: overall.sessions,
    revenue: overall.revenue,
    aov: overall.orders ? overall.revenue / overall.orders : 0,
    rps,
    byChannel,
    stage: {
      bounce: smooth(stTotals.bounce!.r, stTotals.bounce!.s),
      explore: smooth(stTotals.explore!.r, stTotals.explore!.s),
      money: smooth(stTotals.money!.r, stTotals.money!.s),
    },
    moneyPages,
  };
}

/** The cached model (refreshed in the background every 10 minutes). Never blocks. */
export function valueModel(site: Site): ValueModel {
  const m = models.get(site.id);
  if ((!m || Date.now() - m.at > REFRESH_MS) && !loading.has(site.id)) {
    loading.add(site.id);
    buildModel(site)
      .then((x) => models.set(site.id, x))
      .catch((e) => {
        console.error('[value]', site.domain, (e as Error).message);
        models.set(site.id, { ...EMPTY, at: Date.now() });
      })
      .finally(() => loading.delete(site.id));
  }
  return m ?? EMPTY;
}

/** The model if one is ready, never starting a build: for a visit to a site nobody is watching live. */
export function readyModel(site: Site): ValueModel {
  return models.get(site.id) ?? EMPTY;
}

/** Whether a site's model is being worked out now (tests). */
export const modelLoading = (siteId: string): boolean => loading.has(siteId);

interface ValueInput {
  channel: string;
  pageviews: number;
  moneyPage: boolean;
  revenue: number;
}

export function estimateValue(m: ValueModel, v: ValueInput): number {
  if (v.revenue > 0) return round2(v.revenue);
  if (!m.rps || !m.aov) return 0;
  const stage = v.moneyPage ? m.stage.money : v.pageviews >= 2 ? m.stage.explore : m.stage.bounce;
  const lift = Math.min(4, Math.max(0.25, (m.byChannel[v.channel] ?? m.rps) / m.rps));
  return round2(Math.min(m.aov, stage * lift));
}

/** Plain-English explanation (for tooltips and the MCP tools). */
export function explainValue(m: ValueModel): string {
  if (!m.rps) return 'Not enough sales or valued goals in the last 30 days to estimate value yet.';
  return `Based on your last 30 days (${m.sessions.toLocaleString('en-US')} visits): visits that reach a money page (${m.moneyPages.slice(0, 3).join(', ') || 'none found yet'}) are worth ${round2(m.stage.money)} on average, exploring visits ${round2(m.stage.explore)}, one-page visits ${round2(m.stage.bounce)}; adjusted by how each channel converts and capped at one average order (${round2(m.aov)}).`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
