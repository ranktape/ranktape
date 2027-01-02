import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { web } from './little-web';
import { chance, newestMap, readLinkMap, TOO_MANY, type Ask } from './read';

/**
 * Answers like the real address: pieces by range. `drop` cuts the line after that many bytes, once for each
 * file.
 */
function served(files: Record<string, string>, o: { drop?: number; change?: boolean } = {}) {
  const asked: string[] = [];
  const cut = new Set<string>();
  const fetcher = (async (url: string, init?: RequestInit) => {
    const what = /domain-(\w+)\.txt\.gz$/.exec(url)?.[1] ?? '';
    const all = gzipSync(files[what]!);
    const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('range') ?? '')!;
    const from = Number(range[1]);
    const to = range[2] ? Math.min(Number(range[2]) + 1, all.length) : all.length;
    asked.push(`${what} ${from}`);
    let body: Uint8Array | ReadableStream = all.subarray(from, to);
    if (o.drop && !cut.has(what)) {
      cut.add(what);
      const part = all.subarray(from, Math.min(from + o.drop, to));
      let sent = false;
      body = new ReadableStream({
        pull(c) {
          if (sent) return c.error(new Error('the line dropped'));
          sent = true;
          c.enqueue(new Uint8Array(part));
        },
      });
    }
    const tag = o.change && from > 0 ? '"new"' : '"same"';
    return new Response(body as BodyInit, {
      status: 206,
      headers: { 'content-range': `bytes ${from}-${to - 1}/${all.length}`, etag: tag },
    });
  }) as unknown as typeof fetch;
  return { fetcher, asked };
}

const mine: Ask = { id: 's1', own: 'mine.example', rivals: ['rival-a.example', 'rival-b.example', 'nobody.example'] };

describe('the link map', () => {
  test('says who links to a rival and not to you, and to which of them', async () => {
    const r = await readLinkMap('cc-main-test', [mine], { fetcher: served(web()).fetcher, known: 9 });
    const a = r.answers[0]!;
    // Worked out by hand from the ten sites above.
    expect(a.links).toEqual({ 'mine.example': 2, 'rival-a.example': 4, 'rival-b.example': 4, 'nobody.example': null });
    expect({ theirs: a.theirs, both: a.both, yours: a.yours }).toEqual({ theirs: 4, both: 1, yours: 1 });
    expect(a.places).toEqual([
      // The likeliest first: those that link to both, and of them the one that links to more.
      { host: 'lists.example', rank: 2, gives: 3, rivals: ['rival-a.example', 'rival-b.example'] },
      { host: 'blog.rival-news.co.example', rank: 5, gives: 2, rivals: ['rival-a.example', 'rival-b.example'] },
      { host: 'news.example', rank: 1, gives: 1, rivals: ['rival-a.example'] },
    ]);
    expect(r.sites).toBe(10);
    expect(r.given).toBe(12);
  });

  test('one reading answers for many sites, each from its own side', async () => {
    const theirs: Ask = { id: 's2', own: 'rival-a.example', rivals: ['mine.example'] };
    const r = await readLinkMap('cc-main-test', [mine, theirs], { fetcher: served(web()).fetcher, known: 10 });
    expect(r.answers[0]!.theirs).toBe(4);
    expect(r.answers[1]!).toMatchObject({
      theirs: 1,
      both: 1,
      yours: 3,
      places: [{ host: 'fan.example', rank: 7, gives: 1, rivals: ['mine.example'] }],
    });
  });

  test("one customer's rival may be another customer's place", async () => {
    const other: Ask = { id: 's3', own: 'fan.example', rivals: ['rival-b.example'] };
    const r = await readLinkMap('cc-main-test', [mine, other], { fetcher: served(web()).fetcher, known: 9 });
    expect(r.answers[0]!.places.map((p) => p.host)).not.toContain('rival-a.example');
    expect(r.answers[1]!.places.map((p) => p.host)).toContain('rival-a.example');
  });

  test('a line that drops is picked up where it stopped, and counts the same', async () => {
    const whole = await readLinkMap('cc-main-test', [mine], { fetcher: served(web()).fetcher, known: 9 });
    const s = served(web(), { drop: 40 });
    const again = await readLinkMap('cc-main-test', [mine], { fetcher: s.fetcher, known: 9, pauseMs: 5 });
    expect(s.asked).toContain('edges 40');
    expect(again).toEqual(whole);
  });

  test('a file that changed halfway is never counted', async () => {
    const s = served(web(), { drop: 40, change: true });
    await expect(readLinkMap('cc-main-test', [mine], { fetcher: s.fetcher, known: 9, pauseMs: 5 })).rejects.toThrow(
      'changed while it was read',
    );
  });

  test('links out of order are refused: the counts would be wrong', async () => {
    const files = web();
    files.edges = files.edges!.trim().split('\n').reverse().join('\n') + '\n';
    await expect(readLinkMap('cc-main-test', [mine], { fetcher: served(files).fetcher, known: 9 })).rejects.toThrow(
      'not in order',
    );
  });

  test('a machine that links to everybody is not a place', async () => {
    const files = web({ 'robot.example': ['rival-a.example'] }, ['robot.example', 'rival-a.example']);
    // Give the robot more links than any person would.
    const robot = Number(
      files
        .vertices!.split('\n')
        .find((l) => l.includes('example.robot'))!
        .split('\t')[0],
    );
    files.edges += Array.from({ length: TOO_MANY + 1 }, () => `${robot}\t${robot}\n`).join('');
    const r = await readLinkMap('cc-main-test', [{ id: 'x', own: 'mine.example', rivals: ['rival-a.example'] }], {
      fetcher: served(files).fetcher,
      known: 2,
    });
    expect(r.answers[0]).toMatchObject({ theirs: 1, places: [] });
  });

  test('how likely a website is to link to one more of the same kind', () => {
    const [studio, tella, loom] = [1031, 729, 32210];
    const real = {
      'productmarketingalliance.com': chance({ rank: 357_760, gives: 1_200 }, [studio, tella, loom]),
      'uneed.best': chance({ rank: 1_045_906, gives: 5_850 }, [studio, tella]),
      'recordio.io': chance({ rank: 295_536, gives: 20 }, [studio, tella, loom]),
      'hubspot.com': chance({ rank: 281, gives: 31_555 }, [tella, loom]),
      'wordpress.org': chance({ rank: 16, gives: 77_016 }, [loom]),
    };
    // Those that list tools like it first. One link to the biggest of them says next to nothing.
    expect(
      Object.entries(real)
        .sort((a, b) => b[1] - a[1])
        .map(([h]) => h),
    ).toEqual(['uneed.best', 'productmarketingalliance.com', 'hubspot.com', 'recordio.io', 'wordpress.org']);
    expect(real['uneed.best'] / real['wordpress.org']).toBeGreaterThan(30);
    // One more rival, a smaller rival, more links given, and more links of one's own: each makes it likelier.
    const p = { rank: 100_000, gives: 300 };
    expect(chance(p, [500, 500])).toBeGreaterThan(2 * chance(p, [500]));
    expect(chance(p, [100])).toBeGreaterThan(chance(p, [10_000]));
    expect(chance({ ...p, gives: 3_000 }, [500])).toBeGreaterThan(chance(p, [500]));
    expect(chance(p, [500], 400)).toBeGreaterThan(chance(p, [500], 40));
    expect([chance(p, [500], 0) === chance(p, [500], 20), chance(p, [])]).toEqual([true, 0]);
  });

  test('takes the newest map that has the sites in it', async () => {
    const fetcher = (async () =>
      Response.json([
        { id: 'cc-main-2027-jan', stats: {} },
        { id: '../evil', stats: { domain: { nodes: 5 } } },
        { id: 'cc-main-2026-oct-nov-dec', stats: { domain: { nodes: 126, arcs: 1526 } } },
      ])) as unknown as typeof fetch;
    expect(await newestMap({ fetcher })).toEqual({ id: 'cc-main-2026-oct-nov-dec', sites: 126, links: 1526 });
  });
});
