import { describe, expect, test } from 'bun:test';
import type { RaceRow } from '@ranktape/shared/src/race';
import { cameOf, citedFor, takeOn, threeMoves, words, type TakenDoc } from './moves';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 1, 20);
const row = (q: string, over: Partial<RaceRow> = {}): RaceRow => ({
  q,
  side: 'theirs',
  you: null,
  rivals: [],
  volume: 100,
  difficulty: 30,
  cpc: null,
  wants: null,
  months: [],
  month: null,
  held: null,
  reach: false,
  page: null,
  why: null,
  smaller: null,
  worth: null,
  ai: null,
  fits: true,
  ...over,
});
const at = (host: string, page: string, place = 2) => ({ host, page, place, from: 'seen' as const, at: NOW });

describe('the three moves', () => {
  test('the one to start with, then what can be won, then the rest in their order', () => {
    const rows = [
      row('invoice maker'),
      row('late fee rules'),
      row('receipt scanner', { reach: true }),
      row('tax dates'),
    ];
    expect(threeMoves(rows, 'invoice maker')).toEqual(['invoice maker', 'receipt scanner', 'late fee rules']);
  });

  test('two searches one page would answer are one move', () => {
    expect(
      threeMoves(
        [row('invoice maker'), row('best free invoice makers'), row('invoice maker online'), row('tax dates')],
        'invoice maker',
      ),
    ).toEqual(['invoice maker', 'tax dates']);
    expect(
      threeMoves(
        [
          row('bill layout', { page: '/bills' }),
          row('invoice maker', { page: '/bills' }),
          row('tax dates', { page: '/tax' }),
        ],
        'bill layout',
      ),
    ).toEqual(['bill layout', 'tax dates']);
    const same = at('rival.example', 'https://rival.example/fees');
    expect(
      threeMoves(
        [row('late fee rules', { rivals: [same] }), row('penalty interest', { rivals: [same] }), row('tax dates')],
        'late fee rules',
      ),
    ).toEqual(['late fee rules', 'tax dates']);
  });

  test('never one you lead, never one that is not about the product, and none is fine', () => {
    expect(threeMoves([row('a b c', { side: 'ahead' }), row('free films', { fits: false })], null)).toEqual([]);
    expect(threeMoves([], null)).toEqual([]);
  });
});

describe('the page AI reads for the same question', () => {
  const reads = [
    {
      question: 'What is the best invoice maker for freelancers?',
      sources: [
        'https://www.lists.example/best',
        'https://rival.example/',
        'https://mine.example/x',
        'https://once.example/',
      ],
    },
    {
      question: 'What is the best invoice maker for freelancers?',
      sources: ['https://www.lists.example/best', 'https://docs.rival.example/a'],
    },
    { question: 'What is the best invoice maker for freelancers?', sources: ['https://rival.example/'] },
    { question: 'How do I file taxes?', sources: ['https://tax.example/', 'https://tax.example/'] },
  ];
  test('the one opened most, by somebody who is neither you nor a rival', () => {
    expect(citedFor('invoice makers', reads, 'mine.example', ['rival.example'])).toEqual({
      host: 'lists.example',
      page: 'https://www.lists.example/best',
      times: 2,
      of: 3,
      question: reads[0]!.question,
    });
  });
  test('opened once is chance, another question is another question, and small words say nothing', () => {
    expect(citedFor('file taxes', reads, 'mine.example', [])).toBeNull();
    expect(citedFor('invoice scanner', reads, 'mine.example', [])).toBeNull();
    expect(citedFor('what is the best', reads, 'mine.example', [])).toBeNull();
    expect(citedFor('invoice', [], 'mine.example', [])).toBeNull();
  });
  test('a word and its plural are one word, in any script', () => {
    expect(words('Best Companies, buses & glass')).toEqual(['company', 'buse', 'glass']);
    expect(words('चालान बनाने')).not.toEqual([]);
  });
});

describe('what came of it', () => {
  const you = (place: number, from: 'google' | 'looked' = 'google') => ({ place, page: '/', from, at: NOW });
  const old: TakenDoc = Object.fromEntries(
    Object.entries({ up: 12, down: 5, still: 8, never: null, in: null, out: 9, dark: 7 }).map(([q, place]) => [
      q,
      { at: NOW - 30 * DAY, place, from: place === null ? null : ('google' as const) },
    ]),
  );
  const today: Record<string, number | null> = { up: 6, down: 9, still: 8.4, never: null, in: 14, out: null };
  const stand = (q: string) =>
    q in today ? { place: today[q]!, from: today[q] === null ? null : ('google' as const) } : undefined;

  test('misses are shown like hits, and what nobody looked at is not called a fall', () => {
    expect(Object.fromEntries(cameOf(old, stand, NOW).map((t) => [t.q, t.came]))).toEqual({
      up: 'up',
      down: 'down',
      still: 'same',
      never: 'same',
      in: 'up',
      out: 'down',
      dark: 'unknown',
    });
  });

  test('nothing is judged in the first four weeks', () => {
    const doc: TakenDoc = { up: { at: NOW - 27 * DAY, place: 12, from: 'google' } };
    expect(cameOf(doc, stand, NOW)).toEqual([{ q: 'up', at: NOW - 27 * DAY, was: 12, now: 6, came: 'early' }]);
  });

  test('an average and one look are not the same ruler: a step or two between them is no climb', () => {
    const doc: TakenDoc = { q: { at: 0, place: 8, from: 'looked' } };
    const came = (place: number) => cameOf(doc, () => ({ place, from: 'google' }), NOW)[0]!.came;
    expect([came(6), came(5), came(10), came(11)]).toEqual(['same', 'up', 'same', 'down']);
  });

  test('taken on twice, the first day stays; only the newest fifty are kept', () => {
    const once = takeOn({}, { q: 'a', you: you(20) }, 1);
    expect(takeOn(once, { q: 'a', you: you(10) }, 2)).toBe(once);
    expect(takeOn({}, { q: 'b', you: null }, 1)).toEqual({ b: { at: 1, place: null, from: null } });
    let many: TakenDoc = {};
    for (let i = 0; i < 60; i++) many = takeOn(many, { q: `q${i}`, you: null }, i);
    expect(Object.keys(many)).toHaveLength(50);
    expect('q59' in many && !('q9' in many)).toBe(true);
  });
});
