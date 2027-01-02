import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { FIRST_COUNT, FIRST_KINDS, FIRST_PLACES, type FirstLinks } from '@ranktape/shared/src/first-links';

await import('../app');
const { Book, bookAgain } = await import('./book');
const { buildBook } = await import('./build');
const { buildOutward } = await import('./outward');
const { aheadOf, firstFor, firstLinks } = await import('./first');
const { library, setItem } = await import('../grow/traffic');
const { createSite } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { web } = await import('./little-web');

/**
 * A little web where three of the real places exist: one links to my tool, one to somebody else, one to
 * nobody.
 */
const LINKS: Record<string, string[]> = {
  'saashub.com': ['firsttool.com', 'other.com'],
  'directree.io': ['other.com'],
  'dotstore.io': [],
  'friend.com': ['firsttool.com', 'dotstore.io'],
  'firsttool.com': [],
  'other.com': [],
};
const home = mkdtempSync(join(tmpdir(), 'rt-first-'));
let book: import('./book').Book;

beforeAll(async () => {
  const files = web(LINKS, Object.keys(LINKS));
  const fetcher = (async (url: string) => {
    const all = gzipSync(files[/domain-(\w+)\.txt\.gz$/.exec(url)?.[1] ?? ''] ?? '');
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;
  await buildBook('cc-main-2026-oct-nov-dec', { home, fetcher });
  book = Book.open(join(home, 'cc-main-2026-oct-nov-dec'));
});
beforeEach(() => bookAgain(book));
afterAll(async () => {
  bookAgain(null);
  await book.close();
  rmSync(home, { recursive: true, force: true });
});
const there = (a: FirstLinks | null) => a!.places.filter((p) => p.there).map((p) => `${p.host}:${p.there}`);

describe('the list itself', () => {
  test('each place once, with a door on its own website, and a number we counted', () => {
    expect(new Set(FIRST_PLACES.map((p) => p.host)).size).toBe(FIRST_PLACES.length);
    expect(FIRST_PLACES.length).toBe(95);
    for (const p of FIRST_PLACES) {
      const u = new URL(p.add);
      expect(u.protocol).toBe('https:');
      expect(`${p.host} ${u.hostname === p.host || u.hostname.endsWith(`.${p.host}`)}`).toBe(`${p.host} true`);
      expect(p.since).toBeGreaterThanOrEqual(15);
      expect(p.all).toBeGreaterThanOrEqual(p.since);
      expect(p.since).toBeLessThanOrEqual(FIRST_COUNT.since);
      expect(p.for === 'any' || p.for in FIRST_KINDS).toBe(true);
    }
    // The ones that take new websites today come first.
    expect(FIRST_PLACES.map((p) => p.since)).toEqual(FIRST_PLACES.map((p) => p.since).sort((a, b) => b - a));
  });
  test('the counts add up to the same launches, whichever way they are cut', () => {
    const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(FIRST_COUNT.places)).toBe(FIRST_COUNT.launches);
    expect(sum(FIRST_COUNT.linked)).toBe(FIRST_COUNT.launches);
    expect(sum(FIRST_COUNT.byPoints.map((b) => b.launches))).toBe(FIRST_COUNT.launches);
    // The middle launch has 3: half have that or fewer.
    expect(sum(FIRST_COUNT.linked.slice(0, FIRST_COUNT.middle))).toBeLessThan(FIRST_COUNT.launches / 2);
    expect(sum(FIRST_COUNT.linked.slice(0, FIRST_COUNT.middle + 1))).toBeGreaterThanOrEqual(FIRST_COUNT.launches / 2);
  });
});

describe('a website against the list', () => {
  test('which link to it, which don’t, and how many link to it in all', async () => {
    const a = (await firstLinks('www.firsttool.com'))!;
    expect(there(a)).toEqual(['saashub.com:map']);
    expect(a.links).toBe(2);
    expect(a.places).toHaveLength(FIRST_PLACES.length);
    expect(there(await firstLinks('other.com'))).toEqual(['directree.io:map', 'saashub.com:map']);
  });
  test('a website the map never met has every door open, and a free address says so', async () => {
    const a = (await firstLinks('bornyesterday.com'))!;
    expect([a.links, a.ahead, there(a)]).toEqual([0, 0, []]);
    expect((await firstLinks('mine.vercel.app'))!.shared).toBe(true);
    expect(await firstLinks('firsttool.com', null)).toBeNull();
  });
  test('of 100 launches, how many have fewer links', () => {
    expect([0, 1, 2, 3, 4].map(aheadOf)).toEqual([0, 5, 27, 41, 51]);
    // Twenty and more are counted together: nobody is told they are ahead of those.
    expect(aheadOf(20)).toBe(aheadOf(5000));
    expect(aheadOf(5000)).toBe(86);
  });
});

/**
 * lovable.dev has 53,601 websites linking to it, and the book keeps the 10,000 that add most. Small
 * directories aren't among them.
 */
describe('a giant, whose links the book holds only in part', () => {
  const GIANT: Record<string, string[]> = {
    ...LINKS,
    'strong.com': ['giant.com'],
    'saashub.com': ['giant.com', ...Array.from({ length: 30 }, (_, i) => `small${i}.com`)],
    ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`fan${i}.com`, ['strong.com']])),
  };
  const dir = mkdtempSync(join(tmpdir(), 'rt-giant-'));
  const fetcher = (async (url: string) => {
    const all = gzipSync(web(GIANT, Object.keys(GIANT))[/domain-(\w+)\.txt\.gz$/.exec(url)?.[1] ?? ''] ?? '');
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('the places themselves are asked where they lead; without that half of the map it says it can’t know', async () => {
    const map = 'cc-main-2026-oct-nov-dec';
    await buildBook(map, { home: dir, fetcher, keep: 1 });
    const cut = Book.open(join(dir, map));
    expect((await cut.links((await cut.find('giant.com'))!)).kept).toHaveLength(1);
    const blind = (await firstLinks('giant.com', cut))!;
    expect([blind.links, there(blind), blind.partly]).toEqual([2, [], true]);
    await buildOutward(join(dir, map), map, cut.meta.sites, { fetcher });
    const whole = (await firstLinks('giant.com', cut))!;
    expect([whole.links, there(whole), whole.partly]).toEqual([2, ['saashub.com:map'], undefined]);
    await cut.close();
  });
});

test('a customer’s own: a link seen on the page and people who came count before the next map does', async () => {
  const user = await createUser({
    email: 'first-links@example.com',
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('First', user.id);
  const site = await createSite({ domain: 'firsttool.com', teamId: team.id });
  await library.write(site.id, 'domain', {
    host: 'firsttool.com',
    found: [
      {
        host: 'directree.io',
        url: 'https://www.directree.io/t/mytool',
        how: 'visit',
        state: 'there',
        at: 1,
        looked: 1,
        place: null,
        share: 0,
      },
      { host: 'siftfox.com', url: null, how: 'visit', state: 'gone', at: 1, looked: 1, place: null, share: 0 },
    ],
  });
  const came = (host: string, people: number) => ({ host, path: '', people, money: 0, social: false });
  const a = (await firstFor(site, book, async () => [
    came('www.uneed.best', 4),
    came('saashub.com', 2),
    came('saashub.com', 1),
    came('nobodys-list.com', 9),
  ]))!;
  expect(there(a).sort()).toEqual(['directree.io:seen', 'saashub.com:map', 'uneed.best:came']);
  expect(Object.fromEntries(a.places.filter((p) => p.people).map((p) => [p.host, p.people!]))).toEqual({
    'uneed.best': 4,
    'saashub.com': 3,
  });
  // What the owner said about a place is kept under the name every list of places uses.
  await setItem(site, 'map:betalist.com', 'skip');
  expect((await firstFor(site, book, async () => null))!.places.find((p) => p.host === 'betalist.com')!.state).toBe(
    'skip',
  );
});
