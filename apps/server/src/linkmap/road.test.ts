import { describe, expect, test } from 'bun:test';
import type { Link } from './book';
import { findRoad, holds } from './road';

/** A made-up web, and the shortest way worked out the slow way: every website, one step at a time. */
class Web {
  out: Uint32Array[];
  constructor(sites: number, seed: number, per: number) {
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    this.out = Array.from({ length: sites }, (_, i) => {
      const to = new Set<number>();
      for (let k = Math.floor(rnd() ** 2 * per); k > 0; k--) to.add(Math.floor(rnd() ** 2 * sites));
      to.delete(i);
      return Uint32Array.from([...to].sort((a, b) => a - b));
    });
  }
  links = async (id: number, keep = 10_000): Promise<{ count: number; kept: Link[] }> => {
    const all = this.out
      .flatMap((to, from) => (holds(to, id) ? [{ id: from, share: 1 / to.length }] : []))
      .sort((a, b) => b.share - a.share);
    return { count: all.length, kept: all.slice(0, keep) };
  };
  slow(from: number, to: number): number | null {
    const dist = new Map([[from, 0]]);
    for (const q = [from]; q.length; ) {
      const at = q.shift()!;
      if (at === to) return dist.get(at)!;
      for (const n of this.out[at]!) if (!dist.has(n)) dist.set(n, dist.get(at)! + 1) && q.push(n);
    }
    return null;
  }
}

describe('the shortest road', () => {
  test('is as short as the slow way finds it, on 600 questions, and every step on it is a link that exists', async () => {
    let long = 0;
    for (const [seed, per] of [
      [3, 5],
      [17, 9],
      [40, 3],
    ] as const) {
      const web = new Web(220, seed, per);
      for (let q = 0; q < 200; q++) {
        const [a, b] = [(q * 37 + seed) % 220, (q * 101 + 7) % 220];
        const found = await findRoad(web, web.out[a]!, a, b, { wide: 1e6, far: 40 });
        const slow = web.slow(a, b);
        expect(found.sure).toBe(true);
        expect(found.road ? found.road.length - 1 : null).toBe(slow);
        if (!found.road) continue;
        long = Math.max(long, slow!);
        expect([found.road[0], found.road.at(-1)]).toEqual([a, b]);
        for (let i = 1; i < found.road.length; i++)
          expect(holds(web.out[found.road[i - 1]!]!, found.road[i]!)).toBe(true);
      }
    }
    expect(long).toBeGreaterThan(4);
  });
  test('a layer that was cut may miss a shorter one, so it never says it is sure; its road still exists', async () => {
    const web = new Web(400, 23, 8);
    let cut = 0;
    for (let q = 0; q < 120; q++) {
      const [a, b] = [(q * 7) % 400, (q * 131 + 3) % 400];
      const found = await findRoad(web, web.out[a]!, a, b, { wide: 2, far: 9 });
      const slow = web.slow(a, b);
      if (found.sure) expect(found.road ? found.road.length - 1 : null).toBe(slow);
      else cut++;
      if (found.road) {
        // Up to three links nothing shorter can have been missed: who links to the end was read whole.
        if (found.road.length <= 4) expect(found.sure).toBe(true);
        expect(found.road.length - 1).toBeGreaterThanOrEqual(slow!);
        for (let i = 1; i < found.road.length; i++)
          expect(holds(web.out[found.road[i - 1]!]!, found.road[i]!)).toBe(true);
      }
    }
    expect(cut).toBeGreaterThan(10);
  });
  test('the website that gives most stands on it, and never one that is to be left out', async () => {
    // 0 links to 1, 2 and 3; each of them to 9. 1 links to nobody else, so its link says most.
    const web = new Web(10, 1, 0);
    web.out[0] = Uint32Array.of(1, 2, 3);
    web.out[1] = Uint32Array.of(9);
    web.out[2] = Uint32Array.of(4, 5, 9);
    web.out[3] = Uint32Array.of(4, 5, 6, 9);
    const all = await findRoad(web, web.out[0], 0, 9);
    expect([all.road, all.ways, all.sure]).toEqual([[0, 1, 9], 3, true]);
    expect((await findRoad(web, web.out[0], 0, 9, { skip: async () => new Set([1]) })).road).toEqual([0, 2, 9]);
    // Which of those who are as near is worth showing is asked for, strongest first.
    let asked: number[] = [];
    expect((await findRoad(web, web.out[0], 0, 9, { last: async (ids) => ((asked = ids), 3) })).road).toEqual([
      0, 3, 9,
    ]);
    expect(asked).toEqual([1, 2, 3]);
  });
  test('linked only by those who may not stand on a road is a reason of its own', async () => {
    const web = new Web(6, 1, 0);
    web.out[0] = Uint32Array.of(1);
    web.out[2] = Uint32Array.of(5);
    web.out[3] = Uint32Array.of(5);
    expect(await findRoad(web, web.out[0], 0, 5, { skip: async (ids) => new Set(ids) })).toMatchObject({
      road: null,
      sure: true,
      lists: true,
    });
    // One of them may, and nobody links to that one: too far, and not because of lists.
    const far = await findRoad(web, web.out[0], 0, 5, { skip: async () => new Set([3]) });
    expect([far.road, far.lists]).toEqual([null, undefined]);
  });
  test('the same website, a direct link, and one nobody links to', async () => {
    const web = new Web(4, 1, 0);
    web.out[0] = Uint32Array.of(1);
    expect((await findRoad(web, web.out[0], 0, 0)).road).toEqual([0]);
    expect((await findRoad(web, web.out[0], 0, 1)).road).toEqual([0, 1]);
    expect(await findRoad(web, web.out[0], 0, 3)).toMatchObject({ road: null, sure: true });
  });
});
