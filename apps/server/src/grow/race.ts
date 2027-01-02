import type { KeywordMetric, KeptSerp, SearchData } from '@ranktape/engine';
import { compactName, hostOf } from '@ranktape/engine';
import type { PlaceFrom, Race, Racer, RaceRow, Seat } from '@ranktape/shared/src/race';
import type { TheirSearch } from '../suppliers/labs';
import { everyday, fitter, neverFor, SURE_OF, type Product } from './fit';
import type { Competitor } from './gaps';
import { threeMoves } from './moves';

/**
 * You and your rivals, search by search: who stands where on Google. Three kinds of place are put on one
 * track, and each says which it is, because they are not equally sure:
 *
 *  - `google`: your own, from Search Console. Google's average over 28 days, exact.
 *  - `looked`: Google was opened for this search and the first ten were read. True on that day, yours and theirs.
 *  - `seen`: the last time the supplier opened Google for this search, with its date.
 *
 * A rival is never given a place nobody saw. What is not known is null, and the screen says so.
 */

export type { Race, Side } from '@ranktape/shared/src/race';

/** What one site was seen in, as kept for a site (traffic.ts, doc `theirs`). */
export interface KeptTheirs {
  at: number;
  /** "Google's Web tab, via DataForSEO", or the tool the owner's AI read it from */
  source: string;
  total: number;
  rows: TheirSearch[];
}

/** This many of your own page-one searches must be as hard before we say one is in reach. */
const HELD_ENOUGH = 3;
const MOST_RACE = 300;
/** Deeper than page two nobody is found, so it isn't a search a rival "has". */
const FOUND_BY = 20;

const norm = (q: string) => q.toLowerCase().replace(/\s+/g, ' ').trim();
const SMALL = new Set([
  'a',
  'an',
  'the',
  'for',
  'of',
  'to',
  'in',
  'on',
  'and',
  'or',
  'is',
  'how',
  'what',
  'my',
  'your',
  'with',
  'best',
  'free',
  'online',
]);
const wordsOf = (s: string) =>
  norm(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !SMALL.has(w))
    .map((w) => w.replace(/(ies|s)$/, (m) => (m === 'ies' ? 'y' : '')));

/** A site's own name, as people type it: "contoso" from contoso.example. Too short to tell from a word: none. */
export const nameWords = (host: string, name: string): string[] =>
  [...new Set([compactName(host.split('.')[0] ?? ''), compactName(name)])].filter((n) => n.length >= 4);

export interface RaceInput {
  domain: string;
  name: string;
  rivals: Competitor[];
  /** Search Console, when it is connected or was sent */
  search: SearchData | null;
  /** first tens that were read */
  serps: KeptSerp[];
  /** by host, your own under your domain */
  theirs: Record<string, KeptTheirs>;
  /** numbers kept for keywords, by keyword in small letters */
  metrics: Map<string, KeywordMetric>;
  pages: Array<{ page: string; title: string }>;
  /**
   * what the site offers, so a rival's other searches don't stand between yours (fit.ts). Without it nothing
   * is folded away
   */
  product?: Product | null;
  /** how strong each site's links are, yours too, where the map of the web knows it */
  strength?: Map<string, number | null>;
}

export function buildRace(input: RaceInput): Race {
  const own = input.domain.replace(/^www\./, '').toLowerCase();
  const hosts = new Map(input.rivals.map((r) => [r.host, r]));
  const rows = new Map<string, RaceRow>();
  const row = (q: string): RaceRow => {
    const key = norm(q);
    let r = rows.get(key);
    if (!r) {
      const m = input.metrics.get(key);
      r = {
        q: key,
        side: 'ahead',
        you: null,
        rivals: [],
        volume: m?.volume ?? null,
        difficulty: m?.difficulty ?? null,
        cpc: m?.cpc ?? null,
        wants: null,
        months: [],
        month: null,
        held: null,
        reach: false,
        page: null,
        why: null,
        fits: true,
        smaller: null,
        worth: null,
        ai: null,
      };
      rows.set(key, r);
    }
    return r;
  };
  const know = (r: RaceRow, k: TheirSearch) => {
    r.volume ??= k.volume;
    r.difficulty ??= k.difficulty;
    r.cpc ??= k.cpc;
    r.wants ??= k.wants;
    if (!r.months.length) {
      r.months = k.months;
      r.month = k.month;
    }
  };
  /** The surest place wins; between two of a kind, the newest. */
  const SURE: Record<PlaceFrom, number> = { google: 2, looked: 1, seen: 1 };
  const better = (had: Seat | null | undefined, next: Seat) =>
    !had || SURE[next.from] > SURE[had.from] || (SURE[next.from] === SURE[had.from] && next.at > had.at);
  const seat = (r: RaceRow, host: string, s: Seat) => {
    const at = r.rivals.findIndex((x) => x.host === host);
    if (at < 0) r.rivals.push({ ...s, host });
    else if (better(r.rivals[at], s)) r.rivals[at] = { ...s, host };
  };

  /** What the rivals' pages behind a search call themselves. */
  const said = new Map<string, Array<{ title: string; url: string }>>();
  const says = (q: string, title: string, url: string) => {
    const key = norm(q);
    said.set(key, [...(said.get(key) ?? []), { title, url }]);
  };
  for (const [host, kept] of Object.entries(input.theirs)) {
    if (host !== own && !hosts.has(host)) continue;
    for (const k of kept.rows) {
      const r = row(k.q);
      know(r, k);
      const s: Seat = {
        place: k.place,
        page: host === own ? pathOf(k.url) : k.url,
        from: 'seen',
        at: k.seen,
        move: k.move,
      };
      if (host === own) {
        if (better(r.you, s)) r.you = s;
      } else {
        seat(r, host, s);
        says(k.q, k.title, k.url);
      }
    }
  }
  for (const s of input.serps) {
    // A search nobody asked about before is only worth a row when you or a rival is in it.
    const met = s.results.slice(0, 10).map((x, i) => ({
      host: hostOf(x.url).replace(/^www\./, ''),
      place: i + 1,
      url: x.siteOnly ? '' : x.url,
      title: x.title,
    }));
    for (const m of met) {
      const rival = [...hosts.keys()].find((h) => m.host === h || m.host.endsWith(`.${h}`));
      const mine = m.host === own || m.host.endsWith(`.${own}`);
      if (!rival && !mine) continue;
      const r = row(s.query);
      const next: Seat = { place: m.place, page: mine ? pathOf(m.url) : m.url, from: 'looked', at: s.at };
      if (mine) {
        // The results are read from the top, so the first of your pages met is your place.
        if (better(r.you, next)) r.you = next;
      } else {
        seat(r, rival!, next);
        says(s.query, m.title, m.url);
      }
    }
    const yours = input.strength?.get(own);
    if (typeof yours === 'number') {
      const small = met.find(
        (m) => m.host !== own && !m.host.endsWith(`.${own}`) && (input.strength!.get(m.host) ?? Infinity) < yours,
      );
      const r = rows.get(norm(s.query));
      if (small && r)
        r.smaller = {
          host: small.host,
          place: small.place,
          page: small.url,
          strength: input.strength!.get(small.host)!,
          yours,
        };
    }
    // Read and not there: an older sighting of that rival is no longer true.
    const known = rows.get(norm(s.query));
    if (known)
      known.rivals = known.rivals.filter(
        (x) =>
          !(
            x.from === 'seen' &&
            x.at < s.at &&
            x.place <= 10 &&
            !met.some((m) => m.host === x.host || m.host.endsWith(`.${x.host}`))
          ),
      );
  }
  const best = new Map<string, { position: number; page: string; shown: number }>();
  for (const s of input.search?.queries ?? []) {
    const key = norm(s.query);
    const had = best.get(key);
    const shown = (had?.shown ?? 0) + s.impressions;
    best.set(
      key,
      had && had.position <= s.position ? { ...had, shown } : { position: s.position, page: s.page, shown },
    );
  }
  for (const [q, b] of best)
    row(q).you = {
      place: Math.round(b.position * 10) / 10,
      page: pathOf(b.page),
      from: 'google',
      at: input.search!.at,
      shown: b.shown,
    };

  // Someone's own name is theirs: "contoso login" is not a search to win, and your own name is not a race.
  const mine = nameWords(own, input.name);
  // A rival called "Paste" owns the search "paste", not every search with that word in it.
  const plain = input.rivals.filter((r) => everyday(r.name)).flatMap((r) => nameWords(r.host, r.name));
  const theirNames = input.rivals.filter((r) => !everyday(r.name)).flatMap((r) => nameWords(r.host, r.name));
  const fit = input.product ? fitter(input.product) : null;
  let names = 0;
  const kept: RaceRow[] = [];
  for (const r of rows.values()) {
    const flat = compactName(r.q);
    if (
      ([...mine, ...theirNames].some((n) => flat.includes(n)) || plain.includes(flat)) &&
      !/\b(alternatives?|vs|versus|compare)\b/.test(r.q)
    ) {
      names++;
      continue;
    }
    kept.push(r);
  }

  const holds = kept.filter((r) => r.you && r.you.place <= 10.5 && r.difficulty !== null).map((r) => r.difficulty!);
  const pages = input.pages.map((p) => ({
    page: p.page,
    words: new Set([...wordsOf(p.title), ...wordsOf(decode(p.page))]),
  }));
  const out: RaceRow[] = [];
  for (const r of kept) {
    r.rivals = r.rivals.filter((x) => hosts.has(x.host)).sort((a, b) => a.place - b.place);
    const lead = r.rivals[0];
    if (!r.you && (!lead || lead.place > FOUND_BY)) continue;
    if (fit) {
      // Films without paying and adult sites: no page of anybody's should be written for those.
      if (!r.you && neverFor(r.q)) continue;
      r.why = fit({
        q: r.q,
        you: r.you !== null,
        rivals: r.rivals.filter((x) => x.place <= FOUND_BY).length,
        pages: said.get(r.q) ?? [],
        finds: r.wants === 'find',
      });
      r.fits = r.why !== null;
    }
    r.side = !r.you ? 'theirs' : lead && lead.place < r.you.place - 0.5 ? 'behind' : 'ahead';
    if (r.difficulty !== null) {
      r.held = holds.filter((d) => d >= r.difficulty!).length;
      r.reach = r.held >= HELD_ENOUGH;
    }
    if (r.you?.page) r.page = r.you.page;
    else {
      const want = wordsOf(r.q);
      r.page = want.length ? (pages.find((p) => want.every((w) => p.words.has(w)))?.page ?? null) : null;
    }
    out.push(r);
  }

  /**
   * Only an order, never shown: more people, more room above you, as hard as what you already hold, and how
   * sure it is about your product.
   */
  const worth = (r: RaceRow) => {
    const people = r.volume ?? r.you?.shown ?? 0;
    const room = !r.you ? 1 : Math.min(1, Math.max(0.05, (r.you.place - 1) / 10));
    const ease = r.reach || r.smaller ? 1 : r.difficulty === null ? 0.4 : 0.6 * (1 - r.difficulty / 100);
    return people * room * ease * (r.side === 'ahead' ? 0.2 : 1) * (r.why ? SURE_OF[r.why.kind] : 1);
  };
  out.sort((a, b) => Number(b.fits) - Number(a.fits) || worth(b) - worth(a) || a.q.localeCompare(b.q));
  const ours = out.filter((r) => r.fits);

  const racer = (host: string, name: string, you: boolean): Racer => {
    const on = ours.filter(
      (r) =>
        r.volume !== null &&
        (you ? r.you && r.you.place <= 10.5 : r.rivals.some((x) => x.host === host && x.place <= 10)),
    );
    const k = input.theirs[host];
    return {
      host,
      name,
      you,
      pageOne: on.length,
      people: on.reduce((s, r) => s + r.volume!, 0),
      at: k?.at ?? null,
      total: k?.total ?? null,
    };
  };
  const chase = ours.filter((r) => r.side !== 'ahead');
  const start = (chase.find((r) => r.reach) ?? chase[0])?.q ?? null;
  return {
    racers: [racer(own, input.name, true), ...input.rivals.map((r) => racer(r.host, r.name, false))],
    rows: out.slice(0, MOST_RACE),
    sides: {
      theirs: ours.filter((r) => r.side === 'theirs').length,
      behind: ours.filter((r) => r.side === 'behind').length,
      ahead: ours.filter((r) => r.side === 'ahead').length,
    },
    start,
    moves: threeMoves(out, start),
    names,
    unsure: out.length - ours.length,
    more: Math.max(0, out.length - MOST_RACE),
  };
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    // A page address with a broken % sign is read as it is written.
    return s;
  }
}

function pathOf(url: string): string {
  if (!url || url.startsWith('/')) return url;
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    // Not an address: nothing to link to.
    return '';
  }
}
