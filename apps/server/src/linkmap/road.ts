import type { Book } from './book';

/**
 * The shortest road from one website to another, along links that exist on the public map: does Hacker News
 * link to somebody who links to you?
 *
 * Nobody can walk 1.5 billion links while a person waits, so both ends help. Where the road starts, every
 * website it links to is read once. Then we go backwards from the one asked about: who links to it, who links
 * to those, and at each turn we look whether the start already knows one of them. A turn reads the strongest
 * `wide` of a layer; the first layers of nearly every website are smaller than that, and then the answer is
 * the shortest there is. When a shorter road could have been missed, because a layer before was cut, `sure`
 * is false, and the words must say "at most".
 */
export interface Found {
  /** the websites on the road, both ends with them; null when none was found */
  road: number[] | null;
  /** nothing shorter exists: no layer on the way was cut */
  sure: boolean;
  /** how many roads of this length lead there through a different last website */
  ways: number;
  /** lists read from the disk */
  reads: number;
  /** whoever links to the end may not stand on a road: lists and machines, nobody else */
  lists?: boolean;
}

interface RoadOptions {
  /** websites read in one layer */
  wide?: number;
  /** links on the longest road looked for */
  far?: number;
  /**
   * may not stand on the road between the two ends: machines that serve files, farms, names nobody wants to
   * read
   */
  skip?: (ids: number[]) => Promise<Set<number>>;
  /** of the websites the start leads to, all as near to the end: which one is worth showing */
  last?: (ids: number[]) => Promise<number>;
  /** lists asked for together */
  together?: number;
}

/** Is it in this list, which is in order? */
export function holds(sorted: Uint32Array, id: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = sorted[mid]!;
    if (v === id) return true;
    if (v < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

interface Node {
  id: number;
  /** the next website on the way to the end */
  to: Node | null;
  /** how much of its own strength came down to the end along this road */
  weight: number;
}

export async function findRoad(
  book: Pick<Book, 'links'>,
  leads: Uint32Array,
  from: number,
  to: number,
  o: RoadOptions = {},
): Promise<Found> {
  const wide = o.wide ?? 100;
  const far = o.far ?? 6;
  const together = o.together ?? 12;
  if (from === to) return { road: [from], sure: true, ways: 1, reads: 0 };
  if (holds(leads, to)) return { road: [from, to], sure: true, ways: 1, reads: 0 };
  const seen = new Set<number>([to]);
  let layer: Node[] = [{ id: to, to: null, weight: 1 }];
  // Every road shorter than the one looked for now was looked at, and there is none.
  let sure = true;
  // Everybody who stands in this layer is in it.
  let whole = true;
  let reads = 0;
  for (let long = 2; long <= far && layer.length; long++) {
    const next: Node[] = [];
    const met: Node[] = [];
    let all = whole;
    for (let i = 0; i < layer.length; i += together) {
      const lists = await Promise.all(
        layer.slice(i, i + together).map(async (node) => ({ node, ...(await book.links(node.id)) })),
      );
      reads += lists.length;
      for (const { node, count, kept } of lists) {
        if (kept.length < count) all = false;
        for (const l of kept) {
          if (l.id === from || seen.has(l.id)) continue;
          seen.add(l.id);
          (holds(leads, l.id) ? met : next).push({ id: l.id, to: node, weight: node.weight * l.share });
        }
      }
    }
    /** The strongest that may stand on a road. `left`: somebody who might have was not looked at. */
    const pick = async (list: Node[], most: number): Promise<{ out: Node[]; left: boolean }> => {
      list.sort((a, b) => b.weight - a.weight || a.id - b.id);
      const out: Node[] = [];
      let i = 0;
      // Eight times as many were looked through, mostly rubbish: whatever is left isn't worth more reading.
      for (; i < list.length && out.length < most && i <= most * 8; i += most) {
        const some = list.slice(i, i + most);
        const bad = o.skip ? await o.skip(some.map((n) => n.id)) : null;
        out.push(...some.filter((n) => !bad?.has(n.id)));
      }
      return { out: out.slice(0, most), left: i < list.length || out.length > most };
    };
    const { out: ends } = await pick(met, 60);
    if (ends.length) {
      const chosen = o.last && ends.length > 1 ? await o.last(ends.map((n) => n.id)) : ends[0]!.id;
      const best = ends.find((n) => n.id === chosen)!;
      const road = [from];
      for (let n: Node | null = best; n; n = n.to) road.push(n.id);
      return { road, sure, ways: met.length, reads };
    }
    sure &&= all;
    const { out, left } = await pick(next, wide);
    if (long === 2 && !out.length && !left) return { road: null, sure, ways: 0, reads, lists: next.length > 0 };
    layer = out;
    whole = !left;
  }
  return { road: null, sure: sure && whole, ways: 0, reads };
}
