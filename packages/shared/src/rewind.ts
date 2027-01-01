export interface RewindPart {
  kind: string | null;
  name: string;
  at: string;
  age: number;
  not: string | null;
  grew: Array<[age: number, pages: number]>;
  eg: string[];
}

export interface RewindWords {
  at: string;
  age: number;
  title: string;
  big: string;
}

export interface Rewind {
  site: string;
  born: string;
  last: string;
  age: number;
  looked: number;
  seen: number;
  parts: RewindPart[];
  words: RewindWords[];
  size: Array<[age: number, pages: number]>;
  place: Array<[age: number, place: number]>;
  big: boolean;
  year: string[] | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m: string): string => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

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
export function monthsBetween(a: string, b: string): number {
  const [ay, am] = a.split('-').map(Number) as [number, number];
  const [by, bm] = b.split('-').map(Number) as [number, number];
  return (by - ay) * 12 + bm - am;
}

export function by<T>(list: Array<[number, T]>, age: number): T | null {
  let found: T | null = null;
  for (const [a, v] of list) {
    if (a > age) break;
    found = v;
  }
  return found;
}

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
  known: boolean;
  parts: Array<{ kind: string | null; name: string; pages: number; eg: string[] }>;
  words: RewindWords | null;
  pages: number;
  place: number | null;
}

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

export const nextAfter = (r: Rewind, age: number): RewindPart[] =>
  r.parts.filter((p) => p.age > age).sort((a, b) => a.age - b.age);

export interface RewindMove {
  kind: string;
  name: string;
  line: string;
  asks: string;
  yours: number | null;
  who: Array<{ host: string; name: string; age: number; at: string; pages: number; eg: string[] }>;
  had: number;
  soon: number;
}

export interface Asked {
  kind: string;
  asks: string;
  name: string;
  yours: 'said' | 'page' | null;
  at?: string;
  by?: string;
}
export interface FirstPage {
  is: 'read' | 'reading' | 'empty' | 'shut';
  why?: string;
  drawn?: true;
  asks: Asked[];
}

export const NOT_ADVISED = new Set(['jobs', 'press', 'about', 'made', 'teams', 'shop', 'langs', 'features', 'video']);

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

export function leadOf(m: RewindMove, age: number, told: Array<{ host: string; name: string; age: number }>): string {
  const n = m.had || m.soon;
  const some = n === told.length ? (n === 1 ? told[0]!.name : n === 2 ? 'both' : `all ${n}`) : `${n} of ${told.length}`;
  if (!m.had) return `Within a year from your age, ${some} made`;
  const younger = m.who.every((w) => w.age > age || (told.find((o) => o.host === w.host)?.age ?? 0) < age);
  return younger ? `Younger than you, ${some} already ${n === 1 ? 'has' : 'have'}` : `At your age, ${some} had`;
}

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

export const firstMove = (moves: RewindMove[]): RewindMove | null =>
  moves.find((m) => m.yours === null && !NOT_ADVISED.has(m.kind) && m.had + m.soon > 0) ?? null;
