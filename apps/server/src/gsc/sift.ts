import { isBrandSearch } from '@ranktape/engine';
import {
  bandOf,
  cleanSift,
  formulaOf,
  groupsOf,
  inPlaces,
  joined,
  lensHolds,
  LENSES,
  likeThese,
  partsOf,
  pathOf,
  readWords,
  siftJob,
  stays,
  usualOf,
  type Sift,
  type SiftAnswer,
  type SiftDot,
  type SiftedSite,
  type SiftRow,
  type Usual,
} from '@ranktape/shared/src/sift';
import type { Site } from '../db/app';
import { GSC, query } from '../db/clickhouse';
import { rivalsOf } from '../grow/racing';
import { searchFor, whoIs } from '../grow/traffic';
import { orElse } from '../lib/fellback';
import { HttpError } from '../lib/http';
import { integrationFor } from '../revenue/integrations';
import { addDays, FINAL_READ } from './fresh';
import { googleWhy, liveSearches, normalizePage, valuePerVisit } from './gsc';

/**
 * The sieve over a site's own Search Console (packages/shared/src/sift.ts holds the questions). The searches
 * are read once for the days asked, each is marked with every lens it passes, and after that a press is only
 * counting.
 *
 * Final days only, so an answer doesn't change under the reader. A country or a kind of device isn't in what
 * we keep, so those are asked of Google itself, there and then, with the owner's own connection.
 */

/** The most searches looked at for one site, those shown most. Past this each is shown a time or two. */
export const MOST = 20_000;
/** What the picture draws. */
const DOTS = 1_200;
const GROUPS = 200;
/** Searches put together into questions: the ones shown most. Nobody reads past two hundred questions. */
const GROUPED = 2_000;
const WAYS = 12;
const SPANS = [28, 90, 480] as const;
export type Span = (typeof SPANS)[number];
export const spanOf = (days: number | undefined): Span =>
  days === undefined ? 90 : days <= 45 ? 28 : days <= 200 ? 90 : 480;

interface Loaded {
  rows: SiftRow[];
  /** one bit for each lens a search passes, in the order of LENSES */
  bits: Int32Array;
  usual: Usual;
  from: string;
  to: string;
  more: boolean;
  /** what Google showed in all, the searches it names and the ones it keeps to itself */
  all: { shown: number; clicks: number } | null;
  /** money a visit from Google brings, by page: only when some of them paid */
  value: Map<string, number>;
  at: number;
}

const bitOf = new Map(LENSES.map((l, i) => [l.id, 1 << i]));
export function bitsOf(rows: SiftRow[], u: Usual): Int32Array {
  const out = new Int32Array(rows.length);
  rows.forEach((r, i) => {
    let b = 0;
    LENSES.forEach((l, k) => {
      if (lensHolds(l.id, r, u)) b |= 1 << k;
    });
    out[i] = b;
  });
  return out;
}

// reading

const KEEP_MS = 10 * 60_000;
/** Kept in memory over all sites: about 40 MB. */
const KEEP_ROWS = 150_000;
const kept = new Map<string, Loaded>();
function keep(key: string, l: Loaded): Loaded {
  kept.delete(key);
  kept.set(key, l);
  let rows = [...kept.values()].reduce((a, x) => a + x.rows.length, 0);
  for (const [k, x] of kept) {
    if (rows <= KEEP_ROWS || k === key) break;
    kept.delete(k);
    rows -= x.rows.length;
  }
  return l;
}

async function lastFinal(site: Site): Promise<{ first: string; last: string } | null> {
  const [r] = await query<{ w_first: string; w_last: string }>(
    `SELECT toString(min(date)) AS w_first, toString(max(date)) AS w_last FROM ${GSC} FINAL WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1`,
    { site: site.id },
  );
  return r?.w_last && r.w_last !== '1970-01-01' ? { first: r.w_first, last: r.w_last } : null;
}

async function namesOf(site: Site): Promise<{ mine: (q: string) => boolean; rivals: string[] }> {
  const [who, rivals] = await Promise.all([whoIs(site), rivalsOf(site)]);
  return {
    mine: (q) => isBrandSearch(q, who.names),
    rivals: [...new Set(rivals.map((r) => r.name.toLowerCase()).filter((n) => n.length > 2))].slice(0, 30),
  };
}

async function fromKept(site: Site, days: Span): Promise<Loaded | null> {
  const span = await lastFinal(site);
  if (!span) return null;
  const key = `${site.id}:${days}:${span.last}`;
  const had = kept.get(key);
  if (had && Date.now() - had.at < KEEP_MS) return had;
  // Never further back than what Google gave us: the days before the first would read as "not shown".
  const from = addDays(span.last, -(days - 1)) < span.first ? span.first : addDays(span.last, -(days - 1));
  const long = Math.round((Date.parse(span.last) - Date.parse(from)) / 86_400_000) + 1;
  const before = addDays(from, -long);
  const compared = before >= span.first;
  const params = { site: site.id, from, to: span.last, before: compared ? before : from };
  const [rows, all, value, names] = await Promise.all([
    query<{
      w_q: string;
      w_page: string;
      w_pages: number;
      w_shown: number;
      w_clicks: number;
      w_sum: number;
      b_shown: number;
      b_clicks: number;
      b_sum: number;
    }>(
      `SELECT query AS w_q, argMax(page, p_shown) AS w_page, arrayCount(x -> x * 5 >= w_shown, groupArray(p_shown)) AS w_pages,
              sum(p_shown) AS w_shown, sum(p_clicks) AS w_clicks, sum(p_sum) AS w_sum, sum(q_shown) AS b_shown, sum(q_clicks) AS b_clicks, sum(q_sum) AS b_sum
       FROM (SELECT query, page,
                    sumIf(impressions, date >= {from:Date}) AS p_shown, sumIf(clicks, date >= {from:Date}) AS p_clicks, sumIf(position * impressions, date >= {from:Date}) AS p_sum,
                    sumIf(impressions, date < {from:Date}) AS q_shown, sumIf(clicks, date < {from:Date}) AS q_clicks, sumIf(position * impressions, date < {from:Date}) AS q_sum
             FROM ${GSC} FINAL WHERE site_id = {site:String} AND query != '' AND date >= {before:Date} AND date <= {to:Date} AND ${FINAL_READ}
             GROUP BY query, page)
       GROUP BY query HAVING w_shown > 0 ORDER BY w_shown DESC, w_clicks DESC, w_q LIMIT ${MOST + 1}`,
      params,
    ),
    query<{ w_shown: number; w_clicks: number }>(
      `SELECT sum(impressions) AS w_shown, sum(clicks) AS w_clicks FROM ${GSC} FINAL
       WHERE site_id = {site:String} AND query = '' AND page = '' AND final = 1 AND date >= {from:Date} AND date <= {to:Date}`,
      params,
    ),
    valuePerVisit(site, from, span.last).catch(
      orElse(new Map<string, { visits: number; revenue: number }>(), '[sift] what a visit brings', site.domain),
    ),
    namesOf(site),
  ]);
  const list = rows.slice(0, MOST).map((r): SiftRow => {
    const [shown, was] = [Number(r.w_shown), Number(r.b_shown)];
    return {
      q: r.w_q,
      page: r.w_page,
      pages: Math.max(1, Number(r.w_pages)),
      place: Number(r.w_sum) / shown,
      shown,
      clicks: Number(r.w_clicks),
      before: was ? { place: Number(r.b_sum) / was, shown: was, clicks: Number(r.b_clicks) } : null,
      ...(names.mine(r.w_q) ? { mine: true } : {}),
    };
  });
  const usual = usualOf(list, { before: compared, rivals: names.rivals });
  return keep(key, {
    rows: list,
    bits: bitsOf(list, usual),
    usual,
    from,
    to: span.last,
    more: rows.length > MOST,
    all: all[0] ? { shown: Number(all[0].w_shown), clicks: Number(all[0].w_clicks) } : null,
    // Ten visits before a page's money says anything about a search.
    value: new Map(
      [...value].filter(([, v]) => v.visits >= 10 && v.revenue > 0).map(([page, v]) => [page, v.revenue / v.visits]),
    ),
    at: Date.now(),
  });
}

/** Numbers the owner's AI read in Search Console and sent us: one stretch of days, and no page fights to see. */
async function fromSent(site: Site): Promise<Loaded | null> {
  const d = await searchFor(site);
  if (!d?.queries.length) return null;
  const names = await namesOf(site);
  const by = new Map<string, SiftRow>();
  for (const x of d.queries) {
    const q = x.query.toLowerCase();
    const had = by.get(q);
    if (!had) {
      by.set(q, {
        q,
        page: x.page ? normalizePage(`https://${site.domain}${pathOf(x.page)}`) : '',
        pages: 1,
        place: x.position,
        shown: x.impressions,
        clicks: x.clicks,
        before: null,
        ...(names.mine(q) ? { mine: true } : {}),
      });
      continue;
    }
    const shown = had.shown + x.impressions;
    had.place = shown ? (had.place * had.shown + x.position * x.impressions) / shown : had.place;
    had.pages++;
    had.clicks += x.clicks;
    if (x.impressions > had.shown / 2 && x.page) had.page = normalizePage(`https://${site.domain}${pathOf(x.page)}`);
    had.shown = shown;
  }
  const rows = [...by.values()].filter((r) => r.shown > 0).sort((a, b) => b.shown - a.shown);
  const usual = usualOf(rows, { before: false, rivals: names.rivals });
  const days = d.days.map((x) => x.date).sort();
  return {
    rows,
    bits: bitsOf(rows, usual),
    usual,
    from: days[0] ?? '',
    to: days.at(-1) ?? '',
    more: false,
    all: null,
    value: new Map(),
    at: Date.now(),
  };
}

/** Asked of Google itself: a country or a device. One question to Google each time, kept ten minutes. */
async function fromGoogle(site: Site, s: Sift, days: Span): Promise<Loaded> {
  const span = await lastFinal(site);
  if (!span)
    throw new HttpError(400, 'A country or a device needs Google connected here: we ask Google for it each time.');
  const key = `${site.id}:${days}:${span.last}:${s.country ?? ''}:${s.device ?? ''}`;
  const had = kept.get(key);
  if (had && Date.now() - had.at < KEEP_MS) return had;
  const from = addDays(span.last, -(days - 1));
  const i = await integrationFor(site.id, 'gsc');
  if (!i?.has_secret || !i.config.property)
    throw new HttpError(400, 'A country or a device needs Google connected here: we ask Google for it each time.');
  const [got, names] = await Promise.all([
    liveSearches(i, { from, to: span.last, country: s.country, device: s.device }).catch((e: Error) => {
      console.error('[sift] asking Google for one country or device', site.domain, e.message);
      const why = googleWhy(e);
      throw new HttpError(
        502,
        why === 'signin' || why === 'refused'
          ? 'Google didn’t let us in. Connect Google again under Settings.'
          : 'Google didn’t answer just now. Try again in a minute.',
      );
    }),
    namesOf(site),
  ]);
  const by = new Map<string, SiftRow & { pagesShown: number[]; most: number }>();
  for (const r of got) {
    const x = by.get(r.query);
    if (!x) {
      by.set(r.query, {
        q: r.query,
        page: r.page,
        pages: 1,
        place: r.position * r.impressions,
        shown: r.impressions,
        clicks: r.clicks,
        before: null,
        pagesShown: [r.impressions],
        most: r.impressions,
        ...(names.mine(r.query) ? { mine: true } : {}),
      });
      continue;
    }
    x.place += r.position * r.impressions;
    x.shown += r.impressions;
    x.clicks += r.clicks;
    x.pagesShown.push(r.impressions);
    if (r.impressions > x.most) [x.most, x.page] = [r.impressions, r.page];
  }
  const rows = [...by.values()]
    .filter((r) => r.shown > 0)
    .map(
      ({ pagesShown, most: _, ...r }): SiftRow => ({
        ...r,
        place: r.place / r.shown,
        pages: Math.max(1, pagesShown.filter((n) => n * 5 >= r.shown).length),
      }),
    )
    .sort((a, b) => b.shown - a.shown)
    .slice(0, MOST);
  const usual = usualOf(rows, { before: false, rivals: names.rivals });
  return keep(key, {
    rows,
    bits: bitsOf(rows, usual),
    usual,
    from,
    to: span.last,
    more: false,
    all: null,
    value: new Map(),
    at: Date.now(),
  });
}

/**
 * The searches a pasted formula keeps. Run by the database, whose formulas are Google's own kind (RE2): the
 * same yes, the same no, and never a hang.
 */
async function formulaKeeps(site: Site, s: Sift, l: Loaded): Promise<Set<string>> {
  const rows = await query<{ w_q: string }>(
    `SELECT DISTINCT query AS w_q FROM ${GSC} WHERE site_id = {site:String} AND query != '' AND date >= {from:Date} AND date <= {to:Date} AND match(query, {re:String}) LIMIT 200000`,
    { site: site.id, from: l.from || '1970-01-01', to: l.to || '2149-06-06', re: s.formula! },
  ).catch((e: Error) => {
    if (/REGEXP|regular expression|re2/i.test(e.message))
      throw new HttpError(
        400,
        'Google’s screen wouldn’t take this formula. Look-ahead, look-behind and \\1 don’t work there.',
      );
    throw e;
  });
  return new Set(rows.map((r) => r.w_q));
}

// answering

const round1 = (n: number) => Math.round(n * 10) / 10;

async function load(site: Site, s: Sift): Promise<Loaded | null> {
  const days = spanOf(s.days);
  if (s.country || s.device) return fromGoogle(site, s, days);
  return (await fromKept(site, days)) ?? (await fromSent(site));
}

/** Which rows stay, by their number. */
async function sifted(site: Site, s: Sift, l: Loaded): Promise<number[]> {
  const mask = s.lenses.reduce((a, id) => a | bitOf.get(id)!, 0);
  const formula = s.formula ? await formulaKeeps(site, s, l) : null;
  const rest: Sift = { ...s, lenses: [] };
  const out: number[] = [];
  l.rows.forEach((r, i) => {
    if ((l.bits[i]! & mask) !== mask) return;
    if (formula && formula.has(r.q) === Boolean(s.except)) return;
    if (stays(r, rest, l.usual)) out.push(i);
  });
  return out;
}

/**
 * The searches Google named for a site in its last 90 final days, those shown most first; null when Search
 * Console isn't there.
 */
export const searchesOf = async (site: Site): Promise<SiftRow[] | null> => (await fromKept(site, 90))?.rows ?? null;

export async function siftSite(
  site: Site,
  s: Sift,
  o: { dots?: boolean; groups?: number; most?: number } = {},
): Promise<SiftAnswer> {
  const days = spanOf(s.days);
  const l = await load(site, s);
  const asked = { sift: s, parts: partsOf(s), formula: formulaOf(s), days };
  if (!l)
    return {
      state: 'none',
      ...asked,
      from: '',
      to: '',
      searches: 0,
      more: false,
      all: null,
      counts: {},
      stays: { searches: 0, shown: 0, clicks: 0, money: null },
      groups: [],
      bands: [0, 0, 0, 0],
      job: null,
      base: '',
      on: '',
    };
  const { place, ...anywhere } = s;
  const wide = await sifted(site, anywhere, l);
  const bands = [0, 0, 0, 0];
  for (const i of wide) bands[bandOf(l.rows[i]!.place)]!++;
  const at = place ? wide.filter((i) => inPlaces(l.rows[i]!.place, place)) : wide;
  const rows = at.map((i) => l.rows[i]!);
  const counts: SiftAnswer['counts'] = {};
  LENSES.forEach((lens, k) => {
    let n = 0;
    for (const i of at) if (l.bits[i]! & (1 << k)) n++;
    if (n || s.lenses.includes(lens.id)) counts[lens.id] = n;
  });
  const drawn = Math.min(DOTS, l.rows.length);
  const on = new Uint8Array(Math.ceil(drawn / 8));
  for (const i of at) if (i < drawn) on[i >> 3]! |= 1 << (i & 7);
  const groups = groupsOf(rows.slice(0, GROUPED));
  let money = 0;
  for (const r of rows) money += r.clicks * (l.value.get(r.page) ?? 0);
  return {
    state: 'ready',
    ...asked,
    from: l.from,
    to: l.to,
    searches: l.rows.length,
    more: l.more,
    all: l.all,
    counts,
    bands,
    base: [l.from, l.to, l.rows.length, l.rows.reduce((a, r) => a + r.shown, 0), s.country ?? '', s.device ?? ''].join(
      ':',
    ),
    on: Buffer.from(on).toString('base64'),
    stays: {
      searches: rows.length,
      shown: rows.reduce((a, r) => a + r.shown, 0),
      clicks: rows.reduce((a, r) => a + r.clicks, 0),
      money: l.value.size ? Math.round(money * 100) / 100 : null,
    },
    groups: groups.slice(0, o.groups ?? GROUPS).map((g) => ({
      q: g.q,
      ways: g.rows.length,
      shown: g.shown,
      clicks: g.clicks,
      place: round1(g.place),
      page: pathOf(g.page),
      rows: g.rows.slice(0, WAYS).map((r) => ({
        q: r.q,
        shown: r.shown,
        clicks: r.clicks,
        place: round1(r.place),
        was: r.before ? round1(r.before.place) : null,
      })),
    })),
    job: groups.length
      ? siftJob({ domain: site.domain, sift: s, groups, days, most: o.most, searches: rows.length })
      : null,
    ...(o.dots
      ? {
          dots: l.rows.slice(0, DOTS).map(
            (r, i): SiftDot => ({
              q: r.q,
              place: round1(r.place),
              shown: r.shown,
              clicks: r.clicks,
              bits: l.bits[i]!,
            }),
          ),
        }
      : {}),
  };
}

/** Two or three searches picked by hand: what they have in common, asked of all the others. */
export async function siftLike(site: Site, picked: string[], s: Sift = { lenses: [] }): Promise<Sift> {
  const l = await load(site, s);
  const like = l
    ? likeThese(
        picked.map((q) => q.toLowerCase()),
        l.rows,
        l.usual,
      )
    : null;
  if (!like)
    throw new HttpError(
      422,
      'What these share, most of your searches share too. Pick two that ask for the same kind of thing.',
    );
  return {
    ...like,
    ...(s.days ? { days: s.days } : {}),
    ...(s.country ? { country: s.country } : {}),
    ...(s.device ? { device: s.device } : {}),
  };
}

/** What was asked, from an address or an AI: parts, plain words, a formula, or all of them together. */
export function askedSift(q: { sift?: unknown; say?: string; formula?: string; days?: number }): Sift {
  let s = cleanSift(q.sift) ?? { lenses: [] };
  for (const text of [q.formula, q.say]) if (text?.trim()) s = joined(s, readWords(text).sift);
  return q.days ? { ...s, days: q.days } : s;
}

export async function siftAll(all: Site[], s: Sift): Promise<{ sites: SiftedSite[]; without: number }> {
  const out: SiftedSite[] = [];
  // A workspace that must pay first is closed here too, as it is one website at a time.
  const sites = all;
  let without = 0;
  for (let i = 0; i < sites.length; i += 4)
    await Promise.all(
      sites.slice(i, i + 4).map(async (site) => {
        const l = await load(site, s).catch(orElse(null, '[sift] one of many websites', site.domain));
        if (!l) return void without++;
        const rows = (await sifted(site, s, l)).map((n) => l.rows[n]!);
        out.push({
          id: site.id,
          domain: site.domain,
          name: site.name || site.domain,
          searches: rows.length,
          shown: rows.reduce((a, r) => a + r.shown, 0),
          clicks: rows.reduce((a, r) => a + r.clicks, 0),
          top: groupsOf(rows.slice(0, 400))
            .slice(0, 3)
            .map((g) => ({ q: g.q, shown: g.shown, place: round1(g.place) })),
        });
      }),
    );
  return {
    sites: out.sort((a, b) => b.shown - a.shown || b.searches - a.searches || (a.domain < b.domain ? -1 : 1)),
    without,
  };
}
