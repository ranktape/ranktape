import { monthsBetween, type Rewind, type RewindPart, type RewindWords } from '../../../../packages/shared/src/rewind';
import { A_YEAR_IN } from '../../../../packages/shared/src/launches';
import { answeredBy } from './asks';
import type { Front } from './front';
import { isSection, KINDS, kindOf, partOf, plain, type Kind, type Page } from './kinds';

/**
 * From what each old copy holds of one website to the story of how it was built. Nothing here reads anything:
 * it is given the copies in order, and the same copies always tell the same story.
 */

/** One copy of the web, as far as one website goes. */
export interface Copy {
  no: number;
  month: string;
  pages: Page[];
  /** pages the site had in this copy, when it was too big to read every line; else the length of `pages` */
  about?: number;
  front?: Front | null;
}

/** A part with a name of its own is worth showing from this many pages. */
const OWN_PART = 8;
/**
 * A site with this many parts that its own front page never leads to is full of its users' pages
 * (cal.com/somebody). Those are people, not moves: they are counted together, and never named.
 */
const STRANGERS = 12;
/**
 * On such a site the front page can lead to a user too, shown for a month or two (typefully.com/somebody).
 * What it leads to in this many copies is the makers' own (linear.app/method).
 */
const LED_IN = 3;
/** Pages about people. Their addresses are shown only when the site's own front page leads there. */
const PEOPLE = new Set<Kind | null>(['made', 'about', 'jobs', 'community', 'wishes', 'stories', null]);
/** A site nobody saw for this long came back as another one: the name was let go, and somebody else took it. */
const AWAY = 20;
/** What a page says when nobody lives there. */
export const EMPTY =
  /\b(domain (name )?(is |may be )?for sale|buy this domain|parked|hugedomains|godaddy|sedo|dan\.com|afternic|namecheap|default web ?page|apache2? (ubuntu )?default|welcome to nginx|coming soon - |index of \/|account suspended|under construction)\b/i;

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Words any website's title may hold: sharing one of them says nothing about who owns it. */
const ANYBODY = new Set(
  'about best build business company free from home homepage hosting index into make more online page platform portal simple site software that this tool tools welcome website with your'.split(
    ' ',
  ),
);
const wordsOf = (f: Front): string[] =>
  `${f.title} ${f.big}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !ANYBODY.has(w));
/** Fewer pages than this on one side of a change say too little. */
const ENOUGH_PAGES = 5;

/**
 * The last time the name got a new owner, or 0. From one copy to the next, nothing lives on: hardly any
 * address of its own seen before is ever seen again (an /about says nothing, everybody has one), and no word
 * of its front pages is either. A website that is only made again keeps some of both. supabase.com was a
 * hosting company's in 2019.
 */
export function* newOwner(copies: Copy[], site: string): Generator<undefined, number, undefined> {
  const label = site.split('.')[0]!;
  /** The first and the last copy that hold each word, or each page. */
  const span = { first: new Map<string, number>(), last: new Map<string, number>() };
  const put = (to: typeof span, id: string, i: number) => {
    if (!to.first.has(id)) to.first.set(id, i);
    to.last.set(id, i);
  };
  copies.forEach((c, i) => c.front && wordsOf(c.front).forEach((w) => put(span, w, i)));
  const fronts = copies.map((c, i) => (c.front && (c.front.title || c.front.big) ? i : -1)).filter((i) => i >= 0);
  // The words first: for nearly every website they settle it, and its thousands of pages needn't be looked
  // at.
  const maybe = copies.flatMap((c, k) => {
    const before = fronts.filter((i) => i < k);
    if (!before.length || before.length === fronts.length || !c.pages.length) return [];
    if (
      label.length >= 4 &&
      before.some((i) => letters(`${copies[i]!.front!.title}${copies[i]!.front!.big}`).includes(letters(label)))
    )
      return [];
    return [...span.first].some(([w, i]) => i < k && span.last.get(w)! >= k) ? [] : [k];
  });
  if (!maybe.length) return 0;
  const everybodys = (p: Page) =>
    p.path.split('/').filter(Boolean).length <= 1 && (plain(p) || kindOf(p, site) !== null);
  const pages = { first: new Map<string, number>(), last: new Map<string, number>() };
  for (const [i, c] of copies.entries()) {
    for (const p of [...c.pages, ...(c.front?.links ?? [])])
      if (!everybodys(p)) put(pages, `${p.door}:${p.path.toLowerCase()}`, i);
    yield;
  }
  for (const k of maybe.reverse()) {
    let [old, fresh, both] = [0, 0, 0];
    for (const [id, i] of pages.first) {
      if (i < k) old++;
      if (pages.last.get(id)! >= k) i < k ? both++ : fresh++;
    }
    if (old >= ENOUGH_PAGES && fresh >= ENOUGH_PAGES && both / Math.min(old, fresh + both) < 0.1) return k;
  }
  return 0;
}

/** Where this website's own story starts: a name often had another owner before. */
export function* startOf(copies: Copy[], site: string): Generator<undefined, number, undefined> {
  let start = yield* newOwner(copies, site);
  let last = -1;
  copies.forEach((c, i) => {
    if (!c.pages.length) return;
    if (last >= 0 && monthsBetween(copies[last]!.month, c.month) > AWAY) start = Math.max(start, i);
    last = i;
    if (c.front && (EMPTY.test(c.front.title) || EMPTY.test(c.front.big))) start = Math.max(start, i + 1);
  });
  return start >= copies.length || !copies.slice(start).some((c) => c.pages.length) ? 0 : start;
}

/** A headline written twice for two sizes of screen is one headline. */
const once = (s: string) => s.replace(/^(.{8,}?)(?:\s+\1)+(?=\s|$)/, '$1');

/** Two lines that say the same, whatever the smileys, the numbers and the dashes do. */
const same = (a: string, b: string) => letters(a).replace(/\d+/g, '') === letters(b).replace(/\d+/g, '');

/**
 * A generator, because a big site's story is a long sum (lib/gently.ts): it stops for a moment after every
 * copy.
 */
export function* tapeOf(
  site: string,
  all: Copy[],
  place: Array<{ month: string; place: number }> = [],
): Generator<undefined, Rewind | null, undefined> {
  const copies = all.slice(yield* startOf(all, site));
  const first = copies.findIndex((c) => c.pages.length > 0);
  if (first < 0) return null;
  const mine = copies.slice(first);
  const born = mine[0]!.month;
  const age = (month: string) => monthsBetween(born, month);
  const held = mine.filter((c) => c.pages.length > 0);
  const last = held.at(-1)!;

  interface Growing {
    kind: Kind | null;
    name: string;
    /** its pages, and the sections of the first page that say it; true when the front page leads there */
    known: Map<string, { page: Page; led: boolean }>;
    /** how many of those are pages */
    pages: number;
    /** the copies whose front page leads there */
    led: Set<number>;
    at: string;
    not: string | null;
    grew: Array<[number, number]>;
  }
  const parts = new Map<string, Growing>();
  const strangers = new Set<string>();
  const size: Array<[number, number]> = [];
  const words: RewindWords[] = [];
  let before: string | null = null;
  // The same page is in many copies: what it is for is worked out once.
  const known = new Map<string, Kind | null>();

  for (const c of held) {
    const a = age(c.month);
    const add = (p: Page, led: boolean) => {
      const id = `${p.door}:${p.path.toLowerCase()}`;
      let kind = known.get(id);
      if (kind === undefined) known.set(id, (kind = kindOf(p, site)));
      if (!kind) {
        if (plain(p)) return;
        const own = partOf(p).toLowerCase();
        // Known by its own name once the front page has led to it; until then it may be somebody's.
        if (!led && !parts.has(own)) {
          strangers.add(own);
          if (strangers.size < STRANGERS) return;
          kind = 'made';
        }
      }
      const key = kind ?? partOf(p).toLowerCase();
      let part = parts.get(key);
      if (!part)
        parts.set(
          key,
          (part = {
            kind,
            name: kind ? KINDS[kind].name : partOf(p),
            known: new Map(),
            pages: 0,
            led: new Set(),
            at: c.month,
            not: before,
            grew: [],
          }),
        );
      if (led) part.led.add(c.no);
      const had = part.known.get(id);
      if (!had) {
        part.known.set(id, { page: p, led });
        if (!isSection(p)) part.pages++;
      } else if (led) had.led = true;
    };
    // What its front page led to that day was there too, whether or not this copy holds it. Read first: it
    // says which parts are the makers' own.
    for (const p of c.front?.links ?? []) add(p, true);
    for (const p of c.pages) add(p, false);
    let own = 1;
    for (const p of parts.values()) {
      if (p.grew.at(-1)?.[1] !== p.pages) p.grew.push([a, p.pages]);
      if (p.kind !== 'made') own += p.pages;
    }
    if ((size.at(-1)?.[1] ?? 0) !== own) size.push([a, own]);
    const f = c.front;
    if (f && (f.title || f.big)) {
      const was = words.at(-1);
      if (!was || !same(`${was.title}${was.big}`, `${f.title}${once(f.big)}`))
        words.push({ at: c.month, age: a, title: f.title, big: once(f.big) });
    }
    before = c.month;
    yield;
  }

  const address = (p: Page) => `https://${p.door ? `${p.door}.` : ''}${site}${p.path}`;
  const told: RewindPart[] = [...parts.values()]
    .filter((p) => p.kind !== null || (p.pages >= OWN_PART && (strangers.size < STRANGERS || p.led.size >= LED_IN)))
    .map((p) => ({
      kind: p.kind,
      name: p.name,
      at: p.at,
      age: age(p.at),
      not: p.not,
      grew: p.grew,
      eg: examples([...p.known.values()], PEOPLE.has(p.kind)).map(address),
    }))
    .sort((x, y) => x.age - y.age || y.grew.at(-1)![1] - x.grew.at(-1)![1]);

  // A year in, told from one copy only: the way the launches it is laid beside were read
  // (shared/src/launches.ts).
  const [from, to] = A_YEAR_IN;
  const year = held
    .filter((c) => c.front && age(c.month) >= from && age(c.month) <= to)
    .sort((x, y) => Math.abs(age(x.month) - 12) - Math.abs(age(y.month) - 12))[0];

  return {
    site,
    born,
    last: last.month,
    age: age(last.month),
    looked: all.length,
    seen: held.length,
    parts: told,
    words,
    size,
    place: place.filter((p) => p.month >= born).map((p) => [age(p.month), p.place]),
    big: held.some((c) => (c.about ?? 0) > c.pages.length),
    year: year ? answeredBy(year.front!, site) : null,
  };
}

/** Three pages to look at: the ones its own front page leads to first, then the ones whose names read best. */
function examples(pages: Array<{ page: Page; led: boolean }>, ledOnly: boolean): Page[] {
  const hard = ({ page, led }: { page: Page; led: boolean }) => {
    const parts = page.path.split('/').filter(Boolean);
    const name = parts.at(-1) ?? '';
    // A code nobody can read says nothing: "/p/8f3a9c", "/blog/page/7". And a page of its own goes before a
    // section.
    return (
      (isSection(page) ? 60 : 0) +
      (led ? -10 : 0) +
      (parts.length <= 1 ? -6 : 0) +
      (/\d{4,}|^[\da-f-]{12,}$|^\d+$|%/.test(name) ? 30 : 0) +
      Math.abs(parts.length - 2) * 4 +
      Math.min(12, name.length / 6)
    );
  };
  return pages
    .filter((p) => p.led || !ledOnly)
    .map((p) => ({ p, n: hard(p) }))
    .sort((a, b) => a.n - b.n)
    .slice(0, 3)
    .map(({ p }) => p.page);
}
