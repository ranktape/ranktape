import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { answerFromBook } from './answer';
import {
  Book,
  bookAge,
  bookAgain,
  booksIn,
  packCount,
  packShare,
  PARTS,
  theBook,
  unpackCount,
  unpackShare,
} from './book';
import { buildBook } from './build';
import { LINKS, scores, web } from './little-web';
import { TOO_MANY, type Ask } from './read';

/**
 * The book made from a little web of made-up sites, every answer worked out a second way from the list of
 * links.
 */

const MAP = 'cc-main-test';
let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'rt-book-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function served(files: Record<string, string>, asked: string[] = []): typeof fetch {
  return (async (url: string) => {
    const what = /domain-(\w+)\.txt\.gz$/.exec(url)?.[1] ?? '';
    asked.push(what);
    if (!files[what]) return new Response('gone', { status: 404 });
    const all = gzipSync(files[what]);
    return new Response(all, {
      status: 206,
      headers: { 'content-range': `bytes 0-${all.length - 1}/${all.length}`, etag: '"same"' },
    });
  }) as unknown as typeof fetch;
}
const make = async (links = LINKS, o: { keep?: number; files?: Record<string, string> } = {}) => {
  await buildBook(MAP, { home, fetcher: served(o.files ?? web(links)), keep: o.keep });
  return Book.open(join(home, MAP));
};
/** A bigger web, the same every time. */
function manySites(n: number): Record<string, string[]> {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const names = Array.from({ length: n }, (_, i) => `site${i}.${i % 3 ? 'example' : 'co.example'}`);
  const links: Record<string, string[]> = {};
  for (const h of names) {
    const to = new Set<string>();
    for (let k = Math.floor(rnd() ** 3 * 40); k > 0; k--) to.add(names[Math.floor(rnd() ** 4 * n)]!);
    to.delete(h);
    links[h] = [...to];
  }
  return links;
}

describe('numbers kept small', () => {
  test('a count comes back exact to 4,095 and close after that', () => {
    for (const n of [0, 1, 39, 4095]) expect(unpackCount(packCount(n))).toBe(n);
    for (const n of [4097, 77_016, 1_000_001, 46_200_000])
      expect(Math.abs(unpackCount(packCount(n)) / n - 1)).toBeLessThan(0.0005);
  });
  test('what a link adds comes back to within half a percent, from the smallest to the largest there is', () => {
    for (const s of [3.8e-9 / 4.6e7, 1e-12, 3.3e-6, 0.0161])
      expect(Math.abs(unpackShare(packShare(s)) / s - 1)).toBeLessThan(0.005);
  });
});

describe('the book', () => {
  test('finds every website by name, with its place, its links and what each adds', async () => {
    const links = manySites(700);
    const book = await make(links);
    const score = scores(links);
    const order = [...score].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([h]) => h);
    expect(book.meta).toMatchObject({
      sites: score.size,
      links: Object.values(links).reduce((a, l) => a + l.length, 0),
    });
    for (const host of Object.keys(links)) {
      const id = (await book.find(host))!;
      expect(id).toBeNumber();
      expect((await book.names([id])).get(id)).toBe(host);
      expect((await book.places([id])).get(id)).toBe(order.indexOf(host) + 1);
      expect((await book.gives([id])).get(id)).toBe(links[host]!.length);
      const { count, kept } = await book.links(id);
      const names = await book.names(kept.map((k) => k.id));
      const want = Object.keys(links).filter((h) => links[h]!.includes(host));
      expect(count).toBe(want.length);
      expect(kept.map((k) => names.get(k.id)!).sort()).toEqual(want.sort());
      // The strongest first.
      for (let i = 1; i < kept.length; i++) expect(kept[i]!.share).toBeLessThanOrEqual(kept[i - 1]!.share);
      // And its score is exactly the sum of them.
      const sum = book.meta.base + 0.85 * kept.reduce((a, k) => a + k.share, 0);
      expect(Math.abs(sum / score.get(host)! - 1)).toBeLessThan(0.01);
    }
    await book.close();
  });

  test('a website the map never met is not found, wherever its name would stand', async () => {
    const book = await make(manySites(700));
    for (const h of ['aaa.aaa', 'nobody.example', 'zzz.zzz', 'site1.example.example', 'example', 'site5'])
      expect(await book.find(h)).toBeNull();
    await book.close();
  });

  test('a giant keeps the links that count most, and still says how many there are', async () => {
    const links = manySites(400);
    const all = await make(links);
    const score = scores(links);
    const most = Object.keys(links).sort(
      (a, b) =>
        Object.values(links).filter((l) => l.includes(b)).length -
        Object.values(links).filter((l) => l.includes(a)).length,
    )[0]!;
    const whole = await all.links((await all.find(most))!);
    await all.close();
    rmSync(join(home, MAP), { recursive: true });
    const few = await make(links, { keep: 5 });
    const cut = await few.links((await few.find(most))!);
    expect(whole.count).toBeGreaterThan(20);
    expect(cut.count).toBe(whole.count);
    expect(cut.kept.map((k) => k.share)).toEqual(whole.kept.slice(0, 5).map((k) => k.share));
    // Everything after a cut list is still where it belongs.
    for (const h of Object.keys(links))
      expect((await few.links((await few.find(h))!)).count).toBe(
        Object.values(links).filter((l) => l.includes(h)).length,
      );
    expect(score.size).toBe(few.meta.sites);
    await few.close();
  });

  test('a place and a score turn into each other', async () => {
    const book = await make(manySites(700));
    for (const place of [1, 2, 40, 333, 600])
      expect(Math.abs(book.scale.placeAt(book.scale.scoreAt(place)) - place)).toBeLessThanOrEqual(1);
    expect(book.scale.strengthOf(1)).toBe(100);
    expect(book.scale.strengthOf(book.meta.sites)).toBe(0);
    await book.close();
  });

  test('a program that was stopped goes on from its last whole step, and only a whole book is used', async () => {
    const files = web();
    const asked: string[] = [];
    await expect(buildBook(MAP, { home, fetcher: served({ ...files, edges: '' }, asked), pauseMs: 1 })).rejects.toThrow(
      '404',
    );
    expect(booksIn(home)).toEqual([]);
    asked.length = 0;
    await buildBook(MAP, { home, fetcher: served(files, asked) });
    expect(asked).toEqual(['edges']);
    expect(booksIn(home).map((b) => b.meta.map)).toEqual([MAP]);
    // Nothing it sorted with is left behind.
    expect(readdirSync(home)).toEqual([MAP]);
    expect(readdirSync(join(home, MAP)).filter((f) => f.startsWith('heap') || f.startsWith('notes'))).toEqual([]);
    // Asked again, it is already there.
    asked.length = 0;
    await buildBook(MAP, { home, fetcher: served(files, asked) });
    expect(asked).toEqual([]);
  });

  test('many small heaps, sorted a few links at a time, make the very same book, and so does one stopped half way', async () => {
    const files = web(manySites(2_000));
    const bytesOf = () =>
      Object.fromEntries(
        PARTS.filter((p) => p !== 'meta.json').map((p) => [p, Bun.hash(readFileSync(join(home, MAP, p)))]),
      );
    await buildBook(MAP, { home, fetcher: served(files), keep: 60 });
    const whole = bytesOf();
    rmSync(join(home, MAP), { recursive: true });
    await buildBook(MAP, { home, fetcher: served(files), keep: 60, bits: 8, sorted: 70 });
    expect(bytesOf()).toEqual(whole);
    rmSync(join(home, MAP), { recursive: true });
    const asked: string[] = [];
    const stop = {
      home,
      fetcher: served(files, asked),
      keep: 60,
      bits: 8,
      say: (what: string) => {
        if (what === 'heap 0 of 8') throw new Error('the server went off');
      },
    };
    await expect(buildBook(MAP, stop)).rejects.toThrow('went off');
    // The first heap is noted; the program was in the middle of the next one, which left something in the
    // file.
    expect(readdirSync(join(home, `${MAP}.making`)).filter((f) => f.startsWith('heap'))).toContain('heap-1');
    asked.length = 0;
    await buildBook(MAP, { ...stop, say: undefined });
    expect(asked).toEqual([]);
    expect(bytesOf()).toEqual(whole);
  });

  test('files that do not belong together are refused', async () => {
    const files = web();
    const short = { ...files, ranks: files.ranks!.trim().split('\n').slice(0, -1).join('\n') + '\n' };
    await expect(buildBook(MAP, { home, fetcher: served(short) })).rejects.toThrow("don't belong together");
    rmSync(join(home, `${MAP}.making`), { recursive: true });
    const mixed = { ...files, edges: files.edges!.trim().split('\n').reverse().join('\n') + '\n' };
    await expect(buildBook(MAP, { home, fetcher: served(mixed) })).rejects.toThrow('not in order');
    rmSync(join(home, `${MAP}.making`), { recursive: true });
    const names = files.vertices!.trim().split('\n');
    const swapped = {
      ...files,
      vertices: [names[1]!.replace(/^1/, '0'), names[0]!.replace(/^0/, '1'), ...names.slice(2)].join('\n') + '\n',
    };
    await expect(buildBook(MAP, { home, fetcher: served(swapped) })).rejects.toThrow('names are not in order');
    expect(existsSync(join(home, MAP))).toBe(false);
  });
});

describe('the book in use', () => {
  const DAY = 86_400_000;
  test('is the newest whole one, changes by itself when a new one comes, and goes back when that is taken away', async () => {
    const NOW = Date.UTC(2027, 0, 30);
    const put = async (name: string, at: number) => {
      const meta = await buildBook(name, { home: join(home, 'made'), fetcher: served(web(LINKS)) });
      writeFileSync(join(home, 'made', name, 'meta.json'), JSON.stringify({ ...meta, at }));
      renameSync(join(home, 'made', name), join(home, name));
    };
    process.env.LINKBOOK_DIR = home;
    bookAgain(null);
    try {
      expect([theBook(NOW), bookAge(NOW)]).toEqual([null, null]);
      await put('cc-main-2026-oct-nov-dec', NOW - 36 * DAY);
      // Not looked for again at every question: a server without one asks its disk every 5 seconds, one with
      // a book every minute.
      expect(theBook(NOW + 1_000)).toBeNull();
      expect(theBook(NOW + 6_000)?.meta.map).toBe('cc-main-2026-oct-nov-dec');
      expect(bookAge(NOW + 6_000)).toEqual({ map: 'cc-main-2026-oct-nov-dec', days: 36 });
      await put('cc-main-2026-27-nov-dec-jan', NOW);
      expect(theBook(NOW + 30_000)?.meta.map).toBe('cc-main-2026-oct-nov-dec');
      const newer = theBook(NOW + 70_000)!;
      expect(newer.meta.map).toBe('cc-main-2026-27-nov-dec-jan');
      expect(await newer.find('mine.example')).toBeNumber();
      // `--back`: the newest is renamed, and one with that ending is never opened.
      renameSync(join(home, 'cc-main-2026-27-nov-dec-jan'), join(home, 'cc-main-2026-27-nov-dec-jan.making'));
      expect(theBook(NOW + 140_000)?.meta.map).toBe('cc-main-2026-oct-nov-dec');
    } finally {
      delete process.env.LINKBOOK_DIR;
      bookAgain(null);
    }
  });
});

const mine: Ask = { id: 's1', own: 'mine.example', rivals: ['rival-a.example', 'rival-b.example', 'nobody.example'] };

describe('who links to a rival and not to you', () => {
  test('and to which of them', async () => {
    const book = await make();
    const r = await answerFromBook(book, [mine], { known: 9 });
    const a = r.answers[0]!;
    // Worked out by hand from the ten sites of the little web.
    expect(a.links).toEqual({ 'mine.example': 2, 'rival-a.example': 4, 'rival-b.example': 4, 'nobody.example': null });
    expect({ theirs: a.theirs, both: a.both, yours: a.yours }).toEqual({ theirs: 4, both: 1, yours: 1 });
    expect(Object.fromEntries(a.places.map((p) => [p.host, [p.gives, ...p.rivals]]))).toEqual({
      'news.example': [1, 'rival-a.example'],
      'lists.example': [3, 'rival-a.example', 'rival-b.example'],
      'blog.rival-news.co.example': [2, 'rival-a.example', 'rival-b.example'],
    });
    expect(r).toMatchObject({ sites: 10, given: 12, map: MAP });
    await book.close();
  });

  test('for many sites, each from its own side, however they are bunched', async () => {
    const book = await make();
    const asks: Ask[] = [
      mine,
      { id: 's2', own: 'rival-a.example', rivals: ['mine.example'] },
      { id: 's3', own: 'fan.example', rivals: ['rival-b.example'] },
    ];
    const r = await answerFromBook(book, asks, { known: 10 });
    expect(r.answers[1]!).toMatchObject({
      theirs: 1,
      both: 1,
      yours: 3,
      places: [{ host: 'fan.example', gives: 1, rivals: ['mine.example'] }],
    });
    // One customer's rival may be another customer's place.
    expect(r.answers[0]!.places.map((p) => p.host)).not.toContain('rival-a.example');
    expect(r.answers[2]!.places.map((p) => p.host)).toContain('rival-a.example');
    expect(await answerFromBook(book, asks, { known: 10, together: 1 })).toEqual(r);
    await book.close();
  });

  test('a machine that links to everybody is not a place', async () => {
    const crowd = Array.from({ length: TOO_MANY + 1 }, (_, i) => `x${i}.example`);
    const book = await make({
      'robot.example': ['rival-a.example', ...crowd],
      'news.example': ['rival-a.example'],
      'mine.example': [],
    });
    const r = await answerFromBook(book, [{ id: 'x', own: 'mine.example', rivals: ['rival-a.example'] }]);
    expect(r.answers[0]).toMatchObject({ theirs: 2, places: [{ host: 'news.example' }] });
    await book.close();
  }, 60_000);
});
