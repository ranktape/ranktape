import type { Cited, PlaceFrom, RaceRow, Taken } from '@ranktape/shared/src/race';
import { hostOf } from '@ranktape/engine';

const DAY = 86_400_000;
export const MOVE_DAYS = 28;
const STEP = 1;
const OTHER_STEP = 3;
const MOST_TAKEN = 50;

const SMALL = new Set(
  'a an and are as at be best by can do does for from free good how i in is it me my of on online or that the to top use vs what when where which who why will with you your'.split(
    ' ',
  ),
);
export const words = (s: string): string[] => [
  ...new Set(
    (
      s
        .toLowerCase()
        .normalize('NFKC')
        .match(/[\p{L}\p{N}]+/gu) ?? []
    )
      .filter((w) => w.length > 1 && !SMALL.has(w))
      .map((w) =>
        w.length > 3 && w.endsWith('ies')
          ? `${w.slice(0, -3)}y`
          : w.length > 3 && w.endsWith('s') && !w.endsWith('ss')
            ? w.slice(0, -1)
            : w,
      ),
  ),
];

export function threeMoves(rows: RaceRow[], start: string | null): string[] {
  const chase = rows.filter((r) => r.fits && r.side !== 'ahead');
  const first = chase.find((r) => r.q === start);
  const out: RaceRow[] = first ? [first] : [];
  for (const r of [...chase.filter((x) => x.reach || x.smaller), ...chase]) {
    if (out.length >= 3) break;
    const mine = new Set(words(r.q));
    const same = out.some((o) => {
      if (o === r || (r.page && o.page === r.page)) return true;
      if (r.rivals[0]?.page && o.rivals.some((x) => x.page && x.page === r.rivals[0]!.page)) return true;
      const theirs = words(o.q);
      const shared = theirs.filter((w) => mine.has(w)).length;
      return shared === theirs.length || shared === mine.size;
    });
    if (!same) out.push(r);
  }
  return out.map((r) => r.q);
}

export interface Read {
  question: string;
  sources: string[];
}

export function citedFor(q: string, reads: Read[], own: string, rivals: string[]): Cited | null {
  const want = words(q);
  if (!want.length) return null;
  const closed = [own, ...rivals];
  const by = new Map<string, Map<string, Cited>>();
  const asked = new Map<string, number>();
  for (const r of reads) {
    const has = new Set(words(r.question));
    if (!want.every((w) => has.has(w))) continue;
    asked.set(r.question, (asked.get(r.question) ?? 0) + 1);
    const pages = by.get(r.question) ?? new Map<string, Cited>();
    for (const page of new Set(r.sources)) {
      const host = hostOf(page).replace(/^www\./, '');
      if (!host || closed.some((h) => host === h || host.endsWith(`.${h}`))) continue;
      const had = pages.get(page) ?? { host, page, times: 0, of: 0, question: r.question };
      had.times++;
      pages.set(page, had);
    }
    by.set(r.question, pages);
  }
  let best: Cited | null = null;
  for (const [question, pages] of by) {
    for (const p of pages.values()) {
      p.of = asked.get(question)!;
      if (
        p.times >= 2 &&
        (!best || p.times > best.times || (p.times === best.times && p.times / p.of > best.times / best.of))
      )
        best = p;
    }
  }
  return best;
}

export interface Stand {
  place: number | null;
  from: PlaceFrom | null;
}
export type TakenDoc = Record<string, Stand & { at: number }>;

export function takeOn(doc: TakenDoc, r: Pick<RaceRow, 'q' | 'you'>, now: number): TakenDoc {
  if (doc[r.q]) return doc;
  const next = { ...doc, [r.q]: { at: now, place: r.you?.place ?? null, from: r.you?.from ?? null } };
  const keep = Object.entries(next)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MOST_TAKEN);
  return Object.fromEntries(keep);
}

export function cameOf(doc: TakenDoc, stand: (q: string) => Stand | undefined, now: number): Taken[] {
  const judge = (was: Stand, here: Stand | undefined, at: number): Taken['came'] => {
    if (now - at < MOVE_DAYS * DAY) return 'early';
    if (!here) return 'unknown';
    if (here.place === null || was.place === null)
      return here.place === was.place ? 'same' : was.place === null ? 'up' : 'down';
    const step = was.from === here.from ? STEP : OTHER_STEP;
    return here.place <= was.place - step ? 'up' : here.place >= was.place + step ? 'down' : 'same';
  };
  return Object.entries(doc)
    .map(([q, t]) => ({ q, at: t.at, was: t.place, now: stand(q)?.place ?? null, came: judge(t, stand(q), t.at) }))
    .sort((a, b) => b.at - a.at || a.q.localeCompare(b.q));
}
