import { describe, expect, test } from 'bun:test';
import type { Site } from '../db/app';
import type { Period } from '../api/period';
import { receipt, type WhyIn } from '../gsc/why';
import { titleOf, thenOf, type Why } from '../gsc/whyread';
import { addDays } from './data';
import { fourWeeks, weeksInsight } from './weeks';

/** The slow change: two clicks a day less, week after week, is told once a week with where it went. */

const SUNDAY = '2026-12-20';
const site = { id: 's1', domain: 'a.example', timezone: 'Asia/Kolkata' } as Site;
const SAYS = {
  demand: 'Fewer people searched',
  place: 'You slipped down',
  press: 'Same place, fewer clicks',
  left: 'Pages left Google',
  joined: 'New pages in Google',
  small: 'Small searches that come and go',
};

/** 56 days ending on `to`; one search, seen `i` times a day at place `p`, pressed `c` times. */
function why(before: { c: number; i: number; p: number }, now: { c: number; i: number; p: number }, to = SUNDAY): Why {
  const from = addDays(to, -27);
  const days = Array.from({ length: 56 }, (_, n) => ({ date: addDays(to, n - 55), clicks: n < 28 ? before.c : now.c }));
  const w: WhyIn = {
    days,
    from,
    searches: [
      {
        query: 'q',
        page: 'a.example/q',
        c0: before.c * 28,
        c1: now.c * 28,
        i0: before.i * 28,
        i1: now.i * 28,
        p0: before.p,
        p1: now.p,
      },
    ],
    moved: [],
    places: [],
  };
  const r = receipt(w);
  return {
    ...r,
    available: true,
    from,
    to,
    prevFrom: addDays(from, -28),
    prevTo: addDays(from, -1),
    title: titleOf(r),
    then: thenOf(r),
    lines: r.lines.map((l) => ({ ...l, says: SAYS[l.id], notes: [] })),
    prompt: null,
  };
}

describe('the slow change', () => {
  test('told with its size and its reason; when the places held, there is nothing to fix and none is offered', () => {
    const s = weeksInsight(why({ c: 40, i: 400, p: 2 }, { c: 30, i: 300, p: 2 }), SUNDAY)!;
    expect(s.insight.title).toBe('280 fewer clicks from Google in 4 weeks, mostly because fewer people searched');
    expect(s.insight.detail).toBe('Fewer people searched: −280. You kept your places. Nothing is broken.');
    expect([s.insight.kind, s.insight.fix, s.insight.stat?.value]).toEqual(['warning', undefined, '−280']);
    expect(s.facts.lines.reduce((a, l) => a + l.clicks, 0)).toBe(s.facts.now - s.facts.before);
  });

  test('a slip is told with what to do, and points at the four weeks it is about', () => {
    const s = weeksInsight(why({ c: 40, i: 400, p: 2 }, { c: 15, i: 400, p: 6 }), SUNDAY)!;
    expect(s.insight.title).toStartWith('700 fewer clicks from Google in 4 weeks, mostly because you slipped down');
    expect(s.insight.fix).toBe('Start with the biggest loss on the receipt.');
    expect(s.insight.action).toEqual({
      label: 'Where the clicks went',
      view: 'seo',
      dates: { from: '2026-11-23', to: SUNDAY },
    });
  });

  test('a rise is a win, with nothing to fix', () => {
    const s = weeksInsight(why({ c: 20, i: 300, p: 5 }, { c: 40, i: 300, p: 2 }), SUNDAY)!;
    expect([s.insight.kind, s.insight.fix, s.insight.stat?.value]).toEqual(['win', undefined, '+560']);
  });

  test('quiet when it is the usual ups and downs, when it is real but small, and when Google has too little', () => {
    expect(weeksInsight(why({ c: 3, i: 40, p: 4 }, { c: 3, i: 38, p: 4 }), SUNDAY)).toBeNull();
    const small = why({ c: 1000, i: 9000, p: 2 }, { c: 950, i: 8550, p: 2 });
    expect(small.available && small.real).toBe(true);
    expect(weeksInsight(small, SUNDAY)).toBeNull();
    expect(weeksInsight({ available: false, why: 'few' }, SUNDAY)).toBeNull();
  });

  test('once a week: only the night after a Sunday reads anything, and it asks for 28 whole days of the site’s own time zone', async () => {
    const asked: Period[] = [];
    const read = async (_: Site, p: Period) => (asked.push(p), why({ c: 40, i: 400, p: 2 }, { c: 30, i: 300, p: 2 }));
    for (let n = 1; n <= 6; n++) expect(await fourWeeks(site, addDays(SUNDAY, n), read)).toBeNull();
    expect(asked.length).toBe(0);
    const f = await fourWeeks(site, SUNDAY, read);
    expect([f?.id, f?.day, f?.metric]).toEqual([`google-weeks-${SUNDAY}`, SUNDAY, 'google']);
    expect([asked[0]!.from.toISOString(), asked[0]!.to.toISOString()]).toEqual([
      '2026-11-22T18:30:00.000Z',
      '2026-12-20T18:30:00.000Z',
    ]);
  });
});
