import type { Book } from './book';

export interface Found {
  road: number[] | null;
  sure: boolean;
  ways: number;
  reads: number;
  lists?: boolean;
}

interface RoadOptions {
  wide?: number;
  far?: number;
  skip?: (ids: number[]) => Promise<Set<number>>;
  last?: (ids: number[]) => Promise<number>;
  together?: number;
}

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
  to: Node | null;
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
  let sure = true;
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
    const pick = async (list: Node[], most: number): Promise<{ out: Node[]; left: boolean }> => {
      list.sort((a, b) => b.weight - a.weight || a.id - b.id);
      const out: Node[] = [];
      let i = 0;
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
