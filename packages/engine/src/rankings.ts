import { oneLine } from './sources';
import { hostOf, pathOf, type SerpResult } from './traffic';

export interface SerpLook {
  at: number;
  place: number | null;
  engine: string;
}

export interface KeptSerp {
  query: string;
  results: SerpResult[];
  engine: string;
  at: number;
  looks?: SerpLook[];
}

export const KEEP_LOOKS = 40;

export function addLook(had: KeptSerp | undefined, hadPlace: number | null, look: SerpLook): SerpLook[] {
  const before = had?.looks ?? (had ? [{ at: had.at, place: hadPlace, engine: had.engine }] : []);
  return [...before, look].slice(-KEEP_LOOKS);
}

export function sitesKept(before: SerpResult[], now: SerpResult[]): number {
  const sites = (rs: SerpResult[]) =>
    new Set(
      rs
        .slice(0, 10)
        .map((r) => hostOf(r.url).toLowerCase())
        .filter(Boolean),
    );
  const [was, is] = [sites(before), sites(now)];
  return was.size ? [...was].filter((h) => is.has(h)).length / was.size : 0;
}

export interface RankSpot {
  place: number;
  host: string;
  title: string;
  url: string;
  you: boolean;
  competitor: string | null;
}

export interface RankRow {
  query: string;
  place: number | null;
  was?: number | null;
  moved: number;
  page: string | null;
  engine: string;
  at: number;
  top: RankSpot[];
  looks: Array<{ at: number; place: number | null }>;
  followed: boolean;
  google: { position: number; impressions: number } | null;
}

export interface RankMet {
  host: string;
  name: string | null;
  searches: number;
  best: number;
  ahead: number;
}

export interface Rankings {
  headline: string;
  rows: RankRow[];
  looked: number;
  inTen: number;
  inThree: number;
  up: number;
  down: number;
  met: RankMet[];
  engines: string[];
  newest: number | null;
  waiting: string[];
}

const sameSite = (host: string, own: string): boolean => host === own || host.endsWith(`.${own}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const said = (text: string, max: number): string => oneLine(text, max);

export function buildRankings(input: {
  serps: KeptSerp[];
  domain: string;
  competitors: Array<{ name: string; host: string }>;
  followed: string[];
  google?: Record<string, { position: number; impressions: number }>;
}): Rankings {
  const own = input.domain.replace(/^www\./, '').toLowerCase();
  const competitorOf = (host: string): string | null =>
    input.competitors.find((c) => sameSite(host, c.host.replace(/^www\./, '').toLowerCase()))?.name ?? null;
  const keyOf = (q: string) => q.toLowerCase().replace(/\s+/g, ' ').trim();
  const followed = new Set(input.followed.map(keyOf));
  const looked = new Set<string>();
  const met = new Map<string, RankMet>();
  const engines = new Map<string, number>();
  const rows: RankRow[] = [];

  for (const s of input.serps) {
    const query = said(s.query, 200);
    if (!query || !s.results.length) continue;
    const top: RankSpot[] = [];
    const seen = new Set<string>();
    s.results.slice(0, 10).forEach((r, i) => {
      const host = hostOf(r.url).toLowerCase();
      if (!host) return;
      const you = sameSite(host, own);
      top.push({
        place: i + 1,
        host,
        title: said(r.title ?? '', 160),
        url: r.url,
        you,
        competitor: you ? null : competitorOf(host),
      });
    });
    const mine = top.find((t) => t.you) ?? null;
    const place = mine?.place ?? null;
    for (const t of top) {
      if (t.you || seen.has(t.host)) continue;
      seen.add(t.host);
      const m = met.get(t.host) ?? { host: t.host, name: t.competitor, searches: 0, best: t.place, ahead: 0 };
      m.searches++;
      m.best = Math.min(m.best, t.place);
      if (place === null || t.place < place) m.ahead++;
      met.set(t.host, m);
    }
    const engine = said(s.engine, 60) || 'a web search';
    engines.set(engine, (engines.get(engine) ?? 0) + 1);
    const all = s.looks?.length ? s.looks : [{ at: s.at, place, engine: s.engine }];
    const same = all.filter((l) => l.engine.toLowerCase() === s.engine.toLowerCase()).sort((a, b) => a.at - b.at);
    const before = same.length >= 2 ? same[same.length - 2]! : null;
    const key = keyOf(s.query);
    looked.add(key);
    rows.push({
      query,
      place,
      ...(before ? { was: before.place } : {}),
      moved: before ? (before.place ?? 11) - (place ?? 11) : 0,
      page: mine ? pathOf(mine.url) : null,
      engine,
      at: s.at,
      top,
      looks: same.map((l) => ({ at: l.at, place: l.place })),
      followed: followed.has(key),
      google: input.google?.[key] ?? null,
    });
  }

  rows.sort((a, b) => (a.place ?? 99) - (b.place ?? 99) || b.at - a.at || a.query.localeCompare(b.query));
  const inTen = rows.filter((r) => r.place !== null).length;
  const usedMost = [...engines.entries()].sort((a, b) => b[1] - a[1]).map(([e]) => e);
  const where = usedMost.length === 1 ? ` in ${usedMost[0]}` : '';
  return {
    headline: !rows.length
      ? 'No search has been looked up yet.'
      : `In the first ten for ${inTen} of ${plural(rows.length, 'search', 'searches')}${where}.`,
    rows,
    looked: rows.length,
    inTen,
    inThree: rows.filter((r) => r.place !== null && r.place <= 3).length,
    up: rows.filter((r) => r.moved > 0).length,
    down: rows.filter((r) => r.moved < 0).length,
    met: [...met.values()]
      .filter((m) => m.searches >= 2 || m.name)
      .sort((a, b) => b.searches - a.searches || a.best - b.best || a.host.localeCompare(b.host))
      .slice(0, 12),
    engines: usedMost,
    newest: rows.reduce<number | null>((a, r) => (a === null || r.at > a ? r.at : a), null),
    waiting: [...new Map(input.followed.map((f) => [keyOf(f), said(f, 200)] as const)).entries()]
      .filter(([k, text]) => text && !looked.has(k))
      .map(([, text]) => text),
  };
}
