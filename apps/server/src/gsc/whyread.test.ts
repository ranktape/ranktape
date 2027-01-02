import { describe, expect, test } from 'bun:test';
import type { Receipt, WhyLine } from './why';
import { notesFor, promptFor, thenOf, titleOf, type Around, type WhyLineSaid } from './whyread';

const line = (id: WhyLine['id'], clicks: number, o: Partial<WhyLineSaid> = {}): WhyLineSaid => ({
  id,
  clicks,
  searches: [],
  pages: [],
  says: id,
  notes: [],
  ...o,
});
const r = (
  before: number,
  now: number,
  top: Receipt['top'],
  lines: WhyLineSaid[] = [],
  o: Partial<Receipt> = {},
): Receipt => ({ before, now, change: now - before, real: true, usual: 20, calendar: 0, lines, top, ...o });
const quiet: Around = { calendar: 0, updates: [], releases: [], ai: null, lastYear: null };

describe('the words on the receipt', () => {
  test('the heading says how many and, when one thing did at least half, what', () => {
    expect(titleOf(r(1540, 1098, 'demand'))).toBe('442 fewer clicks, mostly because fewer people searched');
    expect(titleOf(r(620, 911, 'place'))).toBe('291 more clicks, mostly because you climbed');
    expect(titleOf(r(1540, 1098, null))).toBe('442 fewer clicks, for more than one reason');
    expect(titleOf(r(212, 198, null, [], { real: false }))).toBe('Your usual ups and downs');
    expect(titleOf(r(212, 212, null, [], { real: false }))).toBe('As many clicks as before');
  });

  test('"nothing is broken" is said only when the places held', () => {
    expect(thenOf(r(1000, 700, 'demand', [line('demand', -290), line('place', -10)]))).toBe(
      'You kept your places. Nothing is broken.',
    );
    expect(thenOf(r(1000, 700, 'demand', [line('demand', -200), line('place', -100)]))).toBe(
      'Win back the places below.',
    );
    expect(thenOf(r(1000, 990, null, [], { real: false, usual: 41 }))).toBe(
      'Two such periods often differ by up to 41 clicks here. Nothing to fix.',
    );
  });

  test('beside a slip: the release that touched its page and the Google update of those days, not other releases', () => {
    const slip = line('place', -50, {
      searches: [
        {
          query: 'q',
          page: 'a.example/pricing',
          did: -50,
          expected: null,
          clicks: [80, 30],
          position: [2, 4],
          shown: [900, 900],
        },
      ],
    });
    const around: Around = {
      ...quiet,
      updates: [{ name: 'December 2026 core update', start: '2026-12-02', end: null, url: '' }],
      releases: [
        { says: 'Footer', day: '2026-12-10', pages: ['/about'] },
        { says: 'New title', day: '2026-12-03', pages: ['/', '/pricing'] },
      ],
    };
    expect(notesFor(slip, around)).toEqual([
      'You changed /pricing on 3 Dec: “New title”.',
      "Google's December 2026 core update ran from 2 Dec, and still is.",
    ]);
    expect(notesFor(slip, { ...quiet, releases: [{ says: 'Footer', day: '2026-12-10', pages: ['/about'] }] })).toEqual(
      [],
    );
    // A domain alone is its home page.
    expect(notesFor(line('place', -5, { searches: [{ ...slip.searches[0]!, page: 'a.example' }] }), around)[0]).toBe(
      'You changed / on 3 Dec: “New title”.',
    );
  });

  test("last year is told only when it moved the same way, and Google's answer only when it showed clearly more", () => {
    const year = (before: number, now: number, clicks = -80) =>
      notesFor(line('demand', clicks), { ...quiet, lastYear: { before, now } });
    expect(year(1000, 790)).toEqual(['The same weeks last year: −21%.']);
    expect(year(1000, 1300)).toEqual([]);
    expect(year(1000, 970)).toEqual([]);
    expect(year(30, 10)).toEqual([]);
    // The calendar, when it is a real part of it and pulls the same way.
    const cal = (calendar: number, clicks = -80) => notesFor(line('demand', clicks), { ...quiet, calendar });
    expect(cal(-40)).toEqual(['About 40 of it is the calendar: other weekdays than before.']);
    expect([cal(-6), cal(40), cal(-40, 80)]).toEqual([[], [], []]);
    const ai = (was: number, now: number, clicks = -80) =>
      notesFor(line('press', clicks), { ...quiet, ai: { was, now } });
    expect(ai(4100, 9840)).toEqual(["Google's own answer showed these pages 9,840 times, up from 4,100."]);
    expect(ai(4100, 4500)).toEqual([]);
    expect(ai(2, 30)).toEqual([]);
    expect(ai(4100, 9840, 80)).toEqual([]);
  });

  test("the AI's job has the losses it can win back, never the ones it can't, and none when nothing is lost", () => {
    const slip = line('place', -92, {
      says: 'You slipped down',
      searches: [
        {
          query: 'invoice app',
          page: 'a.example/pricing',
          did: -61,
          expected: null,
          clicks: [140, 71],
          position: [2.1, 3.8],
          shown: [1800, 1750],
        },
      ],
    });
    const lines = [line('demand', -284, { says: 'Fewer people searched' }), slip];
    const p = promptFor('a.example', r(1540, 1164, 'demand', lines), lines)!;
    expect(p).toContain('a.example gets 376 clicks fewer from Google (1,540 before, 1,164 now)');
    expect(p).toContain('- “invoice app” → /pricing: 140 → 71 clicks, place 2.1 → 3.8');
    expect(p).toContain('Fewer people searching is not something to fix.');
    const only = [line('demand', -370), line('place', -6)];
    expect(promptFor('a.example', r(1540, 1164, 'demand', only), only)).toBeNull();
    expect(promptFor('a.example', r(620, 911, 'place', [line('place', 291)]), [line('place', 291)])).toBeNull();
    expect(promptFor('a.example', r(212, 198, null, lines, { real: false }), lines)).toBeNull();
  });
});
