import type { Market } from '@ranktape/shared/src/markets';
import type { Wants } from '@ranktape/shared/src/race';
import { buy, poolMany, type Bought } from '../spend/spend';
import { adsKeyword, call, PRICE, VOLUME_KEPT_MS, volumeKey, type VolumeNumber } from './dataforseo';

const DAY = 86_400_000;
const KEEP_MS = 28 * DAY;
export const DEEPEST = 30;
export const MOST_ROWS = 1000;

const WANTS: Record<string, Wants> = {
  informational: 'learn',
  commercial: 'compare',
  transactional: 'buy',
  navigational: 'find',
};

interface KeywordFacts {
  volume: number | null;
  cpc: number | null;
  competition: string | null;
  difficulty: number | null;
  wants: Wants | null;
  months: number[];
  month: string | null;
}

export interface TheirSearch extends KeywordFacts {
  q: string;
  place: number;
  move: 'up' | 'down' | 'new' | 'same';
  url: string;
  title: string;
  seen: number;
}

interface TheirSearches {
  total: number;
  rows: TheirSearch[];
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const text = (x: unknown): string => (typeof x === 'string' ? x : '');
const when = (x: unknown): number | null => {
  const t = Date.parse(text(x).replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) \+00:00$/, '$1T$2Z'));
  return Number.isFinite(t) ? t : null;
};

type Loose = Record<string, any>;

function factsOf(k: Loose): KeywordFacts {
  const info = (k.keyword_info ?? {}) as Loose;
  const months = (Array.isArray(info.monthly_searches) ? (info.monthly_searches as Loose[]) : [])
    .map((m) => ({ at: Number(m.year) * 12 + Number(m.month) - 1, n: Number(m.search_volume ?? 0) }))
    .filter((m) => Number.isFinite(m.at) && m.at > 2000 * 12 && Number.isFinite(m.n))
    .sort((a, b) => a.at - b.at)
    .slice(-12);
  const newest = months.at(-1)?.at;
  return {
    volume: num(info.search_volume),
    cpc: num(info.cpc),
    competition: text(info.competition_level) || null,
    difficulty: num((k.keyword_properties as Loose | null)?.keyword_difficulty),
    wants: WANTS[text((k.search_intent_info as Loose | null)?.main_intent)] ?? null,
    months: months.map((m) => m.n),
    month: newest === undefined ? null : `${Math.floor(newest / 12)}-${String((newest % 12) + 1).padStart(2, '0')}`,
  };
}

const priceOf = (rows: number) => PRICE.labsTask + rows * PRICE.labsRow;

export async function theirSearches(
  q: { host: string; market: Pick<Market, 'location' | 'language'>; rows?: number },
  site: string | null,
): Promise<Bought<TheirSearches>> {
  const rows = Math.min(Math.max(q.rows ?? 200, 10), MOST_ROWS);
  const host = q.host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'their_searches',
    question: { host, location: q.market.location, language: q.market.language, rows },
    keepMs: KEEP_MS,
    most: priceOf(rows),
    buy: async () => {
      const { result, cost } = await call<Loose>('POST', '/dataforseo_labs/google/ranked_keywords/live', [
        {
          target: host,
          location_code: q.market.location,
          language_code: q.market.language,
          item_types: ['organic'],
          ignore_synonyms: true,
          filters: ['ranked_serp_element.serp_item.rank_group', '<=', DEEPEST],
          order_by: ['ranked_serp_element.serp_item.etv,desc'],
          limit: rows,
        },
      ]);
      const r = result[0] ?? {};
      const out: TheirSearch[] = [];
      for (const i of Array.isArray(r.items) ? (r.items as Loose[]) : []) {
        const el = (i.ranked_serp_element ?? {}) as Loose;
        const item = (el.serp_item ?? {}) as Loose;
        const k = (i.keyword_data ?? {}) as Loose;
        const place = num(item.rank_group);
        const seen = when(el.last_updated_time);
        const words = text(k.keyword).trim();
        if (!words || place === null || place < 1 || seen === null || el.is_lost === true) continue;
        const c = (item.rank_changes ?? {}) as Loose;
        out.push({
          q: words.slice(0, 120),
          place,
          move: c.is_new === true ? 'new' : c.is_up === true ? 'up' : c.is_down === true ? 'down' : 'same',
          url: text(item.url).slice(0, 500),
          title: text(item.title).slice(0, 200),
          seen,
          ...factsOf(k),
        });
      }
      return { value: { total: num(r.total_count) ?? out.length, rows: out }, cost };
    },
  });
}

const FACTS_AT_ONCE = 700;

async function keywordFacts(
  keywords: string[],
  market: Pick<Market, 'location' | 'language'>,
  site: string | null,
  forPaying = false,
): Promise<Bought<Record<string, KeywordFacts | null>>> {
  const want = [...new Set(keywords.map(adsKeyword).filter((k): k is string => k !== null))]
    .sort()
    .slice(0, FACTS_AT_ONCE);
  if (!want.length) return { value: {}, from: 'pool', cost: 0, at: Date.now() };
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'keyword_facts',
    forPaying,
    question: { keywords: want, location: market.location, language: market.language },
    keepMs: KEEP_MS,
    most: priceOf(want.length),
    buy: async () => {
      const { result, cost } = await call<Loose>('POST', '/dataforseo_labs/google/keyword_overview/live', [
        { keywords: want, location_code: market.location, language_code: market.language },
      ]);
      const value: Record<string, KeywordFacts | null> = Object.fromEntries(want.map((k) => [k, null]));
      for (const i of Array.isArray(result[0]?.items) ? (result[0].items as Loose[]) : []) {
        const k = text(i.keyword).trim().toLowerCase();
        if (k in value) value[k] = factsOf(i);
      }
      return { value, cost };
    },
  });
}

export const FACTS_CHEAPER_UNDER = 650;
export async function buyFacts(
  keywords: string[],
  location: number,
  language: string,
  site: string | null = null,
  forPaying = false,
): Promise<{ numbers: Map<string, VolumeNumber & { at: number }>; from: 'pool' | 'bought'; cost: number }> {
  const r = await keywordFacts(keywords, { location, language }, site, forPaying);
  const numbers = new Map<string, VolumeNumber & { at: number }>();
  const rows: Array<{ key: string; value: VolumeNumber }> = [];
  for (const [k, f] of Object.entries(r.value)) {
    const n: VolumeNumber = {
      volume: f?.volume ?? null,
      cpc: f?.cpc ?? null,
      competition: f?.competition ?? null,
      month: f?.month ?? null,
      difficulty: f?.difficulty ?? null,
    };
    numbers.set(k, { ...n, at: r.at });
    rows.push({ key: volumeKey(k, location, language), value: n });
  }
  await poolMany('dataforseo', rows, VOLUME_KEPT_MS, r.at);
  return { numbers, from: r.from, cost: r.cost };
}
