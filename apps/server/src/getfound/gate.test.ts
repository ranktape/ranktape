import { describe, expect, test } from 'bun:test';
import { byChance, factsOf, gateOf, gatePrompt, gateView, linkFrom, measure, type Judged, type What } from './gate';
import { linksIn } from './pages';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

/** The same numbers every run. */
function dice(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** `n` words nobody said before. */
const talk = (u: () => number, n: number): string =>
  Array.from({ length: n }, () => `w${Math.floor(u() * 1e6).toString(36)}`).join(' ');
const MENU = 'home pricing blog about us contact sign in start free trial today ';
const FOOT = ' copyright acme all rights reserved terms privacy refunds status page made with care ';
const page = (path: string, body: string, links: string[] = [], title = path) => {
  const html = `<html><head><title>${title}</title><style>p{color:red}</style></head><body><nav>${MENU}<a href="/">Home</a></nav><h1>${title}</h1><p>${body}</p>${links.map((l) => `<a href="${l}">x</a>`).join('')}<footer>${FOOT}</footer><script>var a = "not a word of it";</script></body></html>`;
  return factsOf(path, html, linksIn(html, `https://a.example${path}`));
};

describe('what is measured on a page', () => {
  test("its own words: what is said on other pages too is taken off, the menu and the footer are nobody's", () => {
    const u = dice(1);
    const shared = talk(u, 600);
    const site = [
      page('/', talk(u, 600)),
      page('/own', talk(u, 800)),
      page('/half', `${shared.split(' ').slice(0, 400).join(' ')} ${talk(u, 400)}`),
      page('/twin', `${shared} ${talk(u, 40)}`),
      page('/copy', `${shared} ${talk(u, 40)}`),
      ...Array.from({ length: 5 }, (_, n) => page(`/other-${n}`, talk(u, 500))),
    ];
    const m = measure(site);
    expect(m.get('/own')!.own).toBe(100);
    expect(Math.abs(m.get('/half')!.own! - 50)).toBeLessThanOrEqual(12);
    expect(m.get('/twin')!.own!).toBeLessThanOrEqual(15);
    expect(m.get('/twin')!.twin!.path).toBe('/copy');
    expect(m.get('/twin')!.twin!.share).toBeGreaterThanOrEqual(85);
    expect(Math.abs(m.get('/own')!.words - 800)).toBeLessThanOrEqual(80);
  });

  test('a page that is only its menu has no words, and nothing is said about whose they are', () => {
    const u = dice(2);
    const m = measure([
      page('/', talk(u, 400)),
      page('/a', talk(u, 400)),
      page('/b', talk(u, 400)),
      page('/c', talk(u, 400)),
      page('/empty', ''),
    ]);
    expect(m.get('/empty')).toMatchObject({ own: null, twin: null });
    // Under the lowest line that is ever drawn (50 words): it counts as a page that says nothing.
    expect(m.get('/empty')!.words).toBeLessThan(30);
  });

  test('links from other pages, and clicks from home; a link to itself is none', () => {
    const m = measure([
      page('/', 'x', ['/a', '/b']),
      page('/a', 'x', ['/c', '/a', '/c/']),
      page('/b', 'x', ['/c']),
      page('/c', 'x', ['/d']),
      page('/d', 'x'),
      page('/alone', 'x'),
    ]);
    expect(['/a', '/c', '/d', '/alone'].map((p) => [p, m.get(p)!.links, m.get(p)!.near])).toEqual([
      ['/a', 1, 1],
      ['/c', 2, 2],
      ['/d', 1, 3],
      ['/alone', 0, null],
    ]);
  });

  test('a shop of 3,000 products on three templates is measured before anyone could notice', () => {
    const shop = Array.from({ length: 3000 }, (_, i) => ({
      path: `/p/${i}`,
      words: 900,
      runs: [
        ...Array.from({ length: 80 }, (_, k) => 1000 * (i % 3) + k),
        ...Array.from({ length: 40 }, (_, k) => 10_000_000 + i * 100 + k),
      ],
      links: [`/p/${(i + 1) % 3000}`],
      about: [],
    }));
    const took = stopwatch();
    const m = measure(shop);
    // It was 5.6 seconds, with every website on this server waiting.
    expect(took()).toBeLessThan(1500);
    expect(m.get('/p/7')).toMatchObject({ own: 33, links: 1, twin: { path: '/p/1', share: 67 } });
  });

  test('a language without spaces has words too', () => {
    const one =
      '私たちは毎日新しいパンを焼いています。朝五時から窯に火を入れて、七時にはお店を開けます。どうぞお立ち寄りください。'.repeat(
        1,
      );
    expect(factsOf('/ja', `<p>${one}</p>`, []).words).toBeGreaterThan(40);
  });
});

describe('the line between the kept and the rest', () => {
  test('how often chance does as well: the tea-tasting table, 3 of 4 right by luck 17 times in 70', () => {
    expect(byChance(3, 4, 4, 8)).toBeCloseTo(17 / 70, 10);
    expect(byChance(4, 4, 4, 8)).toBeCloseTo(1 / 70, 10);
    expect(byChance(0, 4, 4, 8)).toBeCloseTo(1, 10);
  });

  /**
   * A site whose truth is known: pages at random, kept when one thing is past a line, wrong one time in
   * `wrong`.
   */
  const site = (seed: number, n: number, rule: ((m: Judged) => boolean) | null, wrong = 0.08): Judged[] => {
    const u = dice(seed);
    return Array.from({ length: n }, (_, k) => {
      const m: Judged = {
        path: `/p${k}`,
        links: Math.floor(u() ** 2 * 14),
        own: Math.round(u() * 100),
        words: Math.round(40 + 1500 * u() ** 2),
        near: 1 + Math.floor(u() * 5),
        twin: null,
        kept: false,
      };
      m.kept = rule ? rule(m) !== u() < wrong : u() < 0.6;
      return m;
    });
  };
  const RULES: Array<[What, (m: Judged) => boolean]> = [
    ['links', (m) => m.links >= 3],
    ['own', (m) => m.own! >= 40],
    ['words', (m) => m.words >= 300],
    ['near', (m) => m.near! <= 2],
  ];
  for (const [what, rule] of RULES)
    test(`the real reason is ${what}: found on 60 pages, hardly ever another in its place`, () => {
      let right = 0;
      let other = 0;
      for (let seed = 1; seed <= 150; seed++) {
        const g = gateOf(site(seed, 60, rule));
        if (g?.what === what) right++;
        else if (g) other++;
      }
      expect(right).toBeGreaterThanOrEqual(140);
      expect(other).toBeLessThanOrEqual(3);
    });

  test('no reason at all: none is made up, 19 times in 20', () => {
    for (const n of [15, 60, 300]) {
      let made = 0;
      for (let seed = 1; seed <= 300; seed++) if (gateOf(site(seed + n * 1000, n, null))) made++;
      expect([n, made <= 15]).toEqual([n, true]);
    }
  });

  test('too few pages, or all of them kept: nothing is said', () => {
    expect(gateOf(site(1, 11, (m) => m.links >= 3, 0))).toBeNull();
    expect(gateOf(site(1, 60, () => true, 0))).toBeNull();
  });

  test('a page we could not measure is on neither side', () => {
    const pages = site(5, 60, (m) => m.own! >= 40, 0).map((p, k) => (k % 10 ? p : { ...p, own: null }));
    const g = gateOf(pages)!;
    expect([g.what, g.with.of + g.without.of]).toEqual(['own', 54]);
  });
});

describe('what to do about it', () => {
  const facts = [
    page('/', 'x', ['/invoice-template'], 'Acme invoices'),
    page('/invoice-template', 'x', ['/pricing'], 'Free invoice template'),
    page('/gst-invoice', 'x', [], 'GST invoice format'),
    page('/pricing', 'x', [], 'Pricing plans'),
    page('/late-fees', 'x', ['/gst-rates'], 'Late fees and GST'),
    page('/gst-rates', 'x', [], 'GST rates in India'),
  ];
  const good = new Set(['/', '/invoice-template', '/pricing', '/late-fees', '/gst-invoice']);

  test('pages about the same thing are asked to link, not those that already do, nor those Google has not kept', () => {
    // /late-fees is about GST too, but links there already.
    expect(linkFrom('/gst-rates', facts, good)).toEqual(['/gst-invoice']);
    expect(linkFrom('/gst-invoice', facts, new Set(['/pricing']))).toEqual([]);
    expect(linkFrom('/nowhere', facts, good)).toEqual([]);
  });

  test('the job names each page with where its links should come from, or the page it repeats', () => {
    const judged: Judged[] = facts.map((f) => ({
      path: f.path,
      links: f.path === '/gst-rates' ? 0 : 3,
      own: 50,
      words: 100,
      near: 1,
      twin: null,
      kept: good.has(f.path),
    }));
    const v = gateView(
      { what: 'links', at: 3, with: { kept: 31, of: 34 }, without: { kept: 4, of: 15 } },
      judged,
      facts,
    )!;
    expect([v.says, v.sides]).toEqual([
      'Google keeps the pages your other pages link to',
      ['3 links or more', 'Fewer'],
    ]);
    expect(v.pages).toEqual([{ path: '/gst-rates', has: 0, from: ['/gst-invoice'] }]);
    const p = gatePrompt('a.example', v);
    expect(p).toContain('"3 links or more": 31 of 34 kept. "Fewer": 4 of 15 kept.');
    expect(p).toContain('- /gst-rates ← /gst-invoice');
    expect(p).toContain("not a rule of Google's");

    const twins = gateView(
      { what: 'own', at: 40, with: { kept: 9, of: 10 }, without: { kept: 1, of: 8 } },
      [{ ...judged[5]!, own: 12, twin: { path: '/late-fees', share: 80 } }],
      facts,
    )!;
    expect(gatePrompt('a.example', twins)).toContain('- /gst-rates (80% of it is also on /late-fees)');
    expect(gateView(null, judged, facts)).toBeNull();
  });
});
