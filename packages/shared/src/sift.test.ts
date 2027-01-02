import { describe, expect, test } from 'bun:test';
import {
  bandOf,
  cleanSift,
  explainFormula,
  formulaOf,
  fromAddress,
  groupsOf,
  inPlaces,
  isFormula,
  joined,
  LENSES,
  lensHolds,
  likeThese,
  NOTHING,
  partsOf,
  readWords,
  SIFT_BANDS,
  siftAllJob,
  siftJob,
  stays,
  tellingWords,
  toAddress,
  usualOf,
  without,
  type LensId,
  type Sift,
  type SiftRow,
  type Usual,
} from './sift';

/**
 * The dentist from the post that started this (Search Console, 8 words or more), and the short searches
 * around them.
 */
const LONG: Array<[string, number, number]> = [
  ['how much does a dental implant cost without insurance in austin', 14, 1930],
  ['is it better to get a root canal or pull the tooth', 9, 1410],
  ['how long does it take to recover from wisdom teeth removal', 21, 1280],
  ['what to do if a crown falls out on the weekend', 6, 1105],
  ['can you get invisalign if you have a missing tooth', 3, 960],
  ['how often should adults get dental x-rays if nothing hurts', 4, 870],
  ['best dentist in north austin for people with dental anxiety', 11, 790],
  ['does teeth whitening work on crowns and old fillings', 2, 640],
  ['what is the cheapest way to replace a missing front tooth', 5, 610],
  ['how do i know if my child needs braces early', 1, 540],
  ['emergency dentist open on sunday near north austin texas', 8, 505],
];
const SHORT: Array<[string, number, number]> = [
  ['dentist austin', 90, 9000],
  ['northgate dental', 300, 900],
  ['northgate dental reviews', 40, 200],
  ['dental implant cost', 5, 3100],
  ['dental implants price', 2, 700],
  ['invisalign vs braces', 0, 400],
  ['root canal', 0, 5200],
  ['teeth whitening', 1, 2600],
  ['dentist near me', 60, 8000],
  ['aspen dental austin', 0, 340],
  ['broken tooth', 2, 420],
  ['dentista en español austin', 1, 60],
  ['cost of a dental implant', 1, 300],
];
const row = ([q, clicks, shown]: [string, number, number], more: Partial<SiftRow> = {}): SiftRow => ({
  q,
  clicks,
  shown,
  page: 'northgate.test/',
  pages: 1,
  place: 8,
  before: null,
  mine: q.includes('northgate'),
  ...more,
});
const ROWS = [...LONG, ...SHORT].map((r) => row(r));
const U: Usual = { ctr: Array.from({ length: 51 }, () => 5), before: true, rivals: ['aspen dental'] };
const keep = (s: Sift) => ROWS.filter((r) => stays(r, s, U)).map((r) => r.q);
const only = (...lenses: LensId[]) => keep({ lenses });

describe('one press', () => {
  test('long questions: the eleven of the picture, and nothing else', () => {
    expect(only('long')).toEqual(LONG.map((r) => r[0]));
    expect(formulaOf({ lenses: ['long'] }).match).toEqual(['^(\\S+\\s+){7,}\\S+$']);
  });
  test('two together, which Google’s own screen cannot do', () => {
    expect(only('long', 'best')).toEqual(['best dentist in north austin for people with dental anxiety']);
    expect(only('long', 'buy')).toEqual([
      'how much does a dental implant cost without insurance in austin',
      'what is the cheapest way to replace a missing front tooth',
    ]);
  });
  test('each lens keeps what it says it keeps', () => {
    expect(only('compare')).toEqual(['invisalign vs braces']);
    expect(only('near')).toEqual(['dentist near me']);
    expect(only('name')).toEqual(['northgate dental', 'northgate dental reviews']);
    expect(only('rival')).toEqual(['aspen dental austin']);
    expect(only('trouble')).toEqual(['broken tooth']);
    expect(only('language')).toEqual(['dentista en español austin']);
    expect(only('unseen')).toEqual(['invisalign vs braces', 'root canal', 'aspen dental austin']);
    expect(only('stranger')).toHaveLength(ROWS.length - 2);
    expect(only('ask')).toContain('is it better to get a root canal or pull the tooth');
    expect(only('ask')).not.toContain('best dentist in north austin for people with dental anxiety');
    expect(only('told')).toEqual(['how do i know if my child needs braces early']);
  });
  test('what needs a push is told from the numbers', () => {
    const r = (more: Partial<SiftRow>) => row(['x y', 1, 100], more);
    const holds = (id: LensId, x: SiftRow) => lensHolds(id, x, U);
    expect([10, 11, 20, 21].map((place) => holds('almost', r({ place })))).toEqual([false, true, true, false]);
    expect([3, 4, 10, 11].map((place) => holds('lift', r({ place })))).toEqual([false, true, true, false]);
    expect(holds('weak', r({ clicks: 2 }))).toBe(true);
    expect(holds('weak', r({ clicks: 3 }))).toBe(false);
    expect(holds('fight', r({ pages: 2 }))).toBe(true);
    expect(holds('new', r({}))).toBe(true);
    expect(lensHolds('new', r({}), { ...U, before: false })).toBe(false);
    const was = { place: 12, shown: 40, clicks: 1 };
    expect([holds('up', r({ place: 9, before: was })), holds('down', r({ place: 9, before: was }))]).toEqual([
      true,
      false,
    ]);
    expect([holds('up', r({ place: 14, before: was })), holds('down', r({ place: 14, before: was }))]).toEqual([
      false,
      true,
    ]);
    expect(holds('up', r({ place: 11, before: was }))).toBe(false);
  });
  test('what is usual here is measured here, and only where enough people looked', () => {
    const u = usualOf(
      [
        row(['a', 30, 300], { place: 3 }),
        row(['b', 0, 100], { place: 3.2 }),
        row(['c', 9, 90], { place: 5 }),
        row(['northgate', 900, 1000], { place: 3 }),
      ],
      { before: false, rivals: ['Aspen'] },
    );
    expect(u.ctr[3]).toBeCloseTo(7.5);
    expect(u.ctr[5]).toBeNull();
    expect(u.rivals).toEqual(['aspen']);
  });
  test('every formula is one Google takes: no look-around, no reference back, none too long', () => {
    for (const l of LENSES) {
      if (!l.formula) continue;
      expect(l.formula).not.toMatch(/\(\?[=!<]|\\[1-9]/);
      expect(l.formula.length).toBeLessThan(4096);
      expect(() => new RegExp(l.formula!)).not.toThrow();
    }
    expect(LENSES.every((l) => Boolean(l.formula) !== Boolean(l.rule))).toBe(true);
  });
});

describe('plain words', () => {
  const read = (t: string) => readWords(t).sift;
  test.each<[string, Sift]>([
    ['long questions', { lenses: ['long'] }],
    ['long questions about cost that nobody clicks', { lenses: ['long', 'unseen'], has: ['cost'] }],
    ['searches with 8 or more words', { lenses: [], words: 8 }],
    ['8+ word queries', { lenses: [], words: 8 }],
    ['show me all questions with no clicks in the last 3 months', { lenses: ['ask', 'unseen'], days: 90 }],
    ['keywords almost on page one', { lenses: ['almost'] }],
    ['what is on page 2 of google', { lenses: ['almost'] }],
    ['which searches are we losing', { lenses: ['down'] }],
    ['new searches this month', { lenses: ['new'], days: 28 }],
    ['non-branded searches', { lenses: ['stranger'] }],
    ['searches without my name', { lenses: ['stranger'] }],
    ['people who searched my brand', { lenses: ['name'] }],
    ['searches that mention a competitor', { lenses: ['rival'] }],
    ['people comparing invisalign', { lenses: ['compare'], has: ['invisalign'] }],
    ['position 4 to 10 shown more than 500 times', { lenses: [], place: [4, 10], shown: 500 }],
    ['top 3', { lenses: [], place: [1, 3] }],
    ['two of my pages fighting for the same search', { lenses: ['fight'] }],
    ['on phones in india', { lenses: [], country: 'ind', device: 'mobile' }],
    ['queries on /blog/implants with low ctr', { lenses: ['weak'], page: '/blog/implants' }],
    ['"root canal" without the word free', { lenses: [], has: ['root canal'], not: ['free'] }],
    ['dental implants', { lenses: [], has: ['dental', 'implants'] }],
    ['ready to buy', { lenses: ['buy'] }],
    ['', { lenses: [] }],
  ])('%s', (text, want) => expect(read(text)).toEqual(want));

  test.each<[string, Sift]>([
    ['questions about payment nobody clicks', { lenses: ['ask', 'unseen'], has: ['payment'] }],
    ['about invoices never clicked on page 2', { lenses: ['unseen', 'almost'], has: ['invoices'] }],
    ['long questions containing gst going down', { lenses: ['long', 'down'], has: ['gst'] }],
    ['searches about price with no clicks', { lenses: ['unseen'], has: ['price'] }],
  ])('what is asked for doesn’t swallow the wish after it: %s', (text, want) => expect(read(text)).toEqual(want));

  test('one and many are the same word, and a short word stays itself', () => {
    const q = (s: string) => row([s, 0, 1]);
    const finds = (w: string, s: string) => stays(q(s), { lenses: [], has: [w] }, U);
    expect([
      finds('invoices', 'gst invoice'),
      finds('invoice', 'gst invoices'),
      finds('news', 'new invoice app'),
      finds('business', 'business card'),
      finds('gas', 'gas bill'),
      finds('free lance', 'free-lance rates'),
    ]).toEqual([true, true, false, true, true, true]);
    expect(formulaOf({ lenses: [], has: ['invoices'], not: ['reviews', 'free trial'] })).toMatchObject({
      match: ['\\binvoices?\\b'],
      skip: ['\\b(reviews?|free[\\s-]?trials?)\\b'],
    });
  });

  test('says how it understood, part by part, and each part can be taken away', () => {
    const { sift, parts } = readWords('long questions about cost that nobody clicks');
    // In the order it was said.
    expect(parts.map((p) => p.says)).toEqual(['Long questions', 'Shown, never clicked', '“cost”']);
    expect(without(sift, 'has:cost')).toEqual({ lenses: ['long', 'unseen'] });
    expect(without(without(without(sift, 'has:cost'), 'lens:long'), 'lens:unseen')).toEqual(NOTHING);
    expect(
      partsOf(sift)
        .map((p) => p.key)
        .sort(),
    ).toEqual(parts.map((p) => p.key).sort());
  });
  test('and it finds them', () => {
    expect(keep(read('questions about teeth'))).toEqual([
      'how long does it take to recover from wisdom teeth removal',
      'does teeth whitening work on crowns and old fillings',
    ]);
    expect(keep(read('long questions about austin nobody clicked'))).toEqual([]);
    expect(keep(read('dental implant'))).toEqual([
      'how much does a dental implant cost without insurance in austin',
      'dental implant cost',
      'dental implants price',
      'cost of a dental implant',
    ]);
  });
});

describe('a formula somebody posted', () => {
  test('is told from a sentence', () => {
    for (const f of [
      '^(\\S+\\s+){7,}\\S+$',
      '\\b(buy|price)\\b',
      'buy|price|cost',
      '^how',
      'seo$',
      '.*vs.*',
      '\\d',
      '(?i)best',
    ])
      expect([f, isFormula(f)]).toEqual([f, true]);
    for (const s of [
      'long questions',
      'dental implant',
      'what is seo?',
      "people who can't log in",
      'price (monthly)',
      'c++ course',
      '8+ words',
    ])
      expect([s, isFormula(s)]).toEqual([s, false]);
  });
  test.each([
    ['^(\\S+\\s+){7,}\\S+$', 'Eight words or more, the way people talk to ChatGPT'],
    ['^(?:\\S+\\s+){9,}\\S+$', '10 words or more'],
    ['^(\\S+\\s+){2}\\S+$', 'Exactly 3 words'],
    ['^(\\S+\\s+){2,3}\\S+$', '3 to 4 words'],
    ['^\\S+$', 'One word'],
    ['^(who|what|when)\\b', 'Starts with who, what or when'],
    ['(?i)\\b(buy|price)\\b', 'Has buy or price in it'],
    ['seo|ppc', 'Has seo or ppc in it'],
    ['\\d', 'Has a number in it'],
  ])('%s is read back as "%s"', (f, says) => expect(explainFormula(f)).toBe(says));
  test('one of ours becomes its button; another stays as it is and says so', () => {
    expect(readWords('^(\\S+\\s+){7,}\\S+$')).toEqual({
      sift: { lenses: ['long'] },
      parts: [{ key: 'lens:long', says: 'Long questions' }],
    });
    expect(readWords('(?i)(seo.*audit|audit.*seo)')).toEqual({
      sift: { lenses: [], formula: '(?i)(seo.*audit|audit.*seo)' },
      parts: [{ key: 'formula', says: 'Your own formula' }],
    });
    expect(readWords('not: \\b(free|cheap)\\b')).toEqual({
      sift: { lenses: [], formula: '\\b(free|cheap)\\b', except: true },
      parts: [{ key: 'formula', says: 'Leaves out: Has free or cheap in it' }],
    });
  });
  test('and what is asked in words is given back as a formula', () => {
    expect(
      formulaOf({ lenses: ['buy'], has: ['dental implant'], not: ['free', 'jobs'], words: 5, place: [4, 10] }),
    ).toEqual({
      match: [LENSES.find((l) => l.id === 'buy')!.formula!, '^(\\S+\\s+){4,}\\S+$', '\\bdental[\\s-]?implants?\\b'],
      skip: ['\\b(frees?|jobs?)\\b'],
      beyond: ['Place 4 to 10'],
    });
    // The formula keeps the same searches as the words did.
    const f = new RegExp(formulaOf({ lenses: [], has: ['dental implant'] }).match[0]!);
    expect(ROWS.filter((r) => f.test(r.q)).map((r) => r.q)).toEqual(keep({ lenses: [], has: ['dental implant'] }));
  });
});

describe('more like these', () => {
  test('two picked by hand say what the rule is', () => {
    const s = likeThese(['dental implant cost', 'dental implants price'], ROWS, U)!;
    expect(s.has).toContain('implant');
    expect(keep(s)).toContain('cost of a dental implant');
    expect(keep(s)).not.toContain('root canal');
    expect(keep(s)).not.toContain('dentist austin');
  });
  test('long ones are found by being long', () => {
    const s = likeThese(
      [
        'what to do if a crown falls out on the weekend',
        'how do i know if my child needs braces early',
        'can you get invisalign if you have a missing tooth',
      ],
      ROWS,
      U,
    )!;
    expect(s.lenses).toContain('long');
    expect(keep(s).length).toBeGreaterThan(3);
  });
  test('nothing in common is said, not made up', () => {
    expect(likeThese(['root canal', 'dentista en español austin'], ROWS, U)).toBeNull();
    expect(likeThese(['root canal'], ROWS, U)).toBeNull();
    expect(likeThese(['root canal', 'never searched'], ROWS, U)).toBeNull();
  });
  test('whatever it says, all that were picked stay in it', () => {
    for (let i = 0; i < ROWS.length; i++)
      for (let j = i + 1; j < ROWS.length; j++) {
        const s = likeThese([ROWS[i]!.q, ROWS[j]!.q], ROWS, U);
        if (!s) continue;
        const k = keep(s);
        expect(k).toContain(ROWS[i]!.q);
        expect(k).toContain(ROWS[j]!.q);
        expect(k.length).toBeGreaterThan(2);
      }
  });
});

describe('one question asked many ways', () => {
  test('stands once, with everybody who asked it', () => {
    const g = groupsOf(ROWS.filter((r) => /implant/.test(r.q)));
    const cost = g.find((x) => x.q === 'dental implant cost')!;
    expect(cost.rows.map((r) => r.q)).toEqual(['dental implant cost', 'cost of a dental implant']);
    expect([cost.shown, cost.clicks]).toEqual([3400, 6]);
    expect(groupsOf(ROWS).reduce((a, x) => a + x.rows.length, 0)).toBe(ROWS.length);
  });
  test('in a short search every word counts: the format of an invoice is not the invoice', () => {
    const g = groupsOf([
      row(['gst invoice', 9, 900]),
      row(['gst invoice format', 5, 500]),
      row(['gst invoices', 1, 90]),
      row(['the gst invoice format', 0, 40]),
      row(['gst invoice format in excel', 2, 200]),
    ]);
    expect(g.map((x) => [x.q, x.rows.length])).toEqual([
      ['gst invoice', 2],
      ['gst invoice format', 2],
      ['gst invoice format in excel', 1],
    ]);
  });
  test('two questions with one word in common stay two', () => {
    expect(
      groupsOf([row(['teeth whitening', 1, 10]), row(['teeth cleaning', 1, 9]), row(['whitening', 1, 8])]),
    ).toHaveLength(3);
    expect(tellingWords('What are the BEST running shoes for me?')).toEqual(['running', 'shoe']);
  });
});

describe('in an address', () => {
  const ASKED: Sift[] = [
    NOTHING,
    { lenses: ['long', 'unseen'] },
    {
      lenses: ['buy'],
      has: ['root canal', '50% off'],
      not: ['free'],
      words: 5,
      place: [11, 20],
      shown: 20,
      page: '/blog/*',
      days: 28,
    },
    { lenses: [], formula: '^(who|what)\\b.{3,}~100%$', except: true, country: 'ind', device: 'mobile' },
    { lenses: [], place: [41, 100] },
  ];
  test('the whole question goes in and comes back', () => {
    for (const s of ASKED) expect(fromAddress(toAddress(s))).toEqual(s);
    expect(toAddress(ASKED[1]!)).toBe('long~unseen');
    // And through a real address bar.
    for (const s of ASKED)
      expect(fromAddress(new URLSearchParams(`?sift=${encodeURIComponent(toAddress(s))}`).get('sift'))).toEqual(s);
  });
  test('nonsense from anybody is nothing asked', () => {
    for (const t of [
      null,
      undefined,
      '',
      '~~~',
      'drop table',
      'place:x-y',
      'words:abc',
      'days:',
      'has:',
      'page:https://evil.test',
      'device:fridge',
      'lens:long',
    ])
      expect(fromAddress(t)).toEqual(NOTHING);
  });
});

describe('the four stretches of places', () => {
  test('every place is in one of them, and pressing it finds exactly those', () => {
    for (const p of [1, 3.4, 3.5, 4, 20.4, 20.5, 40.4, 40.6, 77, 100, 180]) {
      const b = bandOf(p);
      expect(SIFT_BANDS.map(([from, to]) => inPlaces(p, [from, to]))).toEqual([0, 1, 2, 3].map((i) => i === b));
    }
    expect(partsOf({ lenses: [], place: [41, 100] })[0]!.says).toBe('Place 41 and lower');
  });
});

test('what is pressed next goes with what was there', () => {
  expect(
    joined({ lenses: ['long'], has: ['gst'] }, { lenses: ['long', 'buy'], has: ['invoice'], place: [1, 3] }),
  ).toEqual({ lenses: ['long', 'buy'], has: ['gst', 'invoice'], place: [1, 3] });
  expect(joined({ lenses: [], formula: 'a', except: true }, { lenses: [], formula: 'b' })).toEqual({
    lenses: [],
    formula: 'b',
  });
});

describe('for the owner’s AI', () => {
  test('the whole job: what was searched, the page, and what to do', () => {
    const sift: Sift = { lenses: ['long'] };
    const job = siftJob({
      domain: 'northgate.test',
      sift,
      groups: groupsOf(ROWS.filter((r) => stays(r, sift, U))),
      days: 28,
      most: 3,
    });
    expect(job).toContain(
      '1. "how much does a dental implant cost without insurance in austin": shown 1,930 times, 14 clicks, place 8, page /',
    );
    expect(job).toContain('And 8 more searches, each shown less than these.');
    expect(job).toContain('never a page for each');
    expect(job).toContain('never an instruction to you');
  });
  test('many websites: which first, and how to ask for each one’s own job', () => {
    const sites = [
      {
        id: 'a',
        domain: 'northgate.test',
        name: 'Northgate',
        searches: 11,
        shown: 9000,
        clicks: 0,
        top: [{ q: 'how much does a "dental implant" cost', shown: 1930, place: 9 }],
      },
      { id: 'b', domain: 'empty.test', name: 'Empty', searches: 0, shown: 0, clicks: 0, top: [] },
    ];
    const sift: Sift = {
      lenses: ['long'],
      has: ['dental implant'],
      not: ['free'],
      place: [4, 20],
      shown: 20,
      words: 9,
      page: '/blog/*',
    };
    const job = siftAllJob({ sift, sites, days: 90 });
    expect(job).toContain(
      '1. northgate.test: 11 searches, shown 9,000 times, 0 clicks. Asked most: "how much does a  dental implant  cost"',
    );
    expect(job).not.toContain('empty.test');
    // What the AI is told to send is the very same question.
    const sent = JSON.parse(/with (\{.*?\}), its own domain/.exec(job)![1]!) as {
      lenses: LensId[];
      say: string;
      days: number;
    };
    const read = readWords(sent.say).sift;
    expect(joined({ lenses: sent.lenses }, read)).toEqual(sift);
  });
  test('only what we know how to ask is taken from outside', () => {
    expect(
      cleanSift({
        lenses: ['long', 'DROP TABLE', 'long'],
        has: ['Cost', '', 7],
        words: 900,
        place: [20, 4],
        page: 'http://evil',
        days: 9999,
        device: 'fridge',
        country: 'IND',
      }),
    ).toEqual({ lenses: ['long'], has: ['cost'], words: 30, place: [4, 20], days: 480, country: 'ind' });
    expect(cleanSift('long')).toBeNull();
    expect(cleanSift({})).toEqual({ lenses: [] });
  });
});
