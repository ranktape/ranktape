import { STUDY } from './pageone-counts';
import { A_FEW, kindOf, kindsOf, signOf, type PageKind, type PageOneCount, type Sign } from './pageone';
import { hostOf, isBrandSearch, wordsOf, type SerpResult } from './traffic';

export type Make = 'tool' | 'template';
export type ToolWord = 'calculator' | 'converter' | 'checker' | 'generator' | 'template';

const WISH: Partial<Record<Sign, ToolWord>> = {
  'work-out': 'calculator',
  calculator: 'calculator',
  converter: 'converter',
  checker: 'checker',
  generator: 'generator',
  template: 'template',
};
const makeOf = (word: ToolWord): Make => (word === 'template' ? 'template' : 'tool');

const WISH_WORDS = new Set(
  wordsOf(
    'calculator calc calculate calculation calculating estimator estimate work out figure compute convert converter converting checker check tester test validator analyzer analyser scanner detector finder lookup generator maker creator builder randomizer randomiser template printable worksheet form sample checklist spreadsheet',
  ),
);
const FILLER = new Set(
  wordsOf(
    'free online best top simple easy quick good app tool software website site web program new now download 2024 2025 2026 2027 2028 reddit use using get make',
  ),
);
const THING =
  'generators?|makers?|builders?|converters?|detectors?|scanners?|testers?|analy[sz]ers?|checkers?|finders?';
const AFTER_ELSE = new RegExp(
  String.raw`\b(?:near me|for sale|second hand|cracked|apk|torrent|hack)\b|\b(?:jobs|careers?|login|log in|sign in|rentals?|hire|repairs?|manual|crack|movie|song|lyrics)$|\b(?:${THING}) (?:jobs?|salary|salaries)\b|\bused (?:\S+ )?(?:\S+ )?(?:${THING})\b`,
);
const MACHINE =
  /\b(?:diesel|petrol|gasoline|gas|propane|power|electric(?:al|ity)?|solar(?: panel)?|wind|portable|inverter|standby|backup|silent|honda|steam) generators?\b|\b(?:catalytic|torque|cash|buck|boost|frequency|phase|power|dc|ac) converters?\b|\b(?:ice|ice cream|coffee|espresso|bread|waffle|pasta|popcorn|soda|yogurt|rice|candle|tortilla|sandwich) makers?\b|\b(?:metal|gold|smoke|gas|leak|carbon monoxide|radar|stud|mine) detectors?\b|\b(?:battery|voltage|circuit|cable|soil|water|compression) testers?\b|\b(?:mri|ct|ultrasound|police|body|hand) scanners?\b|\b(?:homes?|house|boat|body|custom|bed) builders?\b/;
const NOT_SUMS =
  /\bwork out(?:$| (?:at|every\w*|with\w*|in|on|for|after|before|during|more|less|daily|twice|again|alone|like|legs|arms|abs|back|chest|glutes|biceps|triceps|shoulders|when (?:you|pregnant|sick|fasting|tired|sore|on))\b)|\b(?:work|figure) out (?:what|who|which|where|why|whether|how (?!much|many|long|old|far|big))/;
const IN_CELLS = /\b(excel|google sheets?|spreadsheets?|notion)\b/;

export interface Wish {
  make: Make;
  word: ToolWord;
  sign: Sign;
  about: string[];
}

export function wishOf(search: string): Wish | null {
  const q = search.toLowerCase().replace(/\s+/g, ' ').trim();
  if (AFTER_ELSE.test(q) || MACHINE.test(q)) return null;
  const sign = signOf(q);
  if (sign === 'work-out' && NOT_SUMS.test(q)) return null;
  const said = sign === 'work-out' && /^how .{2,8} convert\b/.test(q) ? 'converter' : WISH[sign];
  if (!said) return null;
  const word: ToolWord = IN_CELLS.test(q) && !/\bto (excel|google sheets?)\b/.test(q) ? 'template' : said;
  const about = wordsOf(q).filter((w) => !WISH_WORDS.has(w) && !FILLER.has(w));
  return about.length ? { make: makeOf(word), word, sign, about } : null;
}

export interface ToolSearch {
  q: string;
  shown: number | null;
  place: number | null;
  page: string | null;
  volume?: number | null;
  difficulty?: number | null;
  rivals?: Array<{ host: string; name: string; place: number }>;
}

export interface PageOneLook {
  q: string;
  at: number;
  results: SerpResult[];
}

export interface PageOneSeen {
  q: string;
  at: number;
  n: number;
  of: number;
  kinds: PageKind[];
  first: Array<{ url: string; host: string; title: string; kind: PageKind; you?: true }>;
}

export interface ToolIdea {
  id: string;
  make: Make;
  word: ToolWord;
  name: string;
  searches: ToolSearch[];
  shown: number;
  volume: number | null;
  difficulty: number | null;
  seen: PageOneSeen | null;
  usual: { n: number; of: number };
  page: string | null;
  place: number | null;
  rival: { host: string; name: string; place: number; q: string } | null;
  smaller: number | null;
}

export interface ToolPlan {
  read: number;
  wishes: number;
  ideas: ToolIdea[];
  have: Array<{ id: string; page: string; q: string; word: ToolWord; seen: PageOneSeen | null }>;
  no: Array<PageOneSeen & { word: ToolWord; why: 'other' | 'one site' }>;
}

export const LOOK_GOOD_FOR = 60 * 86_400_000;
const NEAR = 30;
const SHOWN_LEAST = 30;
const TYPED_LEAST = 50;
const IN_REACH = 40;
const OURS = 0.4;

const covers = (a: string[], b: string[]) => b.every((w) => a.includes(w));
function sameWish(a: string[], b: string[]): boolean {
  if (covers(a, b) || covers(b, a)) return Math.abs(a.length - b.length) <= 1;
  const shared = a.filter((w) => b.includes(w)).length;
  return shared / new Set([...a, ...b]).size >= 0.6;
}

export function ownSubject(about: string[], used: Map<string, number>, lines: number): number {
  const often = Math.min(4, Math.max(1, lines / 5));
  return about.length ? about.reduce((a, w) => a + Math.min(1, (used.get(w) ?? 0) / often), 0) / about.length : 0;
}

const idOf = (w: Wish): string => `${w.word}:${[...w.about].sort().join(' ')}`;
const people = (s: ToolSearch) => Math.max(s.shown ?? 0, (s.volume ?? 0) * 0.9);

export function nameOf(search: string, word: ToolWord): string {
  const q = search.toLowerCase().replace(/\s+/g, ' ').trim();
  const bare = q
    .replace(
      /^how (?:to|do (?:i|you|we)|can i) (?:calculate|work out|figure out|estimate|compute|convert)\s+(?:the |my |your |a |an )?/,
      '',
    )
    .replace(/\b(?:free|online|best|simple|easy|app|tool|website|202\d)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const own =
    word === 'calculator'
      ? /\b(?:calculators?|calc|estimator)\b/
      : word === 'converter'
        ? /\bconverters?\b/
        : word === 'template'
          ? /\b(?:templates?|printables?|worksheets?|forms?|samples?|checklists?|spreadsheets?)\b/
          : word === 'generator'
            ? /\b(?:generators?|makers?|creators?|builders?|randomi[sz]er)\b/
            : /\b(?:checkers?|tester|test|validator|analy[sz]er|scanner|detector|finder|lookup)\b/;
  return own.test(bare)
    ? bare
    : `${bare
        .replace(/\b(?:calculate|calculation|estimate|convert|check)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()} ${word}`;
}

export function usualFor(
  sign: Sign,
  make: Make,
  live?: Partial<Record<Sign, PageOneCount>>,
): { n: number; of: number } {
  const c = live?.[sign] && live[sign]!.searches >= ENOUGH_LIVE ? live[sign]! : STUDY.by[sign];
  return { n: make === 'tool' ? c.tools3 : c.templates3, of: c.searches };
}
export const ENOUGH_LIVE = 60;

export function planTools(i: {
  searches: ToolSearch[];
  looks: PageOneLook[];
  own: Array<{ page: string; title: string }>;
  about?: string[];
  names: string[];
  domain: string;
  now: number;
  live?: Partial<Record<Sign, PageOneCount>>;
}): ToolPlan {
  const names = i.names.filter((n) => wordsOf(n).some((w) => !WISH_WORDS.has(w) && !FILLER.has(w)));
  const best = new Map<string, ToolSearch>();
  const mine = new Set<string>();
  for (const s of i.searches) {
    const q = s.q.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!q || isBrandSearch(q, names)) continue;
    if (s.shown || !s.rivals?.length) mine.add(q);
    const had = best.get(q);
    best.set(
      q,
      had
        ? {
            ...had,
            shown: Math.max(had.shown ?? 0, s.shown ?? 0) || null,
            place: had.place ?? s.place,
            page: had.page ?? s.page,
            volume: had.volume ?? s.volume ?? null,
            difficulty: had.difficulty ?? s.difficulty ?? null,
            rivals: [...(had.rivals ?? []), ...(s.rivals ?? [])],
          }
        : { ...s, q },
    );
  }
  const looks = new Map<string, PageOneLook>();
  for (const l of i.looks) {
    const q = l.q.toLowerCase().replace(/\s+/g, ' ').trim();
    if (i.now - l.at <= LOOK_GOOD_FOR && l.results.length >= 5 && l.at > (looks.get(q)?.at ?? 0)) looks.set(q, l);
  }

  const wordsIn = (p: { page: string; title: string }) => wordsOf(`${p.title} ${p.page.replace(/[-_/]/g, ' ')}`);
  const lines = [...i.own.map(wordsIn), ...(i.about ?? []).map(wordsOf), ...[...mine].map(wordsOf)];
  const used = new Map<string, number>();
  for (const w of lines.flat()) used.set(w, (used.get(w) ?? 0) + 1);

  const groups: Array<{ wish: Wish; searches: ToolSearch[] }> = [];
  let wishes = 0;
  for (const s of [...best.values()].sort(
    (a, b) => people(b) - people(a) || a.q.length - b.q.length || a.q.localeCompare(b.q),
  )) {
    const wish = wishOf(s.q);
    if (!wish) continue;
    if (!mine.has(s.q) && ((s.difficulty ?? 100) > IN_REACH || ownSubject(wish.about, used, lines.length) < OURS))
      continue;
    wishes++;
    const g = groups.find((x) => x.wish.word === wish.word && sameWish(x.wish.about, wish.about));
    if (g) g.searches.push(s);
    else groups.push({ wish, searches: [s] });
  }

  const own = i.own.map((p) => ({
    ...p,
    words: wordsIn(p),
    kind: kindOf({ url: `https://${i.domain}${p.page}`, title: p.title }),
  }));
  const seenFor = (searches: ToolSearch[], make: Make): PageOneSeen | null => {
    const look = searches.map((s) => looks.get(s.q)).find((l) => l !== undefined);
    if (!look) return null;
    const kinds = kindsOf(look.results);
    const first = look.results.slice(0, kinds.length).map((r, k) => {
      const host = hostOf(r.url);
      return {
        url: r.url,
        host,
        title: r.title,
        kind: kinds[k]!,
        ...(host === i.domain || host.endsWith(`.${i.domain}`) ? { you: true as const } : {}),
      };
    });
    return { q: look.q, at: look.at, n: kinds.filter((k) => k === make).length, of: kinds.length, kinds, first };
  };
  const plan: ToolPlan = { read: best.size, wishes, ideas: [], have: [], no: [] };
  for (const { wish, searches } of groups) {
    const top = searches[0]!;
    const has = own.find(
      (p) =>
        (p.kind === 'tool' || p.kind === 'template') &&
        (p.kind === 'tool') === (wish.make === 'tool') &&
        covers(p.words, wish.about),
    );
    const seen = seenFor(searches, wish.make);
    if (has) {
      plan.have.push({ id: idOf(wish), page: has.page, q: top.q, word: wish.word, seen });
      continue;
    }
    if (seen) {
      const most = Math.max(...seen.first.map((r) => seen.first.filter((x) => x.host === r.host).length));
      if (seen.n < A_FEW || most >= 4) {
        plan.no.push({ ...seen, word: wish.word, why: seen.n < A_FEW ? 'other' : 'one site' });
        continue;
      }
    }
    const shown = searches.reduce((a, s) => a + (s.shown ?? 0), 0);
    const typed = searches.map((s) => s.volume ?? null).filter((v): v is number => v !== null);
    const volume = typed.length ? Math.max(...typed) : null;
    if (shown < SHOWN_LEAST && (volume === null || volume < TYPED_LEAST)) continue;
    const near = searches
      .filter((s) => s.page && s.page !== '/' && s.place !== null && s.place <= NEAR)
      .sort((a, b) => (b.shown ?? 0) - (a.shown ?? 0) || a.place! - b.place!)[0];
    const placed = searches.filter((s) => s.place !== null).sort((a, b) => (b.shown ?? 0) - (a.shown ?? 0))[0];
    const plain = searches.find((s) => signOf(s.q) !== 'work-out') ?? top;
    const rival = searches
      .flatMap((s) => (s.rivals ?? []).map((r) => ({ ...r, q: s.q })))
      .sort((a, b) => a.place - b.place || a.host.localeCompare(b.host))[0];
    plan.ideas.push({
      id: idOf(wish),
      make: wish.make,
      word: wish.word,
      name: nameOf(plain.q, wish.word),
      searches,
      shown,
      volume,
      difficulty: searches.find((s) => s.difficulty !== null && s.difficulty !== undefined)?.difficulty ?? null,
      seen,
      usual: usualFor(wish.sign, wish.make, i.live),
      page: near?.page ?? null,
      place: placed?.place ?? null,
      rival: rival ?? null,
      smaller: null,
    });
  }
  plan.ideas.sort((a, b) => worthOf(b) - worthOf(a) || a.id.localeCompare(b.id));
  return plan;
}

export interface Sizes {
  you: number | null;
  placeOf: (host: string) => number | null;
}

export function smallerOnes(seen: PageOneSeen, make: Make, sizes: Sizes): number | null {
  if (sizes.you === null) return null;
  return seen.first.filter((r) => r.kind === make && !r.you && (sizes.placeOf(r.host) ?? 0) > sizes.you!).length;
}

export function withSizes(plan: ToolPlan, sizes: Sizes): ToolPlan {
  const ideas = plan.ideas.map((i) => (i.seen ? { ...i, smaller: smallerOnes(i.seen, i.make, sizes) } : i));
  return { ...plan, ideas: ideas.sort((a, b) => worthOf(b) - worthOf(a) || a.id.localeCompare(b.id)) };
}

export const likely = (idea: Pick<ToolIdea, 'seen' | 'usual'>): boolean =>
  idea.seen !== null || idea.usual.n > idea.usual.of / 2;

export function worthOf(
  idea: Pick<ToolIdea, 'shown' | 'volume' | 'difficulty' | 'place' | 'seen' | 'usual' | 'smaller'>,
): number {
  const near = idea.place !== null && idea.place <= NEAR;
  const hard =
    idea.difficulty === null
      ? 0.05
      : idea.difficulty < 15
        ? 0.12
        : idea.difficulty < 30
          ? 0.07
          : idea.difficulty < 50
            ? 0.03
            : 0.01;
  const room = idea.smaller === null ? 1 : idea.smaller > 1 ? 1.6 : idea.smaller ? 1.2 : 0.6;
  return (
    (Math.max(idea.shown, (idea.volume ?? 0) * 0.9) / 30) *
    hard *
    (near ? 2 : 1) *
    room *
    (idea.seen ? 1 : likely(idea) ? 0.7 : 0.2)
  );
}
