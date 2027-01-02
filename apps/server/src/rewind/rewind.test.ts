import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  atAge,
  firstMove,
  monthAfter,
  monthsBetween,
  movesOf,
  nextAfter,
  saysOf,
  type Rewind,
} from '../../../../packages/shared/src/rewind';
import { ArchiveBusy, archiveForTests, pagesIn, span } from './archive';
import { addCopy, copiesIn, copyId, copyNo, find, openCatalogue } from './catalogue';
import { answeredBy, headed, proofOf } from './asks';
import { readFront, type Front } from './front';
import { KINDS, kindOf, pageOf, plain } from './kinds';
import { inPieces, littleLibrary, type Web } from './little-library';
import { chosen, copiesFor, monthOf, openShelf, rewind } from './rewind';
import { trim, wanted } from './shelf';
import { atOnce } from '../lib/gently';
import * as slow from './tape';
import type { Copy } from './tape';

const frontOf = (html: string, site = 'acme.com') => atOnce(readFront(html, site));
const page = (title: string, big: string, ...links: string[]) =>
  `<!doctype html><html><head><title>${title}</title></head><body><nav>${links.map((l) => `<a href="${l}">x</a>`).join('')}</nav><h1>${big}</h1></body></html>`;

async function shelfWith(library: ReturnType<typeof littleLibrary>): Promise<Database> {
  const db = openCatalogue(':memory:');
  openShelf(db);
  for (const [no, list] of library.lists) await addCopy(db, no, inPieces(list));
  return db;
}

beforeEach(() => archiveForTests(null));
afterEach(() => archiveForTests(null));

describe('the catalogue: where a website sits in an old copy of the web', () => {
  const lines = (n: number, name = (i: number) => `com,site${String(i).padStart(5, '0')})/`) =>
    Array.from(
      { length: n },
      (_, i) =>
        `${name(i)} 20240101000000\tcdx-0000${i < n / 2 ? 0 : 1}.gz\t${(i < n / 2 ? i : i - Math.ceil(n / 2)) * 100}\t100\t${i + 1}`,
    ).join('\n');

  test('a block that starts before a site can hold its first pages, so it is always among those opened', async () => {
    const db = openCatalogue(':memory:');
    expect(await addCopy(db, 202451, inPieces(`${lines(2_000)}\n`))).toBe(2_000);
    const { blocks, more } = find(db, 202451, 'com,site00700)', 'com,site00702-');
    expect(blocks.map((b) => b.key)).toEqual([
      'com,site00699)/',
      'com,site00700)/',
      'com,site00701)/',
      'com,site00702)/',
    ]);
    expect(blocks[1]).toEqual({ key: 'com,site00700)/', file: 'cdx-00000.gz', from: 70_000, long: 100 });
    expect(more).toBe(0);
    // The second file's places start again from nothing.
    expect(find(db, 202451, 'com,site01000)', 'com,site01000-').blocks.at(-1)).toMatchObject({
      file: 'cdx-00001.gz',
      from: 0,
    });
  });

  test('an enormous site is counted, not listed', async () => {
    const db = openCatalogue(':memory:');
    await addCopy(
      db,
      202451,
      inPieces(
        lines(6_000, (i) => `com,huge)/p/${String(i).padStart(6, '0')}`),
        4_096,
      ),
    );
    const { blocks, more } = find(db, 202451, 'com,huge)', 'com,huge-');
    expect(blocks.length).toBeLessThan(2_200);
    expect(blocks.length + more).toBeGreaterThan(5_800);
    expect(blocks.length + more).toBeLessThan(6_400);
  });

  test('a list that broke off, or that says something else, leaves no copy behind', async () => {
    const db = openCatalogue(':memory:');
    await expect(addCopy(db, 202451, inPieces(`${lines(300)}\n<html>Just a moment</html>`))).rejects.toThrow(
      'a line we can’t read'.replace('’', "'"),
    );
    expect(copiesIn(db)).toEqual([]);
    await addCopy(db, 202451, inPieces(lines(300)));
    expect(copiesIn(db)).toEqual([202451]);
    expect(find(db, 202451, 'com,site00001)', 'com,site00001-').blocks.length).toBe(2);
  });

  test('copies are known by their number, newest first, and the oldest years only every second one', () => {
    expect(copyNo('CC-MAIN-2024-51')).toBe(202451);
    expect(copyId(202405)).toBe('CC-MAIN-2024-05');
    expect(
      wanted([
        'CC-MAIN-2024-51',
        'CC-MAIN-2025-05',
        'CC-MAIN-2017-51',
        'CC-MAIN-2017-47',
        'CC-MAIN-2017-43',
        'CC-MAIN-2009-2010',
        'CC-MAIN-2012',
      ]),
    ).toEqual(['CC-MAIN-2025-05', 'CC-MAIN-2024-51', 'CC-MAIN-2017-51', 'CC-MAIN-2017-43']);
    expect([monthOf(202451), monthOf(202405), monthOf(202101)]).toEqual(['2024-12', '2024-02', '2021-01']);
  });
});

describe('the reader: small reads out of a free library, at a gentle pace', () => {
  const web: Web = {
    'CC-MAIN-2024-10': {
      'https://acme.com/': page(
        'Acme',
        'Invoices in a minute',
        '/pricing',
        'https://docs.acme.com/start',
        'https://elsewhere.com/x',
      ),
      'https://www.acme.com/pricing': page('Prices', 'Prices'),
      'https://acme.com/old': 301,
      'https://acme.com/price-list.pdf': 'a file',
      'https://docs.acme.com/start': page('Help', 'Start'),
      'https://acme-shop.com/buy': page('Another site', 'Not ours'),
      'https://acmeco.com/': page('Another site', 'Not ours'),
      'https://zebra.com/': page('Zebra', 'Zebra'),
    },
  };

  test('finds a site and its parts, and nobody whose name only starts the same', async () => {
    const library = littleLibrary(web);
    archiveForTests(library.fetch);
    const db = await shelfWith(library);
    const { blocks } = find(db, 202410, ...span('acme.com'));
    const { pages, home } = await pagesIn('CC-MAIN-2024-10', blocks, 'acme.com');
    expect(pages.map((p) => `${p.door}:${p.path}`).sort()).toEqual([':', ':/pricing', 'docs:/start']);
    expect(home).not.toBeNull();
  });

  test('sixty reads may go out at once, then four a second', async () => {
    const library = littleLibrary(web);
    archiveForTests(library.fetch);
    const one = { key: '', file: 'cdx-00000.gz', from: 0, long: 60 };
    const reads = Array.from({ length: 64 }, () => pagesIn('CC-MAIN-2024-10', [one], 'acme.com').catch(() => null));
    const from = Date.now();
    await Bun.sleep(150);
    expect(library.reads.length).toBeGreaterThanOrEqual(60);
    expect(library.reads.length).toBeLessThan(62);
    await Promise.all(reads);
    expect(library.reads.length).toBe(64);
    expect(Date.now() - from).toBeGreaterThan(850);
  });

  test('when it says no, everybody stops at once and nobody asks again for a minute', async () => {
    const library = littleLibrary(web);
    archiveForTests(library.fetch);
    library.say(403);
    const one = { key: '', file: 'cdx-00000.gz', from: 0, long: 60 };
    const ends = await Promise.allSettled(
      Array.from({ length: 30 }, () => pagesIn('CC-MAIN-2024-10', [one], 'acme.com')),
    );
    expect(ends.every((e) => e.status === 'rejected' && e.reason instanceof ArchiveBusy)).toBe(true);
    const asked = library.reads.length;
    expect(asked).toBeLessThanOrEqual(6);
    library.say(206);
    await expect(pagesIn('CC-MAIN-2024-10', [one], 'acme.com')).rejects.toBeInstanceOf(ArchiveBusy);
    expect(library.reads.length).toBe(asked);
  });

  test('reads a front page: what it is called, its big words, and where it leads', () => {
    const f = frontOf(
      '<html><head><title>Acme &mdash; invoices &amp; more</title><script>document.write("<h1>no</h1>")</script></head><body><!-- <h1>old</h1> --><h1>Get <em>paid</em>\n faster</h1><a class=x href="/pricing?ref=nav">Prices</a><a href=\'https://blog.acme.com/\'>Blog</a><a href="mailto:a@acme.com">Mail</a><a href="https://twitter.com/acme">X</a><a href="/">Home</a></body></html>',
      'acme.com',
    );
    expect(f.title).toBe('Acme — invoices & more');
    expect(f.big).toBe('Get paid faster');
    expect(f.links).toEqual([
      { door: '', path: '/pricing' },
      { door: 'blog', path: '' },
    ]);
    expect(pageOf('https://notacme.com/x', 'acme.com')).toBeNull();
    expect(pageOf('https://acme.com/index.html', 'acme.com')).toEqual({ door: '', path: '' });
  });

  test('big words that move are told as the page means them, not as they are drawn', () => {
    const big = (h1: string) => frontOf(`<body>${h1}<h1>The second one</h1></body>`).big;
    expect(
      big(
        '<h1 aria-label="Where people find the time to meet"><span aria-hidden="true">Where people</span><div aria-hidden="true"><p>Intro call</p>30m</div> find the time to meet</h1>',
      ),
    ).toBe('Where people find the time to meet');
    // The line twice, the second time letter by letter.
    expect(
      big(
        '<h1>Get paid <span>faster</span><span aria-hidden="true"><b>f</b><b>a</b><b>s</b><b>t</b><b>e</b><b>r</b></span></h1>',
      ),
    ).toBe('Get paid faster');
    expect(big('<h1><b>G</b><b>e</b><b>t</b><b> </b><b>p</b><b>a</b><b>i</b><b>d</b> today</h1>')).toBe(
      'Get paid today',
    );
    expect(big('<h1>Turn it into a <em>business</em>.<!-- old words --></h1>')).toBe('Turn it into a business.');
    expect(big('<h1 aria-label="Main heading">Get paid faster</h1>')).toBe('Get paid faster');
    expect(big('<h1 aria-hidden="true"><span aria-hidden="true">Only drawn</span></h1>')).toBe('Only drawn');
    expect(big('<h1><img src="logo.png"></h1>')).toBe('The second one');
  });

  test('a broken front page still gives what it can', () => {
    expect(frontOf('<title>Acme</title><h1>Get paid')).toEqual({ title: 'Acme', big: '', links: [], says: [] });
    expect(
      frontOf(
        '<title>Acme<body><h1 class="[&>svg]:size-4">Get paid</h1><a class=">" href="/a">a</a> 1 < 2 <a href="/b',
      ),
    ).toEqual({ title: 'Acme', big: 'Get paid', links: [{ door: '', path: '/a' }], says: [] });
    const paths = (html: string) => frontOf(html).links.map((l) => l.path);
    expect(paths('<h1>Get paid</h1><script>"<a href=/no>"</script><a href="/b">b</a><svg><a href="/c"></a>')).toEqual([
      '/b',
      '/c',
    ]);
    expect(paths('<p class="x>text</p><a href=/a>a</a>')).toEqual(['/a']);
    expect(frontOf('')).toEqual({ title: '', big: '', links: [], says: [] });
  });
});

describe('what a page is for, from its address', () => {
  const k = (path: string, door = '') => kindOf({ door, path }, 'acme.com');
  test('the moves founders make', () => {
    for (const [path, kind] of [
      ['/pricing', 'prices'],
      ['/en/pricing', 'prices'],
      ['/acme-vs-bolt', 'compare'],
      ['/blog/bolt-alternatives', 'compare'],
      ['/alternatives/bolt', 'compare'],
      ['/tools/invoice-generator', 'tools'],
      ['/vat-calculator', 'tools'],
      ['/for/freelancers', 'uses'],
      ['/for-agencies', 'uses'],
      ['/use-cases/x', 'uses'],
      ['/templates', 'templates'],
      ['/integrations/slack', 'connects'],
      ['/wall-of-love', 'stories'],
      ['/customers/x', 'stories'],
      ['/blog/hello', 'blog'],
      ['/changelog', 'new'],
      ['/roadmap', 'wishes'],
      ['/state-of-invoicing', 'data'],
      ['/what-is-an-invoice', 'learn'],
      ['/de/preise', 'langs'],
      ['/u/anna', 'made'],
    ] as const)
      expect([path, k(path)]).toEqual([path, kind]);
    expect(k('/setup', 'docs')).toBe('docs');
    expect(k('/acme-vs-bolt', 'blog')).toBe('compare');
    expect([k('/', 'feedback'), k('/changelog', 'feedback')]).toEqual(['wishes', 'new']);
    expect(k('/x', 'app')).toBeNull();
  });
  test('whole words only, and small print is nobody’s move', () => {
    expect(k('/testimonial-images')).toBeNull();
    expect(k('/priceless')).toBeNull();
    expect(k('/toolset')).toBeNull();
    expect(k('/stats/anna-x7')).toBeNull();
  });
  test('what 6,500 real sites taught: a word can be somebody’s own thing, or only a way in', () => {
    const none = [
      '/users/sign_in',
      '/users/password/new',
      '/user',
      '/customers/login',
      '/projects',
      '/projects/roadgo',
      '/feedback',
      '/free',
      '/report',
      '/uses',
      '/apps',
      '/startups',
      '/extension',
      '/library/iliad',
      '/tag/converter',
      '/docs/terms.pdf',
      '/logos/acme.png',
    ];
    expect(none.map((p) => [p, k(p)])).toEqual(none.map((p) => [p, null]));
    // An article about a tool is an article, a page about a use is a use; one that lies elsewhere is there to
    // be used.
    expect([
      k('/blog/how-we-built-a-calculator'),
      k('/use-cases/logo-generator'),
      k('/image-converter'),
      k('/products/roi-calculator'),
      k('/resources/roi-calculator'),
    ]).toEqual(['blog', 'uses', 'tools', 'tools', 'tools']);
    // An article about making a tool, what a machine asks for, and one person of many. Each was counted once,
    // on a real site.
    expect([
      k('/evening-project-a-crystal-based-visitor-counter'),
      k('/instagram-bio-generator'),
      k('/api/login'),
      k('/api/v1/auth/github'),
      k('/api'),
      k('/people/11760'),
      k('/people'),
      k('/story/five-books'),
      k('/story'),
    ]).toEqual([null, 'tools', null, null, 'api', null, 'about', null, 'about']);
    // A name may start like a word everybody uses.
    expect([
      k('/pagerduty-alternative'),
      k('/appbot-vs-bolt'),
      k('/u/sign'),
      k('/pages/pricing'),
      k('/pages/why-acme'),
    ]).toEqual(['compare', 'compare', 'made', 'prices', 'features']);
    const p = (path: string) => plain({ door: '', path });
    expect(
      [
        '/image',
        '/user/login',
        '/contacts',
        '/wp-content/x',
        '/blog/feed.xml',
        '/index.php',
        '/en/terms-of-service',
        '/pages/contact',
      ].filter((x) => !p(x)),
    ).toEqual([]);
    expect(
      [
        '/image-converter',
        '/apple-music',
        '/booking',
        '/startups',
        '/pages/made-to-order',
        '/wp-engine-hosting',
        '/demos',
      ].filter(p),
    ).toEqual([]);
  });
  test('a small site says it in a section of its first page', () => {
    expect([k('/#pricing'), k('/#Pricing-2'), k('/#section-faq'), k('/#testimonials'), k('/#hero'), k('/#')]).toEqual([
      'prices',
      'prices',
      'docs',
      'stories',
      null,
      null,
    ]);
    const f = frontOf(
      '<a href="#pricing">Prices</a><a href="/#faq">Questions</a><a href="#top">Up</a><a href="#">x</a><a href="/blog#new">Blog</a><a href="https://bolt.com/#pricing">Bolt</a>',
    );
    expect(f.links.map((l) => l.path)).toEqual(['/#pricing', '/#faq', '/blog']);
    // It counts as something they had, and as no page of its own.
    const t = tapeOf('acme.com', [{ ...at('2024-01', ['/']), front: f }, at('2024-03', ['/', '/pricing', '/blog'])])!;
    expect(t.parts.map((p) => [p.name, p.age, p.grew, p.eg[0]])).toEqual([
      [
        'Prices',
        0,
        [
          [0, 0],
          [2, 1],
        ],
        'https://acme.com/pricing',
      ],
      ['Blog', 0, [[0, 1]], 'https://acme.com/blog'],
      ['Help', 0, [[0, 0]], 'https://acme.com/#faq'],
    ]);
    expect(t.size).toEqual([
      [0, 2],
      [2, 3],
    ]);
  });
  test('one long page answers in its headings, and at doors of others', () => {
    const says = (h: string) => headed(h, 'acme.com');
    for (const [heading, kind] of [
      ['Simple, transparent pricing', 'prices'],
      ['Simple pricing. No sales calls.', 'prices'],
      ['Choose the right plan for you', 'prices'],
      ['How much does Acme cost?', 'prices'],
      ['Frequently asked questions', 'docs'],
      ['Questions? We’ve got answers.', 'docs'],
      ['What our customers are saying', 'stories'],
      ['Testimonials', 'stories'],
      ['Who it’s for', 'uses'],
      ['Integrates with your favorite tools', 'connects'],
      ['Meet the founders', 'about'],
      ['How it works', 'how'],
      ['How does Acme work?', 'how'],
      ['How Acme works', 'how'],
      ['Is it really free?', 'prices'],
      ['Is there a free plan?', 'prices'],
      ['Who can use Acme?', 'uses'],
      ['Does it work with Lovable, Bolt or Cursor?', 'connects'],
      ['Why use Acme over Bolt?', 'compare'],
      ['Trusted by 10,000+ teams', 'community'],
      ['Don’t take our word for it', 'stories'],
      ['Is Acme open source?', 'api'],
      ['How to play', 'docs'],
      ['What’s next?', 'wishes'],
      [
        'Hi there! I’m Anna. I am a developer from Porto, and I make small things that people like to use every day.',
        'about',
      ],
      ['About Acme', 'about'],
      ['About us', 'about'],
      ['Acme vs. Bolt', 'compare'],
      ['How Acme compares', 'compare'],
      ['What’s new', 'new'],
      ['Latest from the blog', 'blog'],
      ['Join our Discord', 'community'],
      ['Become an affiliate', 'partners'],
      ['Our roadmap', 'wishes'],
    ] as const)
      expect([heading, says(heading)]).toEqual([heading, kind]);
    // What they sell, what they boast of, and words that only begin like one. Each stands on a real front
    // page.
    for (const heading of [
      'Pricing as code',
      'Support plans',
      'Add testimonials to your website with no coding!',
      'Privacy-friendly Google Analytics alternative',
      'React vs Vue',
      'Is there a free trial?',
      'Is it free of ads?',
      'Do you work with insurance companies?',
      'About the game',
      'How we got paid',
      'Start a paid plan',
      'Billions of people are about to change course.',
      '',
      '???',
      'what '.repeat(500),
    ])
      expect([heading.slice(0, 40), says(heading)]).toEqual([heading.slice(0, 40), null]);
    const f = frontOf(
      '<h1>Get paid</h1><section id="testimonials"><h2>Loved</h2></section><h2>Simple <em>pricing</em></h2><h3 aria-hidden="true">FAQ<h3>Who it’s for</h3><a href="https://discord.gg/abc">Chat</a><a href="https://acme.canny.io/">Vote</a><a href="https://x.com/acme">X</a><a href="/about">About</a>',
    );
    expect(f.big).toBe('Get paid');
    expect(answeredBy(f, 'acme.com')).toEqual(['prices', 'uses', 'stories', 'docs', 'wishes', 'community', 'about']);
    expect([...proofOf(f, 'acme.com')]).toEqual([
      ['prices', '“Simple pricing”'],
      ['uses', '“Who it’s for”'],
      ['stories', '#testimonials'],
      ['docs', '“FAQ”'],
      ['wishes', 'acme.canny.io/'],
      ['community', 'discord.gg/abc'],
      ['about', '“About”'],
    ]);
    // A headline that was never closed ends where the next heading starts, as it does in a browser.
    expect(frontOf('<h1>Get paid<h2>Pricing</h2>')).toEqual({
      title: '',
      big: 'Get paid',
      links: [],
      says: [['prices', 'Pricing']],
    });
  });
  /** What a piece of a page answers, and by what. */
  const by = (html: string, site = 'acme.com') => Object.fromEntries(proofOf(frontOf(html, site), site));
  test('a price in the middle of a text is a price; money that isn’t one is not', () => {
    for (const [html, price] of [
      ['<p>Then <b>$9</b><span>/month</span>.</p>', '“$9 /month”'],
      ['<p>&euro;4.99 per user</p>', '“€4.99 per user”'],
      ['<li>24 $/Year</li>', '“24 $/Year”'],
      ['<p>₹1,999 / month</p>', '“₹1,999 / month”'],
      ['<p>$99 once</p>', '“$99 once”'],
      ['<p>$49 one-time</p>', '“$49 one-time”'],
      ['<p>Acme is 100% free.</p>', '“100% free”'],
      ['<p>Free and open source</p>', '“Free and open source”'],
      ['<p>It’s free, and stays so.</p>', '“It’s free,”'],
      ['<p>Start with the free plan</p>', '“free plan”'],
      ['<p>A mug.</p><b>$24.00</b><button>Add to cart</button>', '“$24.00”'],
      ['<button>Buy now</button><p>Basket: $0.00</p><p>$ 89 usd</p>', '“$ 89”'],
    ] as const)
      expect([html, by(html).prices]).toEqual([html, price]);
    for (const html of [
      '<p>They raised $2M in 2021.</p>',
      '<p>Salary: $45,000/year</p>',
      '<p>Feel free to write.</p>',
      '<p>Start your free trial.</p>',
      '<p>Free of ads.</p>',
      '<p>Hands-free calls</p>',
      '<p>No fee set</p>',
      '<p>The book is $12.</p>',
      '<button>Buy now</button><p>Basket: $0.00</p>',
      '<title>Free forever</title>',
      '<!-- $9 a month --><script>"$9 a month"</script>',
    ])
      expect([html, by(html).prices]).toEqual([html, undefined]);
    // Wherever the text was cut to be looked through, none is lost, and it is found once.
    for (let pad = 5_900; pad < 6_100; pad += 7)
      expect(by(`<p>${'x'.repeat(pad)} it costs $9 a month, or $90 a year</p>`).prices).toBe('“$9 a month”');
  });
  test('who makes it is who stands after “made by”, not who made the website or its pictures', () => {
    for (const [html, who] of [
      ['<footer>Made with <i>♥</i> in Porto by <a href="https://x.com/anna">Anna</a></footer>', '“by Anna”'],
      ['<p>A side project by&nbsp;<a href="/x">@anna</a></p>', '“by @anna”'],
      ['<h1>Hey, I’m Anna.</h1>', '“Hey, I’m Anna.”'],
    ] as const)
      expect([html, by(html).about]).toEqual([html, who]);
    for (const html of [
      '<p>Website made by <a href="https://bolt.com">Bolt Studio</a></p>',
      '<p>Icons created by <a href="https://bolt.com">Bolt</a></p>',
      '<p>Loved by <a href="/x">Anna</a></p>',
      '<p>Made with <a href="https://bolt.com">Bolt</a></p>',
      '<p>Stand by <a href="/x">us</a></p>',
    ])
      expect([html, by(html).about]).toEqual([html, undefined]);
  });
  test('a menu may be buttons, and a list of questions may have no name', () => {
    expect(
      by(
        '<nav><button>Pricing</button><button aria-label="Changelog"><svg></svg></button><a href="javascript:void(0)">How it works</a><a href="https://acme.notion.site/abc">Help center</a></nav>',
      ),
    ).toEqual({ prices: '“Pricing”', how: '“How it works”', docs: '“Help center”', new: '“Changelog”' });
    expect(
      by(
        '<details><summary>Can I cancel?</summary>Yes.</details><details><summary>What will it cost?</summary>Soon.</details><dl><dt>Do I need a card?<dd>No.</dl>',
      ),
    ).toEqual({ prices: '“What will it cost?”', docs: '“Can I cancel?”' });
    // Shadcn's list of questions: a button in a heading. Each is one question, not two.
    expect(by('<h3><button>Can I cancel?</button></h3><h3><button>Do I need a card?</button></h3>')).toEqual({});
    // Titles of articles ask too, and aren't there to answer a visitor.
    expect(
      by(
        '<h2><a href="/p/1">Why do cats purr?</a></h2><a href="/p/2"><h2>How does a clock work?</h2></a><h2><a href="/p/3">Is tea better?</a></h2>',
      ),
    ).toEqual({});
    expect([
      by('<h3>For freelancers</h3><h3>For agencies</h3>').uses,
      by('<h3>For freelancers</h3>').uses,
      by('<h3>For Android</h3><h3>For Mac</h3>').uses,
    ]).toEqual(['“For freelancers”', undefined, undefined]);
  });
  test('its code, its users: “GitHub” may be the code of this, or all its maker ever did', () => {
    const api = (html: string, site?: string) => by(html, site).api;
    expect([
      api('<a href="https://github.com/anna/koko-analytics"><svg></svg></a>', 'kokoanalytics.com'),
      api('<a href="https://github.com/anna/thing">Star us on GitHub</a>'),
    ]).toEqual(['github.com/anna/koko-analytics', '“Star us on GitHub”']);
    expect([
      api('<a href="https://github.com/anna">GitHub</a>'),
      api('<a href="https://github.com/jekyll/minima">Minima</a>'),
    ]).toEqual([undefined, undefined]);
    const who = (html: string) => by(html).community;
    expect([
      who('<p>Used by 900+ teams</p>'),
      who('<p>Join over 1,000 founders</p>'),
      who('<a href="https://www.reddit.com/r/acme/">r/acme</a>'),
    ]).toEqual(['“Used by 900+ teams”', '“Join over 1,000 founders”', 'reddit.com/r/acme/']);
    // A letter to subscribers, one talk on Reddit, a program that answers, and an app it works with.
    for (const html of [
      '<p>Join 5,000+ subscribers</p>',
      '<a href="https://reddit.com/r/cars/comments/abc/hello/">said</a>',
      '<a href="https://t.me/AcmeBot">Telegram</a>',
      '<a href="/x">Slack</a>',
    ])
      expect([html, who(html)]).toEqual([html, undefined]);
  });
  test('what it answered a year in is told from the one copy nearest to it', () => {
    const f = (...links: string[]) => front('Acme', 'Invoices in a minute', ...links);
    const story = (months: Array<[string, string[]]>) =>
      tapeOf(
        'acme.com',
        months.map(([m, l]) => at(m, ['/'], f(...l))),
      )!.year;
    expect(
      story([
        ['2024-01', ['/pricing']],
        ['2024-11', ['/pricing', '/about']],
        ['2025-02', ['/pricing', '/blog', '/careers']],
        ['2025-06', ['/pricing', '/blog', '/roadmap']],
      ]),
    ).toEqual(['prices', 'blog']);
    expect(
      story([
        ['2024-01', ['/pricing']],
        ['2024-05', ['/pricing', '/blog']],
      ]),
    ).toBeNull();
  });
  test('against a rival, or only two things side by side', () => {
    expect([
      k('/blog/acme-vs-bolt'),
      k('/bolt-vs-acme'),
      k('/vs-bolt'),
      k('/help/best-alternatives-to-bolt'),
      k('/scheduling/bolt-alternative'),
    ]).toEqual(Array(5).fill('compare'));
    expect([
      k('/blog/react-vs-vue'),
      k('/docs/api-vs-sdk'),
      k('/guides/zoom-vs-meet'),
      k('/guides/zoom-alternatives'),
    ]).toEqual(['blog', 'docs', 'learn', 'learn']);
    // An app it works with, a template by that name, a wish somebody wrote, and somebody's own page.
    expect([
      k('/integrations/vs-code'),
      k('/templates/linktree-alternative'),
      k('/p/a-backend-alternative', 'feedback'),
      k('/anna/rock-vs-jazz'),
    ]).toEqual(['connects', 'templates', 'wishes', null]);
    // A short name counts only as a word of its own.
    expect([
      kindOf({ door: '', path: '/cal-vs-bolt' }, 'cal.com'),
      kindOf({ door: '', path: '/blog/calcom-vs-bolt' }, 'cal.com'),
      kindOf({ door: '', path: '/blog/local-vs-global' }, 'cal.com'),
    ]).toEqual(['compare', 'compare', 'blog']);
    // The address often says a little more than the name does.
    expect(kindOf({ door: '', path: '/blog/bolt-vs-acme' }, 'getacme.com')).toBe('compare');
    expect(plain({ door: '', path: '/privacy-policy' })).toBe(true);
    expect(plain({ door: 'app', path: '/x' })).toBe(true);
    expect(plain({ door: '', path: '/hello' })).toBe(false);
  });
});

const [tapeOf, startOf, newOwner] = [
  (...a: Parameters<typeof slow.tapeOf>) => atOnce(slow.tapeOf(...a)),
  (...a: Parameters<typeof slow.startOf>) => atOnce(slow.startOf(...a)),
  (...a: Parameters<typeof slow.newOwner>) => atOnce(slow.newOwner(...a)),
];
const front = (title: string, big: string, ...links: string[]): Front => ({
  title,
  big,
  links: links.map((l) => pageOf(`https://acme.com${l}`, 'acme.com')!),
  says: [],
});
const at = (month: string, pages: string[], f?: ReturnType<typeof front>): Copy => ({
  no: Number(month.replace('-', '')),
  month,
  pages: pages.map((p) => pageOf(p.startsWith('http') ? p : `https://acme.com${p}`, 'acme.com')!),
  front: f ?? null,
});

describe('the story: how a website was built', () => {
  test('what came when, how old it was, and how its first page changed', () => {
    const t = tapeOf('acme.com', [
      at('2023-11', []),
      at('2024-01', ['/', '/pricing'], front('Acme', 'Invoices in a minute', '/pricing')),
      at('2024-03', ['/', '/pricing', '/acme-vs-bolt'], front('Acme 🚀', 'Invoices in a minute!', '/pricing')),
      at(
        '2024-07',
        ['/', '/tools/vat', '/tools/tip', '/blog/one'],
        front('Acme', 'Get paid faster Get paid faster', '/pricing', '/for-agencies'),
      ),
    ])!;
    expect([t.born, t.last, t.age, t.looked, t.seen]).toEqual(['2024-01', '2024-07', 6, 4, 3]);
    expect(t.parts.map((p) => [p.kind, p.at, p.age, p.not])).toEqual([
      ['prices', '2024-01', 0, null],
      ['compare', '2024-03', 2, '2024-01'],
      ['tools', '2024-07', 6, '2024-03'],
      ['uses', '2024-07', 6, '2024-03'],
      ['blog', '2024-07', 6, '2024-03'],
    ]);
    expect(t.parts.find((p) => p.kind === 'compare')!.eg).toEqual(['https://acme.com/acme-vs-bolt']);
    // A smiley and an exclamation mark are no new words.
    expect(t.words.map((w) => [w.age, w.big])).toEqual([
      [0, 'Invoices in a minute'],
      [6, 'Get paid faster'],
    ]);
    expect(t.size).toEqual([
      [0, 2],
      [2, 3],
      [6, 7],
    ]);
    // Asked about an age, it says what there was then and what came after.
    expect(atAge(t, 3)).toMatchObject({ known: true, pages: 3, parts: [{ kind: 'prices' }, { kind: 'compare' }] });
    expect(atAge(t, 9).known).toBe(false);
    expect(
      nextAfter(t, 3)
        .map((p) => p.kind)
        .sort(),
    ).toEqual(['blog', 'tools', 'uses']);
  });

  test('a first page that only says its name is told by its title', () => {
    expect(saysOf({ title: 'Carrd - Simple, free, fully responsive one-page sites', big: 'Carrd' }, 'carrd.co')).toBe(
      'Simple, free, fully responsive one-page sites',
    );
    expect(saysOf({ title: 'PostHog - open source product analytics', big: '' }, 'posthog.com')).toBe(
      'open source product analytics',
    );
    expect(saysOf({ title: 'Lovable', big: 'Idea to app in seconds.' }, 'lovable.dev')).toBe('Idea to app in seconds.');
    expect(saysOf({ title: 'Lovable', big: 'Lovable' }, 'lovable.dev')).toBe('Lovable');
    expect(saysOf({ title: '', big: '' }, 'x.com')).toBe('');
  });

  test('its users’ own pages are counted together, and nobody is named', () => {
    const people = Array.from({ length: 40 }, (_, i) => `/person-${i}`);
    const t = tapeOf('acme.com', [
      at('2024-01', ['/', '/pricing'], front('Acme', 'Book me', '/pricing', '/signals')),
      at('2024-04', ['/', ...people, '/signals/one']),
    ])!;
    const made = t.parts.find((p) => p.kind === 'made')!;
    expect(made.grew.at(-1)![1]).toBeGreaterThan(25);
    expect(made.eg).toEqual([]);
    expect(JSON.stringify(t)).not.toContain('person-');
    // The makers' own pages don't grow because a user signed up.
    expect(t.size.at(-1)![1]).toBeLessThan(6);
  });

  test('a user shown on the front page for a month is not named; what it leads to month after month is', () => {
    const people = Array.from({ length: 40 }, (_, i) => `/person-${i}`);
    const many = (of: string) => Array.from({ length: 9 }, (_, i) => `/${of}/${i}`);
    const months = ['2024-01', '2024-02', '2024-03', '2024-04'];
    const t = tapeOf(
      'acme.com',
      months.map((m, i) =>
        at(
          m,
          ['/', ...people, ...many('anna'), ...many('method')],
          front('Acme', 'Write better', '/method', ...(i < 2 ? ['/anna'] : [])),
        ),
      ),
    )!;
    expect(t.parts.map((p) => p.name)).toContain('/method');
    expect(JSON.stringify(t.parts)).not.toContain('anna');
    // On a site that isn't full of people, once is enough.
    expect(
      tapeOf('acme.com', [
        at('2024-01', ['/', ...many('method')], front('Acme', 'Write better', '/method')),
      ])!.parts.map((p) => p.name),
    ).toEqual(['/method']);
  });

  test('a name that belonged to somebody else before starts again with its new owner', () => {
    const gone = [
      at('2016-02', ['/', '/shoes']),
      at('2017-03', ['/'], front('acme.com is for sale', 'Buy this domain')),
      at('2024-01', ['/', '/pricing']),
      at('2024-02', ['/', '/pricing']),
    ];
    expect(startOf(gone, 'acme.com')).toBe(2);
    expect(tapeOf('acme.com', gone)!.born).toBe('2024-01');
    // Two years with nothing: another owner too.
    expect(tapeOf('acme.com', [at('2016-02', ['/', '/shoes']), at('2024-01', ['/'])])!.born).toBe('2024-01');
    expect(
      tapeOf('acme.com', [at('2016-02', ['/', '/pricing']), at('2017-03', ['/'], front('Buy this domain', ''))])!.born,
    ).toBe('2016-02');
    expect(tapeOf('acme.com', [at('2016-02', [])])).toBeNull();
  });

  test('a new owner is told from a website that was made again', () => {
    const shop = (month: string) =>
      at(
        month,
        [
          '/',
          '/cart.php',
          '/register.php',
          '/about',
          '/vps-hosting.php',
          '/domainchecker.php',
          '/clientarea.php',
          '/pos-hosting.php',
          '/plans/one',
        ],
        front('Portal Home - Acorn Ltd', 'Reliable hosting for your website', '/cart.php'),
      );
    const mine = (month: string) =>
      at(
        month,
        ['/', '/pricing', '/docs/start', '/docs/auth', '/blog/one', '/blog/two', '/customers/bo', '/about'],
        front('Acme | Invoices for developers', 'Get paid faster', '/pricing'),
      );
    const sold = [
      shop('2019-05'),
      at('2019-09', ['/', '/cart.php']),
      shop('2020-04'),
      at('2021-09', ['/pricing', '/docs/start']),
      mine('2022-01'),
      mine('2022-05'),
    ];
    expect(newOwner(sold, 'acme.com')).toBe(3);
    expect(tapeOf('acme.com', sold)!.born).toBe('2021-09');
    // The same people, new pages and new words, but their own name in the title all along.
    expect(
      newOwner(
        [at('2019-05', ['/', '/aa', '/bb', '/cc', '/dd', '/ee'], front('Acme', 'Hosting')), mine('2022-01')],
        'acme.com',
      ),
    ).toBe(0);
    // New words, but the old pages live on.
    expect(
      newOwner(
        [
          at(
            '2019-05',
            ['/', '/pricing', '/docs/start', '/blog/one', '/blog/old', '/docs/old', '/bills/one'],
            front('Billing for shops', 'Bills'),
          ),
          mine('2022-01'),
        ],
        'acme.com',
      ),
    ).toBe(0);
    // Too little on one side to say anything.
    expect(newOwner([at('2019-05', ['/', '/x'], front('Something', 'Else')), mine('2022-01')], 'acme.com')).toBe(0);
  });

  test('months are counted the way people do', () => {
    expect(monthsBetween('2023-11', '2024-02')).toBe(3);
    expect(monthAfter('2023-11', 3)).toBe('2024-02');
    expect(monthAfter('2023-12', 0)).toBe('2023-12');
  });
});

describe('which copies are opened', () => {
  const all = Array.from({ length: 11 }, (_, y) =>
    ['05', '10', '15', '20', '25', '30', '35', '40', '45', '50'].map((w) => Number(`${2015 + y}${w}`)),
  ).flat();
  test('finds the first day by halves, then opens each of its first months and fewer later', async () => {
    const asked: number[] = [];
    const nos = await copiesFor(all, async (no) => (asked.push(no), no >= 202320));
    expect(new Set(asked).size).toBeLessThan(24);
    // One or two from before, to know since when it wasn't there.
    expect(nos.filter((no) => no < 202320).length).toBeGreaterThan(0);
    expect(nos.filter((no) => no < 202320).length).toBeLessThan(3);
    expect(nos).toContain(202320);
    expect(nos.filter((no) => no >= 202320 && no < 202450).length).toBe(16);
    expect(nos.at(-1)).toBe(202550);
    expect(nos.length).toBeLessThanOrEqual(44);
  });
  test('a copy that missed the site by chance doesn’t make it younger', async () => {
    const nos = await copiesFor(all, async (no) => no >= 201820 && no !== 202230 && no !== 202110);
    expect(nos.includes(201820)).toBe(true);
    expect(nos.length).toBeLessThanOrEqual(44);
  });
  test('a site no copy holds costs a few looks and has no story', async () => {
    let looks = 0;
    expect(await copiesFor(all, async () => (looks++, false))).toEqual([]);
    expect(looks).toBeLessThan(12);
  });
  test('of a site with thousands of blocks, three that lie apart are opened', () => {
    const b = Array.from({ length: 100 }, (_, i) => ({ key: String(i), file: 'f', from: i, long: 1 }));
    expect(chosen(b).map((x) => x.key)).toEqual(['0', '50', '99']);
    expect(chosen(b.slice(0, 2)).length).toBe(2);
  });
});

describe('a whole rewind, through a library written like the real one', () => {
  const web: Web = {
    'CC-MAIN-2023-50': { 'https://other.com/': page('Other', 'Other') },
    'CC-MAIN-2024-10': {
      'https://acme.com/': page('Acme', 'Invoices in a minute', '/pricing'),
      'https://acme.com/pricing': page('Prices', 'Prices'),
      'https://other.com/': page('Other', 'Other'),
    },
    'CC-MAIN-2024-22': {
      'https://acme.com/': page('Acme', 'Get paid faster', '/pricing', '/acme-vs-bolt'),
      'https://acme.com/tools/vat': page('VAT', 'VAT'),
      'https://other.com/': page('Other', 'Other'),
    },
  };
  test('tells the story, says each copy as it opens it, and never reads a page twice', async () => {
    const library = littleLibrary(web);
    archiveForTests(library.fetch);
    const db = await shelfWith(library);
    const told: string[] = [];
    const t = (await rewind(db, 'acme.com', { tell: (x) => told.push(`${x.done}/${x.of} ${x.month}`) }))!;
    expect(t.born).toBe('2024-03');
    expect(t.parts.map((p) => p.kind).sort()).toEqual(['compare', 'prices', 'tools']);
    expect(t.words.map((w) => w.big)).toEqual(['Invoices in a minute', 'Get paid faster']);
    expect(told).toEqual(['1/3 2023-12', '2/3 2024-03', '3/3 2024-05']);
    const reads = library.reads.length;
    expect(await rewind(db, 'acme.com')).toEqual(t);
    expect(library.reads.length).toBe(reads);
    expect(await rewind(db, 'nobody.com')).toBeNull();
  });

  test('when somebody else had the name before, the new owner’s first months are read closely', async () => {
    const shop = {
      'https://acme.com/': page('Portal Home - Acorn Ltd', 'Hosting', '/vps-hosting.php'),
      ...Object.fromEntries(
        ['one', 'two', 'three', 'four', 'five'].map((x) => [`https://acme.com/${x}-hosting.php`, page(x, x)]),
      ),
    };
    const mine = (big: string, ...more: string[]) => ({
      'https://acme.com/': page('Acme', big, '/pricing'),
      ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', ...more].map((x) => [`https://acme.com/docs/${x}`, page(x, x)])),
    });
    const years: Web = Object.fromEntries(
      ['2019-05', '2019-26', '2019-47', '2020-10', '2020-29', '2020-50', '2021-10', '2021-31'].map((c) => [
        `CC-MAIN-${c}`,
        shop,
      ]),
    );
    // Every month from 2022: after 30 months of the shop, a copy only every fifth month would have been
    // opened.
    ['2022-05', '2022-10', '2022-14', '2022-18', '2022-23', '2022-27', '2022-31', '2022-36'].forEach(
      (c, i) => (years[`CC-MAIN-${c}`] = mine(`Words ${String.fromCharCode(97 + i).repeat(4)}`, `new${i}`)),
    );
    const library = littleLibrary(years, { lines: 20 });
    archiveForTests(library.fetch);
    const t = (await rewind(await shelfWith(library), 'acme.com'))!;
    expect(t.born).toBe('2022-02');
    expect(t.words.length).toBe(8);
    expect(JSON.stringify(t)).not.toContain('hosting');
  });

  test('the shelf lets go of what nobody has asked for in a long time', async () => {
    const db = openCatalogue(':memory:');
    openShelf(db);
    for (let i = 0; i < 5; i++) {
      db.query('INSERT INTO asked VALUES (?, ?)').run(`s${i}.com`, i);
      db.query("INSERT INTO held VALUES (?, 202410, 'x')").run(`s${i}.com`);
    }
    expect(trim(db, 3)).toBe(2);
    expect((db.query('SELECT site FROM held ORDER BY site').all() as { site: string }[]).map((r) => r.site)).toEqual([
      's2.com',
      's3.com',
      's4.com',
    ]);
    expect(trim(db, 3)).toBe(0);
  });
});

describe('what they had at your age', () => {
  const lines: Record<string, { name: string; line: string; asks: string; found?: boolean }> = KINDS;
  const tape = (site: string, age: number, parts: Record<string, number>): Rewind => ({
    site,
    born: '2023-01',
    last: '2026-01',
    age,
    looked: 10,
    seen: 10,
    words: [],
    size: [],
    place: [],
    big: false,
    year: null,
    parts: Object.entries(parts).map(([kind, a]) => ({
      kind,
      name: kind,
      at: monthAfter('2023-01', a),
      age: a,
      not: null,
      grew: [
        [a, 1],
        [a + 6, 9],
      ] as Array<[number, number]>,
      eg: [`https://${site}/${kind}`],
    })),
  });
  const others = [
    tape('a.com', 36, { prices: 0, compare: 2, blog: 9, jobs: 1 }),
    tape('b.com', 36, { prices: 1, compare: 4, tools: 8, jobs: 2 }),
    tape('c.com', 20, { prices: 0, compare: 30 }),
  ].map((t) => ({ host: t.site, name: t.site, tape: t }));

  test('the first move is the one most of them had made by your age and you haven’t', () => {
    const moves = movesOf(4, new Map([['prices', 0]]), others, lines);
    const first = firstMove(moves)!;
    expect([first.kind, first.had, first.soon]).toEqual(['compare', 2, 0]);
    expect(first.who.map((w) => [w.host, w.age, w.pages])).toEqual([
      ['a.com', 2, 1],
      ['b.com', 4, 1],
      ['c.com', 30, 9],
    ]);
    // What you have is last, and hiring is a fact about them, no advice for you.
    expect(moves.map((m) => m.kind)).toEqual(['compare', 'tools', 'blog', 'jobs', 'prices']);
  });
  test('of two as common, the page a stranger can find goes first; of a common and a rare one, the common one', () => {
    const parts: Array<Record<string, number>> = [
      { wishes: 1, uses: 2 },
      { wishes: 3, uses: 9, docs: 1 },
      { docs: 1 },
      { docs: 2 },
    ];
    const t = parts.map((p, i) => ({ host: `${i}.com`, name: `${i}`, tape: tape(`${i}.com`, 30, p) }));
    expect(movesOf(4, new Map(), t, lines).map((m) => [m.kind, m.had, m.soon])).toEqual([
      ['docs', 3, 0],
      ['uses', 1, 1],
      ['wishes', 2, 0],
    ]);
  });
  test('nothing to say when you have all they had, or when nobody could be read', () => {
    expect(
      firstMove(
        movesOf(
          4,
          new Map([
            ['prices', 0],
            ['compare', 1],
            ['blog', 1],
            ['tools', 1],
          ]),
          others,
          lines,
        ),
      ),
    ).toBeNull();
    expect(firstMove(movesOf(4, new Map(), [], lines))).toBeNull();
    // Three years later is no "had it at your age".
    expect(firstMove(movesOf(4, new Map([['prices', 0]]), [others[2]!], lines))).toBeNull();
  });
});
