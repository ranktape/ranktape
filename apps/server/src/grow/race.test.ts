import { describe, expect, test } from 'bun:test';
import type { KeptSerp, SearchData } from '@ranktape/engine';
import { buildRace, type KeptTheirs, type RaceInput } from './race';
import type { TheirSearch } from '../suppliers/labs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-24T00:00:00Z');
const seen = (q: string, place: number, more: Partial<TheirSearch> = {}): TheirSearch => ({
  q,
  place,
  move: 'same',
  url: `https://contoso.example/${q.replace(/ /g, '-')}`,
  title: '',
  seen: NOW - 5 * DAY,
  volume: 100,
  cpc: null,
  competition: null,
  difficulty: 20,
  wants: null,
  months: [],
  month: null,
  ...more,
});
const kept = (rows: TheirSearch[]): KeptTheirs => ({ at: NOW, source: 'test', total: rows.length, rows });
const google = (rows: Array<[string, number, number?]>): SearchData => ({
  source: 'Search Console',
  at: NOW,
  days: [],
  now: null,
  before: null,
  queries: rows.map(([query, position, impressions = 100]) => ({
    query,
    page: `https://acme.example/${query.replace(/ /g, '-')}`,
    clicks: 1,
    impressions,
    position,
  })),
});
const looked = (query: string, hosts: string[], at = NOW): KeptSerp => ({
  query,
  engine: 'Google',
  at,
  results: hosts.map((h) => ({ url: `https://${h}/page`, title: '' })),
});
const race = (x: Partial<RaceInput>) =>
  buildRace({
    domain: 'acme.example',
    name: 'Acme',
    rivals: [
      { name: 'Contoso', host: 'contoso.example' },
      { name: 'Northwind', host: 'northwind.example' },
    ],
    search: null,
    serps: [],
    theirs: {},
    metrics: new Map(),
    pages: [],
    ...x,
  });
const of = (r: ReturnType<typeof race>, q: string) => r.rows.find((x) => x.q === q);

describe('who stands where', () => {
  test('a search only they are found for, one they lead, and one you lead', () => {
    const r = race({
      theirs: {
        'contoso.example': kept([seen('gst invoice app', 4), seen('invoice maker', 3), seen('invoice template', 9)]),
      },
      search: google([
        ['invoice maker', 8.2],
        ['invoice template', 2.1],
      ]),
    });
    expect(r.sides).toEqual({ theirs: 1, behind: 1, ahead: 1 });
    expect(of(r, 'gst invoice app')).toMatchObject({ side: 'theirs', you: null });
    expect(of(r, 'invoice maker')).toMatchObject({ side: 'behind', you: { place: 8.2, from: 'google' } });
    expect(of(r, 'invoice template')?.side).toBe('ahead');
  });

  test('a rival deeper than page two is not "found" for it', () => {
    expect(race({ theirs: { 'contoso.example': kept([seen('late payment letter', 24)]) } }).rows).toHaveLength(0);
  });

  test('your own place is Google’s, even when a look came later; a look beats an older sighting of a rival', () => {
    const r = race({
      theirs: { 'contoso.example': kept([seen('invoice maker', 9)]) },
      search: google([['invoice maker', 6.4]]),
      serps: [looked('Invoice  Maker', ['northwind.example', 'www.contoso.example', 'acme.example'])],
    });
    expect(of(r, 'invoice maker')).toMatchObject({ you: { place: 6.4, from: 'google' } });
    expect(of(r, 'invoice maker')!.rivals.map((x) => [x.host, x.place, x.from])).toEqual([
      ['northwind.example', 1, 'looked'],
      ['contoso.example', 2, 'looked'],
    ]);
  });

  test('looked for today and not there: last month’s place is not shown as if it still stood', () => {
    const r = race({
      theirs: { 'contoso.example': kept([seen('invoice maker', 5)]) },
      search: google([['invoice maker', 6]]),
      serps: [looked('invoice maker', ['acme.example', 'other.example'])],
    });
    expect(of(r, 'invoice maker')).toMatchObject({ side: 'ahead', rivals: [] });
    const two = race({
      theirs: { 'contoso.example': kept([seen('invoice maker', 14)]) },
      search: google([['invoice maker', 6]]),
      serps: [looked('invoice maker', ['acme.example'])],
    });
    expect(of(two, 'invoice maker')!.rivals).toHaveLength(1);
  });

  test('the first of your pages in the results is your place', () => {
    expect(
      of(race({ serps: [looked('billing app', ['x.example', 'acme.example', 'acme.example'])] }), 'billing app')!.you,
    ).toMatchObject({ place: 2, from: 'looked' });
  });

  test('a stranger’s site is never put on the table', () => {
    const r = race({
      serps: [looked('billing app', ['stranger.example', 'contoso.example'])],
      theirs: { 'stranger.example': kept([seen('billing app', 1)]) },
    });
    expect(of(r, 'billing app')!.rivals.map((x) => x.host)).toEqual(['contoso.example']);
  });
});

describe('somebody smaller is already there', () => {
  const serps = [
    looked('invoice maker', [
      'big.example',
      'unknown.example',
      'small.example',
      'contoso.example',
      'tiny.example',
      'acme.example',
    ]),
  ];
  const strength = new Map<string, number | null>([
    ['acme.example', 20],
    ['big.example', 80],
    ['unknown.example', null],
    ['small.example', 11],
    ['tiny.example', 3],
    ['contoso.example', 44],
  ]);

  test('the first one on page one with weaker links than yours, and never one nobody has weighed', () => {
    expect(of(race({ serps, strength }), 'invoice maker')!.smaller).toEqual({
      host: 'small.example',
      place: 3,
      page: 'https://small.example/page',
      strength: 11,
      yours: 20,
    });
  });

  test('nobody smaller, or your own strength isn’t known: nothing is said', () => {
    expect(
      of(race({ serps, strength: new Map([...strength, ['acme.example', 2]]) }), 'invoice maker')!.smaller,
    ).toBeNull();
    expect(
      of(race({ serps, strength: new Map([...strength, ['acme.example', null]]) }), 'invoice maker')!.smaller,
    ).toBeNull();
    expect(of(race({ serps }), 'invoice maker')!.smaller).toBeNull();
  });

  test('it is proof, so the search comes before one that only looks as good', () => {
    const theirs = {
      'contoso.example': kept([
        seen('invoice maker', 2, { volume: 100, difficulty: 50 }),
        seen('billing app', 2, { volume: 200, difficulty: 50 }),
      ]),
    };
    const two = [looked('invoice maker', ['contoso.example', 'small.example'])];
    expect(race({ theirs, serps: two }).rows[0]!.q).toBe('billing app');
    expect(race({ theirs, serps: two, strength }).rows[0]!.q).toBe('invoice maker');
  });
});

describe('only what fits the product', () => {
  const product = {
    areas: [{ name: 'invoice app', searches: ['invoice maker', 'gst invoice'] }],
    shown: [],
    names: ['Acme', 'Contoso', 'Northwind'],
  };
  const theirs = {
    'contoso.example': kept([
      seen('movie database', 1, { volume: 90_000, difficulty: 1 }),
      seen('invoice maker', 3, { volume: 50 }),
      seen('late fee letter', 4, { volume: 80, title: 'Free invoice letters' }),
      seen('watch on 123movies', 2, { volume: 5000 }),
    ]),
    'northwind.example': kept([seen('movie database', 30)]),
  };

  test('the others stand last, in no count, and are never the one to start with', () => {
    const r = race({ theirs, product });
    expect(r.rows.map((x) => [x.q, x.fits])).toEqual([
      ['invoice maker', true],
      ['movie database', false],
      ['late fee letter', false],
    ]);
    expect([r.sides.theirs, r.unsure, r.start]).toEqual([1, 2, 'invoice maker']);
    // Who gets found: of the searches that count, not of films.
    expect(r.racers.find((x) => x.host === 'contoso.example')).toMatchObject({ pageOne: 1, people: 50 });
    // Before: the film search led the list, with the most people.
    expect(race({ theirs }).start).toBe('movie database');
  });

  test('films without paying are on no list, unless Google already shows you for it', () => {
    expect(of(race({ theirs, product }), 'watch on 123movies')).toBeUndefined();
    expect(
      of(race({ theirs, product, search: google([['watch on 123movies', 9]]) }), 'watch on 123movies'),
    ).toMatchObject({ fits: true, why: { kind: 'yours' } });
  });

  test('a product nobody wrote down yet: nothing is folded away', () => {
    const r = race({ theirs, product: { ...product, areas: [] } });
    expect([r.unsure, r.rows.length, r.rows.every((x) => x.fits && x.why === null)]).toEqual([0, 4, true]);
  });

  test('a rival called "Paste" owns "paste", not every search with that word', () => {
    const r = race({
      rivals: [{ name: 'Paste', host: 'pasteapp.example' }],
      theirs: { 'pasteapp.example': kept([seen('paste', 1), seen('paste app', 1), seen('copy paste app', 2)]) },
    });
    expect([r.rows.map((x) => x.q), r.names]).toEqual([['copy paste app'], 2]);
  });
});

describe('what to work on', () => {
  const mine: Array<[string, number]> = [
    ['a one', 3],
    ['b two', 5],
    ['c three', 9],
  ];
  const metrics = new Map(mine.map(([q], i) => [q, { keyword: q, volume: 50, difficulty: 30 + i * 5 }]));
  test('in reach only when you already hold page one for three searches as hard', () => {
    const theirs = {
      'contoso.example': kept([
        seen('easy one', 4, { difficulty: 28 }),
        seen('hard one', 2, { difficulty: 62, volume: 9000 }),
        seen('unknown one', 2, { difficulty: null }),
      ]),
    };
    const r = race({ theirs, metrics, search: google(mine) });
    expect(of(r, 'easy one')).toMatchObject({ held: 3, reach: true });
    expect(of(r, 'hard one')).toMatchObject({ held: 0, reach: false });
    expect(of(r, 'unknown one')).toMatchObject({ held: null, reach: false });
    // The one in reach comes first, not the biggest number.
    expect(r.start).toBe('easy one');
  });

  test('nobody wins a search for someone’s own name; "contoso alternative" is fair game', () => {
    const r = race({
      theirs: {
        'contoso.example': kept([seen('contoso login', 1), seen('contoso alternative', 6), seen('acme app', 9)]),
      },
    });
    expect(r.rows.map((x) => x.q)).toEqual(['contoso alternative']);
    expect(r.names).toBe(2);
  });

  test('a page you already have is named, so it is made better instead of written twice', () => {
    const r = race({
      theirs: { 'contoso.example': kept([seen('free invoice templates', 3), seen('quote generator', 3)]) },
      pages: [{ page: '/templates/invoice', title: 'Invoice template' }],
    });
    expect(of(r, 'free invoice templates')!.page).toBe('/templates/invoice');
    expect(of(r, 'quote generator')!.page).toBeNull();
  });
});

describe('page one, side by side', () => {
  test('people a month who meet each site on page one, only where the number is known', () => {
    const r = race({
      theirs: {
        'contoso.example': kept([
          seen('one thing', 1, { volume: 400 }),
          seen('two thing', 12, { volume: 900 }),
          seen('no number', 2, { volume: null }),
        ]),
      },
      search: google([
        ['one thing', 4],
        ['two thing', 8],
      ]),
    });
    expect(r.racers.map((x) => [x.host, x.pageOne, x.people])).toEqual([
      ['acme.example', 2, 1300],
      ['contoso.example', 1, 400],
      ['northwind.example', 0, 0],
    ]);
    expect(r.racers[2]!.at).toBeNull();
  });
});
