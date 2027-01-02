import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { buildOutward, hasOutward, Outward, OutWriter, putVar } from './outward';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-out-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const answers = (text: string): typeof fetch =>
  (async () => {
    const all = gzipSync(text);
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;

/** A web with giants, lonely websites and long gaps, the same every time. */
function made(sites: number): Map<number, number[]> {
  let seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const out = new Map<number, number[]>();
  for (let i = 0; i < sites; i++) {
    const many = i === 70 || i === 130 ? 30_000 : rnd() < 0.4 ? 0 : Math.floor(rnd() ** 3 * 60);
    const to = new Set<number>();
    while (to.size < many) to.add(Math.floor(rnd() * 126_000_000));
    if (to.size)
      out.set(
        i,
        [...to].sort((a, b) => a - b),
      );
  }
  return out;
}

describe('where every website leads', () => {
  test('small and large numbers come back as they were', () => {
    const b = new Uint8Array(16);
    for (const n of [0, 1, 127, 128, 300, 16_384, 126_131_365, 4_000_000_000]) {
      const long = putVar(b, 0, n);
      let [back, by] = [0, 1];
      for (let i = 0; i < long; i++, by *= 128) back += (b[i]! & 127) * by;
      expect(back).toBe(n);
    }
  });
  test('every list is read back whole: giants, the neighbours of giants, and those that link to nobody', async () => {
    const web = made(300);
    const w = new OutWriter(dir);
    for (const [from, to] of web) w.put(from, Uint32Array.from([...to, 0, 0]), to.length);
    w.end(300);
    const o = new Outward(dir);
    for (let i = 0; i < 300; i++) expect([...(await o.links(i)).ids]).toEqual(web.get(i) ?? []);
    const cut = await o.links(130, 500);
    expect([cut.count, cut.ids.length, [...cut.ids]]).toEqual([30_000, 500, web.get(130)!.slice(0, 500)]);
    await o.close();
  });
  test('it is made from the public list, and is not there until it is whole', async () => {
    const said: string[] = [];
    const made = await buildOutward(dir, 'm', 5, { fetcher: answers('0\t1\n0\t4\n2\t0\n4\t0\n4\t1\n4\t3\n') }, (s) =>
      said.push(s),
    );
    expect(made.links).toBe(6);
    const o = new Outward(dir);
    expect(await Promise.all([0, 1, 2, 3, 4].map(async (i) => [...(await o.links(i)).ids]))).toEqual([
      [1, 4],
      [],
      [0],
      [],
      [0, 1, 3],
    ]);
    await o.close();
  });
  test('a list out of order, or of another map, leaves nothing behind', async () => {
    for (const bad of ['2\t0\n1\t0\n', '0\t3\n0\t1\n', '0\t9\n']) {
      await expect(buildOutward(dir, 'm', 5, { fetcher: answers(bad) })).rejects.toThrow();
      expect(hasOutward(dir)).toBe(false);
      expect(existsSync(join(dir, 'out.bin.making'))).toBe(false);
    }
  });
});
