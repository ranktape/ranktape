import {
  DIAL_POSITIONS,
  MIN_MOVES,
  crossed,
  dialCurve,
  dialScore,
  guess,
  movesOf,
  rangeFor,
  rangeOf,
  withRange,
  type DialScore,
  type Ranges,
  type SearchStretch,
} from '@ranktape/shared';
import { movedUp, stepOf, type StepId } from '../analytics/standing';
import type { Site } from '../db/app';
import { GSC, query } from '../db/clickhouse';
import { FINAL_READ, addDays } from './fresh';
import { normalizePage, valuePerVisit } from './gsc';

const STRETCH = 28;
const STRETCHES = 13;
/** The site's curve, ranges and score change slowly: kept six hours, for the most recent sites asked. */
const KEEP_MS = 6 * 3_600_000;
const KEEP_SITES = 2_000;

interface Model {
  to: string;
  at: number;
  curve: Array<number | null>;
  ranges: Ranges;
  score: DialScore | null;
  moves: number;
  up: Record<StepId, { of: number; up: number }>;
}
const models = new Map<string, Model>();

export interface Spot {
  position: number;
  /**
   * clicks in 28 days. null for a move between page one and page two when the site has too few of its own to
   * learn from: the click rate alone misses those by about half, so no number is better than that one.
   */
  clicks: number | null;
  /** likely range (8 in 10), null when this site has too few moves like this one to say */
  lo: number | null;
  hi: number | null;
  revenue: number | null;
  revenueLo: number | null;
  revenueHi: number | null;
}

export type WhatIf =
  | { available: false; why: string }
  | {
      available: true;
      query: string;
      page: string;
      /** the last 28 final days */
      now: { position: number; clicks: number; impressions: number };
      spots: Spot[];
      /** the site's own click rate at each position, % (null where it was never shown enough) */
      curve: Array<{ position: number; ctr: number | null }>;
      score: DialScore | null;
      moves: number;
      /**
       * of the site's own searches on the same part of the road, how many stood on a better one four weeks
       * later
       */
      up: { of: number; up: number };
      minMoves: number;
      currency: string;
      window: { from: string; to: string };
    };

async function lastFinalDay(site: Site): Promise<string | null> {
  const [last] = await query<{ d: string }>(
    `SELECT toString(max(date)) AS d FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  return last?.d && last.d !== '1970-01-01' ? last.d : null;
}

async function modelFor(site: Site, to: string): Promise<Model> {
  const kept = models.get(site.id);
  if (kept && kept.to === to && Date.now() - kept.at < KEEP_MS) return kept;
  const from = addDays(to, -(STRETCH * STRETCHES - 1));
  const rows = await query<{ query: string; page: string; w: number; clk: number; imp: number; pos: number }>(
    `SELECT query, page, intDiv(dateDiff('day', date, {to:Date}), ${STRETCH}) AS w, sum(clicks) AS clk, sum(impressions) AS imp,
            sum(position * impressions) / greatest(sum(impressions), 1) AS pos
     FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}
     GROUP BY query, page, w HAVING sum(impressions) >= 10 ORDER BY sum(impressions) DESC LIMIT 100000`,
    { site: site.id, from, to },
  );
  const stretches: SearchStretch[] = rows.map((r) => ({
    key: `${r.query}\u0000${r.page}`,
    w: Number(r.w),
    clicks: Number(r.clk),
    impressions: Number(r.imp),
    position: Number(r.pos),
  }));
  const curve = dialCurve(stretches);
  const moves = movesOf(stretches);
  const model: Model = {
    to,
    at: Date.now(),
    curve,
    ranges: rangeOf(curve, moves),
    score: dialScore(stretches),
    moves: moves.length,
    up: movedUp(stretches),
  };
  if (models.size >= KEEP_SITES) models.delete(models.keys().next().value!);
  models.set(site.id, model);
  return model;
}

const round = (n: number) => Math.round(n);
const cents = (n: number) => Math.round(n * 100) / 100;

export async function whatIf(site: Site, search: string, pageAsked: string): Promise<WhatIf> {
  const to = await lastFinalDay(site);
  if (!to) return { available: false, why: 'No Search Console days yet.' };
  // A page as the Google screen gives it ("example.com/pricing"), a full address, or a path.
  const page = normalizePage(
    /^https?:\/\//.test(pageAsked)
      ? pageAsked
      : pageAsked.startsWith('/')
        ? `https://${site.domain}${pageAsked}`
        : `https://${pageAsked}`,
  );
  const from = addDays(to, -(STRETCH - 1));
  const [model, [now], money] = await Promise.all([
    modelFor(site, to),
    query<{ clk: number; imp: number; pos: number }>(
      `SELECT sum(clicks) AS clk, sum(impressions) AS imp, sum(position * impressions) / greatest(sum(impressions), 1) AS pos
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = {q:String} AND page = {page:String} AND date >= {from:Date} AND date <= {to:Date} AND ${FINAL_READ}`,
      { site: site.id, q: search, page, from, to },
    ),
    valuePerVisit(site, from, to),
  ]);
  const imp = Number(now?.imp ?? 0);
  if (imp < 10) return { available: false, why: 'This search was shown fewer than 10 times in the last 28 days.' };
  const p0 = Number(now!.pos);
  const c0 = Number(now!.clk);
  const v = money.get(page);
  // Money per visit only where the page had five visits from Google to measure it on.
  const perVisit = v && v.visits >= 5 ? v.revenue / v.visits : null;
  const spots: Spot[] = [];
  for (let p = 1; p <= DIAL_POSITIONS; p++) {
    const g = guess(model.curve, p0, c0, imp, p);
    if (g == null) continue;
    const r = rangeFor(model.ranges, model.curve, p0, p);
    const b = r ? withRange(g, r) : null;
    const clicks = b ? b.mid : crossed(p0, p) ? null : g;
    spots.push({
      position: p,
      clicks: clicks === null ? null : round(clicks),
      lo: b ? round(b.lo) : null,
      hi: b ? round(b.hi) : null,
      revenue: perVisit !== null && clicks !== null ? cents(clicks * perVisit) : null,
      revenueLo: perVisit !== null && b ? cents(b.lo * perVisit) : null,
      revenueHi: perVisit !== null && b ? cents(b.hi * perVisit) : null,
    });
  }
  // Kinds of move are learned apart, so two neighbouring spots can come out the wrong way round: a better
  // spot never shows fewer clicks than a worse one.
  for (let k = spots.length - 2; k >= 0; k--) {
    const better = spots[k]!;
    const worse = spots[k + 1]!;
    if (better.clicks === null || worse.clicks === null) continue;
    better.clicks = Math.max(better.clicks, worse.clicks);
    if (better.lo !== null && worse.lo !== null) better.lo = Math.max(better.lo, worse.lo);
    if (better.hi !== null && worse.hi !== null) better.hi = Math.max(better.hi, worse.hi, better.clicks);
    if (better.revenue !== null && worse.revenue !== null) better.revenue = Math.max(better.revenue, worse.revenue);
    if (better.revenueLo !== null && worse.revenueLo !== null)
      better.revenueLo = Math.max(better.revenueLo, worse.revenueLo);
    if (better.revenueHi !== null && worse.revenueHi !== null)
      better.revenueHi = Math.max(better.revenueHi, worse.revenueHi);
  }
  return {
    available: true,
    query: search,
    page,
    now: { position: Math.round(p0 * 10) / 10, clicks: c0, impressions: imp },
    spots,
    curve: model.curve.slice(1).map((c, i) => ({ position: i + 1, ctr: c == null ? null : Math.round(c * 1000) / 10 })),
    score: model.score,
    moves: model.moves,
    up: model.up[stepOf(p0)],
    minMoves: MIN_MOVES,
    currency: site.currency,
    window: { from, to },
  };
}
