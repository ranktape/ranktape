import type { Road } from '@ranktape/shared/src/road';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Book, bookAgain } from './book';
import { buildBook } from './build';
import { web } from './little-web';
import { buildOutward } from './outward';
import { proofOf } from './proof';
import { closer, ownRoad, roadBetween, roadsAgain, telling } from './roads';

/** A little web round Hacker News, on the real files' shape. Who is where, and why, stands beside each name. */
const LINKS: Record<string, string[]> = {
  'ycombinator.com': [
    'blog-a.com',
    'blog-b.com',
    'fonts-host.googleapis.com',
    'googleapis.com',
    'wordpress.com',
    'maker.dev',
    'list.com',
  ],
  'blog-a.com': ['friend.com', 'rival.com'],
  'blog-b.com': ['rival.com', 'other.com'],
  'maker.dev': ['rival.com', 'rival-two.com', 'other.com'],
  'friend.com': ['mine.com', 'far.com'],
  'googleapis.com': ['mine.com'],
  'wordpress.com': ['mine.com'],
  'list.com': ['rival.com', 'rival-two.com', 'mine.com'],
  'rival.com': [],
  'rival-two.com': [],
  'other.com': [],
  'mine.com': [],
  'far.com': ['further.com'],
  'further.com': [],
  'lonely.com': ['mine.com'],
  'island.com': ['island-two.com'],
  'island-two.com': [],
  'wikipedia.org': ['mine.com'],
};
let home = '';
let book: Book;
const served = (files: Record<string, string>): typeof fetch =>
  (async (url: string) => {
    const all = gzipSync(files[/domain-(\w+)\.txt\.gz$/.exec(url)![1]!]!);
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rt-roads-'));
  const files = web(LINKS, Object.keys(LINKS));
  const fetcher = served(files);
  await buildBook('cc-main-2026-oct-nov-dec', { home, fetcher });
  book = Book.open(join(home, 'cc-main-2026-oct-nov-dec'));
  await buildOutward(book.dir, 'cc-main-2026-oct-nov-dec', book.meta.sites, { fetcher });
  bookAgain(book);
  await roadsAgain();
});
afterAll(async () => {
  bookAgain();
  await roadsAgain();
  await book.close();
  rmSync(home, { recursive: true, force: true });
});
const names = (r: Road | null) => r!.stops?.map((s) => s.host) ?? null;

describe('how far is Hacker News', () => {
  test('news.ycombinator.com is on the map as ycombinator.com, and the road names every website on it', async () => {
    const r = await roadBetween('news.ycombinator.com', 'www.mine.com', { book });
    expect(names(r)).toEqual(['ycombinator.com', 'list.com', 'mine.com']);
    expect(r).toMatchObject({ sure: true, from: 'ycombinator.com', to: 'mine.com' });
    expect(r!.stops!.every((s) => typeof s.gives === 'number')).toBe(true);
  });
  test('machines and hosts of strangers never stand on it, however short it would be', async () => {
    const r = await roadBetween('ycombinator.com', 'mine.com', { book });
    expect(JSON.stringify(r)).not.toMatch(/googleapis|wordpress/);
    // Three more lead there: two that don't count, and the honest one.
    expect(names(await roadBetween('ycombinator.com', 'further.com', { book }))).toEqual([
      'ycombinator.com',
      'blog-a.com',
      'friend.com',
      'far.com',
      'further.com',
    ]);
  });
  test('without a road it says why', async () => {
    const none = async (a: string, b: string) => (await roadBetween(a, b, { book }))!.none;
    expect(await none('ycombinator.com', 'nobody-knows.com')).toBe('to');
    expect(await none('nobody-knows.com', 'mine.com')).toBe('from');
    expect(await none('ycombinator.com', 'lonely.com')).toBe('nobody');
    expect(await none('ycombinator.com', 'island-two.com')).toBe('far');
    expect(await roadBetween('a.com', 'b.com', { book: null })).toBeNull();
  });
  test('who would bring it closer: linked from the start, links to others like it, and not to it yet', async () => {
    const c = (await closer('news.ycombinator.com', 'far.com', ['rival.com', 'rival-two.com'], book))!;
    expect(c.places.map((p) => p.host).sort()).toEqual(['blog-a.com', 'blog-b.com', 'list.com', 'maker.dev']);
    expect(c.places.find((p) => p.host === 'maker.dev')!.beside).toEqual(['rival.com', 'rival-two.com']);
    expect(c.places.every((p) => p.oneIn >= 2)).toBe(true);
    // Two of the kind say more than one.
    expect(c.places.findIndex((p) => p.beside.length === 2)).toBe(0);
    const mine = (await closer('ycombinator.com', 'mine.com', ['rival.com'], book))!;
    expect(mine.places.map((p) => p.host)).not.toContain('list.com');
    expect((await closer('ycombinator.com', 'mine.com', ['nobody-knows.com'], book))!).toMatchObject({
      places: [],
      beside: [],
    });
  });
});

describe('which of those as near stands on the road', () => {
  // Google, GitHub, a big newspaper, and somebody's own blog, with the numbers of the real map.
  const web: Record<number, [place: number, gives: number]> = {
    1: [2, 348_160],
    2: [27, 202_880],
    3: [1_309, 6_054],
    4: [8_012, 75],
  };
  const book = {
    places: async (ids: number[]) => new Map(ids.map((i) => [i, web[i]![0]])),
    gives: async (ids: number[]) => new Map(ids.map((i) => [i, web[i]![1]])),
  };
  test('somebody who picks what they link to, before one who links to half the web, however strong', async () => {
    expect(await telling(book, [1, 2, 3, 4])).toBe(4);
    expect(await telling(book, [1, 2, 3])).toBe(3);
    expect(await telling(book, [1, 2])).toBe(1);
  });
});

describe("the owner's own road", () => {
  test('a link younger than the map makes it shorter, and the links to get next say which of them would', async () => {
    const before = await ownRoad('far.com', [], ['maker.dev', 'lonely.com', 'nobody.example'], { book });
    expect(before!.road.stops!.map((s) => s.host)).toEqual(['ycombinator.com', 'blog-a.com', 'friend.com', 'far.com']);
    expect([before!.near, before!.fresh]).toEqual([['maker.dev'], undefined]);
    const after = await ownRoad('far.com', ['lonely.com', 'maker.dev'], [], { book });
    expect([after!.road.stops!.map((s) => s.host), after!.fresh]).toEqual([
      ['ycombinator.com', 'maker.dev', 'far.com'],
      'maker.dev',
    ]);
    // Somebody nobody linked to when the map was made.
    const first = await ownRoad('brand-new.dev', ['blog-b.com'], [], { book });
    expect(first!.road.stops!.map((s) => s.host)).toEqual(['ycombinator.com', 'blog-b.com', 'brand-new.dev']);
    // A free host that Hacker News links to is nobody's word, and changes nothing.
    expect((await ownRoad('far.com', ['wordpress.com'], ['wordpress.com'], { book }))!.road.stops).toHaveLength(4);
  });
});

describe('the page behind the first step', () => {
  test('the post with the most points, only of that very website', async () => {
    const hits = [
      { objectID: '1', title: 'Other', points: 900, url: 'https://notblog-a.com/x' },
      { objectID: '2', title: 'Mine', points: 40, url: 'https://www.blog-a.com/x' },
      { objectID: '3', title: 'Mine too', points: 214, url: 'https://blog-a.com/y' },
      { objectID: '4', title: 'No address', points: 999 },
    ];
    expect(await proofOf('ycombinator.com', 'blog-a.com', async () => ({ hits }))).toEqual({
      url: 'https://news.ycombinator.com/item?id=3',
      says: '“Mine too”, 214 points',
    });
    expect(await proofOf('ycombinator.com', 'nothing.com', async () => ({ hits: [] }))).toBeNull();
    expect(
      await proofOf('wikipedia.org', 'mine.com', async () => ({ query: { exturlusage: [{ title: 'Paper boat' }] } })),
    ).toEqual({ url: 'https://en.wikipedia.org/wiki/Paper_boat', says: 'The article “Paper boat”' });
  });
  test('no answer in time is no proof, and nothing breaks', async () => {
    expect(await proofOf('ycombinator.com', 'slow.com', async () => Promise.reject(new Error('late')))).toBeNull();
    expect(await proofOf('github.com', 'mine.com', async () => Promise.reject(new Error('never asked')))).toBeNull();
  });
});
