import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

await import('../app');
const { Book, bookAgain } = await import('./book');
const { buildBook } = await import('./build');
const { anyDomain, oneLink, placeSeen } = await import('./any');
const { beside } = await import('./beside');
const { library } = await import('../grow/traffic');
const { firstLook, placeNote, useSteps } = await import('../grow/first');
const { createSite } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { usualLinks } = await import('./domain');
const { scores, web } = await import('./little-web');

/**
 * Any website's place, as a stranger asks for it. A little web of made-up sites, and every number checked
 * against the score worked out a second way, from the list of links itself.
 */

const LINKS: Record<string, string[]> = {
  // A forum everybody links to, and that shows the map one link of its own.
  ...Object.fromEntries(
    Array.from({ length: 220 }, (_, i) => [`fan${i}.com`, ['bigforum.com', ...(i < 40 ? ['toolnews.com'] : [])]]),
  ),
  'bigforum.com': ['oldfriend.com'],
  'toolnews.com': ['theirtool.com', 'oldfriend.com', 'fan1.com', 'fan2.com'],
  'smallblog.com': ['mytool.com', 'theirtool.com'],
  'freexxxpics.com': ['mytool.com'],
  'theirtool.com': [],
  'mytool.com': ['toolnews.com'],
  'oldfriend.com': [],
};
const home = mkdtempSync(join(tmpdir(), 'rt-any-'));
let book: import('./book').Book;
const score = scores(LINKS);
/** Its place, from the scores alone. `more`: what a new link would add to it. */
const placeOf = (host: string, add = 0) =>
  [...score].filter(([h, s]) => h !== host && s > score.get(host)! + add).length + 1;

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

describe('any website', () => {
  test('its place, who links to it, and what each gives', async () => {
    const d = (await anyDomain('www.theirtool.com'))!;
    expect(d).toMatchObject({
      host: 'theirtool.com',
      of: score.size,
      map: 'October to December 2026',
      place: placeOf('theirtool.com'),
      links: 2,
      gives: 0,
    });
    expect(d.from.map((f) => f.host)).toEqual(['toolnews.com', 'smallblog.com']);
    // toolnews.com gives a quarter of its score to each of four, smallblog.com a half of its own.
    const [a, b] = [score.get('toolnews.com')! / 4, score.get('smallblog.com')! / 2];
    expect(d.from[0]!.part).toBeCloseTo((100 * a) / (a + b), 0);
    expect(d.from[0]!.part + d.from[1]!.part + d.rest.part).toBeCloseTo(100, 0);
  });

  test('a name nobody wants on their screen is counted, not shown', async () => {
    const d = (await anyDomain('mytool.com'))!;
    expect([d.links, d.from.map((f) => f.host), d.rest.many]).toEqual([2, ['smallblog.com'], 1]);
    expect(d.from[0]!.part + d.rest.part).toBeCloseTo(100, 0);
  });

  test('one the map has never met, and one that nobody links to, have no place', async () => {
    expect(await anyDomain('neverseen.com')).toMatchObject({
      place: null,
      strength: null,
      links: 0,
      gives: null,
      from: [],
      usual: null,
    });
    expect(await anyDomain('smallblog.com')).toMatchObject({ place: null, links: 0, gives: 2 });
    // The map knows whole domains only: vercel.app's links are not this one's.
    expect(await anyDomain('my-tool.vercel.app')).toMatchObject({
      host: 'my-tool.vercel.app',
      place: null,
      on: 'vercel.app',
    });
    expect((await anyDomain('mytool.com'))!.on).toBeUndefined();
  });

  test('what is usual at a place, from the first to the last', () => {
    expect([1, 356, 11_010, 243_567, 4_457_746, 90_000_000, 120_000_000].map(usualLinks)).toEqual([
      106_661,
      106_661,
      1_105,
      271,
      22,
      1,
      null,
    ]);
  });
});

describe('one more link', () => {
  test('where it would bring the domain, worked out as the map itself does', async () => {
    const d = (await anyDomain('mytool.com', 'toolnews.com'))!;
    expect(d.link).toMatchObject({ host: 'toolnews.com', is: 'new', gives: 4 });
    // It would then link to five, and each gets one part of five of 0.85 of its score.
    const want = placeOf('mytool.com', (0.85 * score.get('toolnews.com')!) / 5);
    expect(want).toBeLessThan(d.place!);
    expect(Math.abs(d.link!.then!.place - want)).toBeLessThanOrEqual(1);
    // The same for one with no place yet: its first link gives it one.
    const first = (await anyDomain('neverseen.com', 'toolnews.com'))!;
    expect([first.place, first.link!.is, first.link!.then!.place < score.size / 2]).toEqual([null, 'new', true]);
  });

  test('one that links here already: its part, and where the domain would stand without it', async () => {
    const d = (await anyDomain('theirtool.com', 'www.toolnews.com'))!;
    expect(d.link).toMatchObject({ is: 'there', part: d.from[0]!.part });
    expect(d.link!.then!.place).toBeGreaterThan(d.place!);
  });

  test('a forum that hides its links promises nothing, and nor does one the map has not met', async () => {
    expect((await anyDomain('mytool.com', 'bigforum.com'))!.link).toEqual({
      host: 'bigforum.com',
      is: 'hides',
      place: 1,
      gives: 1,
    });
    expect((await anyDomain('mytool.com', 'neverseen.com'))!.link).toEqual({
      host: 'neverseen.com',
      is: 'unknown',
      place: null,
      gives: null,
    });
    // Itself is nobody's next link.
    expect((await anyDomain('mytool.com', 'www.mytool.com'))!.link).toBeUndefined();
  });
});

describe('links younger than the map', () => {
  const young = (host: string, share: number, state: 'there' | 'came' = 'there') => ({
    host,
    url: null,
    how: 'visit' as const,
    state,
    at: 1,
    looked: 1,
    place: 9,
    share,
  });
  test('they count in what the next one would do, and in whose part is how big', async () => {
    const without = await oneLink(book, 'mytool.com', 'toolnews.com');
    const share = score.get('toolnews.com')! / 5;
    const withOne = await oneLink(book, 'mytool.com', 'toolnews.com', [young('oldfriend.com', share)]);
    // Two of the same size: as far as twice the score goes, worked out from the list of links.
    expect(Math.abs(withOne.then!.place - placeOf('mytool.com', 2 * 0.85 * share))).toBeLessThanOrEqual(1);
    expect(withOne.then!.place).toBeLessThanOrEqual(without.then!.place);
    // Somebody only came from there: no link was seen, so nothing is counted.
    expect((await oneLink(book, 'mytool.com', 'toolnews.com', [young('oldfriend.com', share, 'came')])).then).toEqual(
      without.then,
    );
  });
  test('asked about again, a link that is there already is not promised twice', async () => {
    const is = await oneLink(book, 'mytool.com', 'www.oldfriend.com', [
      young('oldfriend.com', score.get('smallblog.com')! / 2),
    ]);
    expect(is).toMatchObject({ host: 'oldfriend.com', is: 'there' });
    expect(is.part).toBeGreaterThan(0);
    expect(is.then!.place).toBeGreaterThanOrEqual((await anyDomain('mytool.com'))!.place!);
    // Its only link, and one the map has not met: no part that could be known, and no place without it.
    expect(await oneLink(book, 'neverseen.com', 'alsonew.com', [young('alsonew.com', 0)])).toEqual({
      host: 'alsonew.com',
      is: 'there',
      place: null,
      gives: null,
      part: 0,
    });
  });
});

describe('the first line of the first look', () => {
  test('a domain with a place is told it, with who makes it strong, and its rivals beside it', async () => {
    const p = (await placeSeen('www.theirtool.com', [
      { host: 'www.mytool.com', name: 'My Tool' },
      { host: 'neverseen.com', name: 'Never Seen' },
      { host: 'theirtool.com', name: 'Itself' },
      { host: 'x.vercel.app', name: 'A free address' },
    ]))!;
    expect(p).toEqual({
      place: placeOf('theirtool.com'),
      of: score.size,
      links: 2,
      from: ['toolnews.com', 'smallblog.com'],
      others: [{ host: 'www.mytool.com', name: 'My Tool', place: placeOf('mytool.com') }],
    });
    expect(placeNote({ ...p, place: 243_567, of: 126_131_366, links: 340 })).toMatchObject({
      id: 'place',
      tone: 'fact',
      says: 'You are #243,567 of 126 million websites. 340 websites link to you.',
    });
    expect(placeNote({ ...p, place: 9, of: 126_131_366, links: 1 }).says).toBe(
      'You are #9 of 126 million websites. 1 website links to you.',
    );
  });

  test('one nobody links to hears where its first link would bring it, and only if the map knows', async () => {
    // github.com isn't on this little map, so nothing is promised.
    const p = (await placeSeen('neverseen.com'))!;
    expect([p.place, p.links, p.first]).toEqual([null, 0, undefined]);
    expect(placeNote(p).says).toBe('Nobody links to you yet.');
    expect(placeNote({ ...p, of: 126_131_366, first: { host: 'github.com', place: 5_073_941 } }).says).toBe(
      'Nobody links to you yet. One link from github.com would make you #5,073,941 of 126 million websites.',
    );
  });

  test('a free address and a computer of one’s own are on no map, and without a map nothing is said', async () => {
    expect([
      await placeSeen('my-tool.vercel.app'),
      await placeSeen('shop.local'),
      await placeSeen('mytool.com', [], null),
    ]).toEqual([null, null, null]);
  });

  test('it is there before a single page of the website has been opened', async () => {
    const user = await createUser({ email: `place-${Date.now()}@example.com`, password: 'a long test password' });
    const site = await createSite({ domain: 'mytool.com', teamId: (await createTeam('Test', user.id)).id });
    useSteps({
      sitemap: async () => null as never,
      doors: async () => null as never,
      guard: async () => null,
      test: async () => null as never,
      job: async () => ({ state: 'running', step: 'Opening your home page', detail: '' }) as never,
    });
    const look = await firstLook(site);
    expect([look.score, look.notes.map((n) => n.id)]).toEqual([null, ['place']]);
    expect(look.notes[0]!.place!.place).toBe(placeOf('mytool.com'));
  });
});

describe('how big the websites on a page are, beside one site', () => {
  const siteAt = async (domain: string) =>
    createSite({
      domain,
      name: 'Mine',
      teamId: (
        await createTeam(
          'Beside',
          (await createUser({ email: `beside@${domain}`, password: 'a long enough password', verified: true })).id,
        )
      ).id,
    });

  test('each one by the host it was asked by, and null for one nobody can know', async () => {
    const site = await siteAt('oldfriend.com');
    const hosts = [
      'www.bigforum.com',
      'blog.toolnews.com',
      'fan3.com',
      'never-met.com',
      'somebody.vercel.app',
      'blog.toolnews.com',
    ];
    const b = (await beside(site, hosts))!;
    expect(b).toMatchObject({ of: score.size, you: placeOf('oldfriend.com') });
    // Nobody links to fan3, so the order the map puts it in means nothing.
    expect([...b.place]).toEqual([
      ['www.bigforum.com', 1],
      ['blog.toolnews.com', placeOf('toolnews.com')],
      ['fan3.com', null],
      ['never-met.com', null],
      ['somebody.vercel.app', null],
    ]);
    // The Domain screen counts links that are younger than the map: the same place here, and none that was
    // kept for another address.
    await library.write(site.id, 'domain', { host: 'oldfriend.com', now: { place: 4 } });
    expect((await beside(site, []))!.you).toBe(4);
    await library.write(site.id, 'domain', { host: 'oldname.com', now: { place: 4 } });
    expect((await beside(site, []))!.you).toBe(placeOf('oldfriend.com'));
  });

  test('no map on this server: nothing is said', async () => {
    expect(await beside(await siteAt('toolnews.com'), ['bigforum.com'], null)).toBeNull();
  });
});
