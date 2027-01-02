/**
 * Rewind: how a website was built, from its first day, read from old copies of the web
 * (apps/server/src/rewind). The shapes both sides use, and the one question it is all for: what did it have
 * when it was as old as yours is now?
 *
 * Every date is "seen by then", never "made on": a copy of the web is taken about once a month, and a page
 * nobody linked to can wait for years before a copy holds it.
 */

export interface RewindPart {
  /** one of KINDS (apps/server/src/rewind/kinds.ts), or null: a part with a name of its own */
  kind: string | null;
  name: string;
  /** the month it was first seen, and how old the site was */
  at: string;
  age: number;
  /** the last month we looked and it wasn't there; null when it was there from the start */
  not: string | null;
  /**
   * how many of its pages were known by then: [age, pages], only where it changed. 0: a section of its first
   * page
   */
  grew: Array<[age: number, pages: number]>;
  /** a few of its pages: whole addresses */
  eg: string[];
}

export interface RewindWords {
  at: string;
  age: number;
  /** the title in the browser's tab, and the big words on the page */
  title: string;
  big: string;
}

export interface Rewind {
  site: string;
  born: string;
  /** the month of the newest copy it was seen in, and its age then */
  last: string;
  age: number;
  /** copies looked in, and copies that hold it */
  looked: number;
  seen: number;
  parts: RewindPart[];
  words: RewindWords[];
  /** its own pages known by then */
  size: Array<[age: number, pages: number]>;
  /** its place among all websites by how well known it is on the web; 1 is the best known */
  place: Array<[age: number, place: number]>;
  /** more pages than we read: the numbers are "at least" */
  big: boolean;
  /**
   * the questions of a visitor it answered about a year in (launches.ts); null when no copy shows its first
   * page then
   */
  year: string[] | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m: string): string => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** An age the way people say it: months until two years, then years and halves. */
export function ageOf(months: number): string {
  if (months <= 0) return 'the start';
  if (months < 24) return `${months} month${months === 1 ? '' : 's'}`;
  const half = Math.round(months / 6) / 2;
  return `${Math.floor(half)}${half % 1 ? '½' : ''} years`;
}

export function monthAfter(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const all = y * 12 + m - 1 + n;
  return `${Math.floor(all / 12)}-${String((all % 12) + 1).padStart(2, '0')}`;
}
/** Whole months from one to the other. */
export function monthsBetween(a: string, b: string): number {
  const [ay, am] = a.split('-').map(Number) as [number, number];
  const [by, bm] = b.split('-').map(Number) as [number, number];
  return (by - ay) * 12 + bm - am;
}

/** The last thing known at an age, from a list in order. */
export function by<T>(list: Array<[number, T]>, age: number): T | null {
  let found: T | null = null;
  for (const [a, v] of list) {
    if (a > age) break;
    found = v;
  }
  return found;
}

/**
 * What a first page said it was, in one line: its big words, or its title without its own name when the big
 * words are only that name ("Carrd" says nothing; "Simple, free, fully responsive one-page sites" does).
 */
export function saysOf(w: Pick<RewindWords, 'title' | 'big'>, site: string): string {
  const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const label = bare(site.split('.')[0]!);
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  const big = w.big.trim();
  if (words(big) >= 3) return big;
  const parts = w.title
    .split(/\s+[-–—|:·•]\s+|\s*[|]\s*|:\s+/)
    .map((x) => x.trim())
    .filter((x) => x && bare(x) !== label);
  return parts.filter((x) => words(x) >= 3).sort((a, b) => b.length - a.length)[0] ?? (big || w.title.trim());
}

export interface AtAge {
  /** younger than that when we last saw it: there is no such day yet */
  known: boolean;
  parts: Array<{ kind: string | null; name: string; pages: number; eg: string[] }>;
  words: RewindWords | null;
  pages: number;
  place: number | null;
}

/** What it had when it was this old. */
export function atAge(r: Rewind, age: number): AtAge {
  return {
    known: age <= r.age,
    parts: r.parts
      .filter((p) => p.age <= age)
      .map((p) => ({ kind: p.kind, name: p.name, pages: by(p.grew, age) ?? 1, eg: p.eg })),
    words: r.words.filter((w) => w.age <= age).at(-1) ?? null,
    pages: by(r.size, age) ?? 0,
    place: by(r.place, age),
  };
}

/** What came after that age, soonest first. */
export const nextAfter = (r: Rewind, age: number): RewindPart[] =>
  r.parts.filter((p) => p.age > age).sort((a, b) => a.age - b.age);

/** One thing a site can build, and who of the others had it when they were as old as you are. */
export interface RewindMove {
  kind: string;
  name: string;
  /** what it is, as it reads after "they had" */
  line: string;
  /** the question in a visitor's head it answers */
  asks: string;
  /** yours: how old you were when we first knew it, or null when you don't have it */
  yours: number | null;
  /** everybody who has it, youngest at the time first */
  who: Array<{ host: string; name: string; age: number; at: string; pages: number; eg: string[] }>;
  /** how many had it by your age, and how many more made it in the year after */
  had: number;
  soon: number;
}

/**
 * One question of a visitor, and what the first page does with it: answers it, or only has a page for it
 * somewhere.
 */
export interface Asked {
  kind: string;
  asks: string;
  name: string;
  yours: 'said' | 'page' | null;
  /** the page of yours that does, when the first page doesn't lead there: "/faq" */
  at?: string;
  /** what on the first page answers it: “$9 a month”, or the page it leads to, "/pricing" */
  by?: string;
}
export interface FirstPage {
  /**
   * read, still being read, without its words (drawn in the browser, and its code doesn't tell them), or it
   * could not be opened
   */
  is: 'read' | 'reading' | 'empty' | 'shut';
  why?: string;
  /** its words are drawn in the browser, and were read out of its code */
  drawn?: true;
  asks: Asked[];
}

/** Moves nobody can simply decide to make, or that say nothing about growing. Shown on a story, never advised. */
export const NOT_ADVISED = new Set(['jobs', 'press', 'about', 'made', 'teams', 'shop', 'langs', 'features', 'video']);

/**
 * Every move the others made, the ones you are behind on first. Between two that about as many of them made,
 * the page somebody can come across in a search goes before the one only your users will see.
 */
export function movesOf(
  age: number,
  yours: Map<string, number>,
  others: Array<{ host: string; name: string; tape: Rewind }>,
  lines: Record<string, { name: string; line: string; asks: string; found?: boolean }>,
): RewindMove[] {
  const moves: RewindMove[] = [];
  for (const [kind, { name, line, asks }] of Object.entries(lines)) {
    const who = others
      .flatMap(({ host, name: n, tape }) => {
        const p = tape.parts.find((x) => x.kind === kind);
        return p
          ? [{ host, name: n, age: p.age, at: p.at, pages: by(p.grew, age) ?? p.grew.at(-1)?.[1] ?? 1, eg: p.eg }]
          : [];
      })
      .sort((a, b) => a.age - b.age);
    const own = yours.get(kind) ?? null;
    if (!who.length && own === null) continue;
    moves.push({
      kind,
      name,
      line,
      asks,
      yours: own,
      who,
      had: who.filter((w) => w.age <= age).length,
      soon: who.filter((w) => w.age > age && w.age <= age + 12).length,
    });
  }
  const need = (m: RewindMove) =>
    m.yours !== null
      ? -2
      : NOT_ADVISED.has(m.kind)
        ? -1
        : m.had * 2 + m.soon && m.had * 2 + m.soon + (lines[m.kind]!.found ? 2.5 : 0);
  return moves.sort((a, b) => need(b) - need(a) || b.had - a.had || (a.who[0]?.age ?? 999) - (b.who[0]?.age ?? 999));
}

/**
 * What comes before a move's `line`, in words that are true: "At your age, 3 of 4 had". Nobody was ever at
 * your age when all who have it are younger than you, and what they made later isn't said as if they had it.
 */
export function leadOf(m: RewindMove, age: number, told: Array<{ host: string; name: string; age: number }>): string {
  const n = m.had || m.soon;
  const some = n === told.length ? (n === 1 ? told[0]!.name : n === 2 ? 'both' : `all ${n}`) : `${n} of ${told.length}`;
  if (!m.had) return `Within a year from your age, ${some} made`;
  const younger = m.who.every((w) => w.age > age || (told.find((o) => o.host === w.host)?.age ?? 0) < age);
  return younger ? `Younger than you, ${some} already ${n === 1 ? 'has' : 'have'}` : `At your age, ${some} had`;
}

/** What to hand the owner's AI: one page of this kind, only if it fits, with something only they can say. */
export function rewindAsk(domain: string, age: number, m: RewindMove): string {
  const them = m.who
    .slice(0, 4)
    .map(
      (w) =>
        `${w.host} (seen by ${monthName(w.at)}, ${w.age ? `when it was ${ageOf(w.age)} old` : 'from its first month'})${w.eg[0] ? `: ${w.eg[0]}` : ''}`,
    )
    .join('\n');
  const mine =
    m.yours === null
      ? `First tell me if this fits what I really offer. If it doesn't, stop there and say why. If it does, make one page of this kind for my site, with something only we can say.`
      : `I have something like it already. Open mine and theirs, tell me what theirs answers that mine doesn't, and make mine better. Don't start a second one.`;
  return [
    `${domain} is ${ageOf(age)}${age ? ' old' : ''}. When other websites were young, they built ${m.line}. It answers the question "${m.asks}"`,
    `Open these, to see how they did it:\n${them}`,
    `${mine} Never copy their words. Never make up a fact, a number or a customer. Never add pages by the dozen. Keep my design exactly as it is. Work on a local branch and show me before it goes live.`,
  ].join('\n\n');
}

/** The one to make first: you lack it, and somebody like you had it at your age or soon after. */
export const firstMove = (moves: RewindMove[]): RewindMove | null =>
  moves.find((m) => m.yours === null && !NOT_ADVISED.has(m.kind) && m.had + m.soon > 0) ?? null;
