import { describe, expect, test } from 'bun:test';
import { contributions } from './diagnose';
import {
  changedPages,
  checkBots,
  checkCalendar,
  checkComplete,
  checkGoogle,
  checkOnePage,
  checkRelease,
  checkTracking,
  googleRelevant,
  levelOf,
  silentHours,
  type Check,
  type GuardFacts,
} from './doubt';

/** The seven doubts, each made to say yes, no, and (where it can't run) "couldn't check". */

const H = 3_600_000;
const flat = (n: number) => new Array<number>(24).fill(n);
const guard = (over: Partial<GuardFacts> = {}): GuardFacts => ({
  dayOver: true,
  savesStuckMs: 0,
  lostRows: 0,
  googleIn: null,
  hours: { now: flat(8), usual: flat(8) },
  bots: { now: 10, visits: 200, usualShare: 0.05 },
  ...over,
});
// A drop of 60 visits on a 200 day: 50 of them from Google, 10 from the rest; /pricing carries 54 of them.
const DIAG = contributions(
  [
    { dim: 'all', value: '', now: 140, base: 5600 },
    { dim: 'source', value: 'Google', now: 50, base: 2800 },
    { dim: 'source', value: 'Direct', now: 90, base: 2800 },
    { dim: 'page', value: '/pricing', now: 6, base: 1680 },
    { dim: 'page', value: '/', now: 134, base: 3920 },
    { dim: 'release', value: 'changed', now: 6, base: 1680 },
    { dim: 'release', value: 'other', now: 134, base: 3920 },
  ],
  { now: 140, expected: 200 },
);

describe('1. the data is incomplete', () => {
  test('the day not over, saves stuck, or Google not in: doubt; all in: ok', () => {
    expect(checkComplete(guard({ dayOver: false }), 'down').state).toBe('doubt');
    expect(checkComplete(guard({ savesStuckMs: 5 * 60_000 }), 'down')).toMatchObject({ state: 'doubt', number: 5 });
    expect(checkComplete(guard({ googleIn: false }), 'up').state).toBe('doubt');
    expect(checkComplete(guard(), 'down')).toMatchObject({ state: 'ok', label: 'Data complete' });
  });
  test('visits lost on our side: a drop can’t be trusted, a rise still can', () => {
    expect(checkComplete(guard({ lostRows: 12 }), 'down')).toMatchObject({ state: 'doubt', number: 12 });
    expect(checkComplete(guard({ lostRows: 12 }), 'up').state).toBe('ok');
  });
});

describe('2. tracking broke', () => {
  test('seven silent hours when about 8 an hour usually come: doubt, and says how long', () => {
    const now = flat(8);
    for (let h = 2; h < 9; h++) now[h] = 0;
    expect(silentHours({ now, usual: flat(8) })).toEqual({ from: 2, hours: 7, usual: 56 });
    expect(checkTracking(guard({ hours: { now, usual: flat(8) } }))).toMatchObject({
      state: 'doubt',
      number: 7,
      label: 'No visits for 7 hours',
    });
  });
  test('quiet night hours on a small site are normal, not a break', () => {
    const usual = flat(3).map((x, h) => (h < 6 ? 0.3 : x));
    const now = usual.map((x, h) => (h < 6 ? 0 : 3));
    expect(checkTracking(guard({ hours: { now, usual } })).state).toBe('ok');
  });
  test('without the hours, it says it couldn’t check', () => {
    expect(checkTracking(guard({ hours: null }))).toMatchObject({ state: 'unknown', label: 'Couldn’t check tracking' });
  });
});

describe('3. a bot surge', () => {
  test('bot-like visits carry most of a rise: doubt', () => {
    // 400 visits against 200 normally; 190 opened one page and stayed no time, against 5% (10) usually.
    expect(
      checkBots(guard({ bots: { now: 190, visits: 400, usualShare: 0.05 } }), 'visits', { now: 400, expected: 200 }),
    ).toMatchObject({ state: 'doubt', number: 190 });
  });
  test('the same rise with normal bot-like visits: ok', () => {
    expect(
      checkBots(guard({ bots: { now: 20, visits: 400, usualShare: 0.05 } }), 'visits', { now: 400, expected: 200 })
        .state,
    ).toBe('ok');
  });
  test('Google’s clicks and sales are not tested for bots; without the numbers it can’t tell', () => {
    expect(checkBots(guard({ bots: null }), 'google', { now: 1, expected: 2 }).state).toBe('ok');
    expect(checkBots(guard({ bots: null }), 'visits', { now: 1, expected: 2 }).state).toBe('unknown');
  });
});

describe('4. a Google update rolling out', () => {
  const update = {
    name: 'December 2026 core update',
    start: '2026-12-15',
    end: null,
    url: 'https://status.search.google.com/',
  };
  test('an empty list is "couldn’t check", never a pass', () => {
    expect(checkGoogle([], '2026-12-22', true)).toMatchObject({
      state: 'unknown',
      label: 'Couldn’t check Google updates',
    });
    expect(checkGoogle(null, '2026-12-22', true).state).toBe('unknown');
  });
  test('an update that started a week before and hasn’t ended: doubt, and names it', () => {
    const c = checkGoogle([update], '2026-12-22', true);
    expect(c.state).toBe('doubt');
    expect(c.update?.name).toBe('December 2026 core update');
  });
  test('an update that ended before the day, or started after it: ok', () => {
    expect(checkGoogle([{ ...update, end: '2026-12-20' }], '2026-12-22', true).state).toBe('ok');
    expect(checkGoogle([{ ...update, start: '2026-12-23' }], '2026-12-22', true).state).toBe('ok');
  });
  test('a change that didn’t come from Google search isn’t tested against Google', () => {
    expect(checkGoogle([], '2026-12-22', false)).toMatchObject({ state: 'ok', label: 'Not from Google search' });
    expect(googleRelevant('visits', DIAG)).toBe(false);
    expect(googleRelevant('google', null)).toBe(true);
  });
  test('a drop whose top part is the organic search channel is tested against Google (the channel’s real name)', () => {
    const search = contributions(
      [
        { dim: 'all', value: '', now: 140, base: 5600 },
        { dim: 'channel', value: 'organic_search', now: 30, base: 3200 },
        { dim: 'channel', value: 'direct', now: 110, base: 2400 },
      ],
      { now: 140, expected: 200 },
    );
    expect(search.top?.value).toBe('organic_search');
    expect(googleRelevant('visits', search)).toBe(true);
  });
});

describe('5. a release nearby', () => {
  const day = Date.UTC(2026, 11, 22);
  const w = { dayStart: day, dayEnd: day + 24 * H };
  test('none in the three days before: ok', () => {
    expect(checkRelease([{ at: day - 5 * 24 * H, sha: 'a', message: '', page: '/pricing' }], w, DIAG).state).toBe('ok');
  });
  test('the evening before, and the change sits on its pages: a suspect that has earned "because"', () => {
    const c = checkRelease([{ at: day - 4 * H, sha: 'abc1234', message: 'new pricing', page: '/pricing' }], w, DIAG);
    expect(c).toMatchObject({ state: 'doubt', earned: true, number: 90 });
  });
  test('the change is elsewhere, or the release came late in the day: still a doubt, never "because"', () => {
    const elsewhere = contributions(
      [
        { dim: 'all', value: '', now: 140, base: 5600 },
        { dim: 'release', value: 'changed', now: 60, base: 1680 },
        { dim: 'release', value: 'other', now: 80, base: 3920 },
      ],
      { now: 140, expected: 200 },
    );
    expect(checkRelease([{ at: day - 4 * H, sha: 'a', message: '', page: '/pricing' }], w, elsewhere)).toMatchObject({
      state: 'doubt',
      earned: false,
    });
    expect(checkRelease([{ at: day + 20 * H, sha: 'a', message: '', page: '/pricing' }], w, DIAG)).toMatchObject({
      state: 'doubt',
      earned: false,
    });
  });
  test('the pages a release changed are the ones it said it changed, plus the one the tracker found, each once', () => {
    const pages = changedPages([
      { at: day - 4 * H, sha: 'a', message: '', page: '', pages: ['/pricing', '/docs'] },
      { at: day - 30 * H, sha: 'b', message: '', page: '/pricing' },
      { at: day - 50 * H, sha: 'c', message: '', page: '/blog', pages: [] },
    ]);
    expect(pages.sort()).toEqual(['/blog', '/docs', '/pricing']);
  });
});

describe('6. the change sits on one page', () => {
  test('90% on /pricing: doubt, and names the page', () => {
    expect(checkOnePage(DIAG)).toMatchObject({ state: 'doubt', number: 90, page: '/pricing' });
  });
  test('spread over pages: ok', () => {
    const spread = contributions(
      [
        { dim: 'all', value: '', now: 140, base: 5600 },
        { dim: 'page', value: '/a', now: 70, base: 2800 },
        { dim: 'page', value: '/b', now: 70, base: 2800 },
      ],
      { now: 140, expected: 200 },
    );
    expect(checkOnePage(spread).state).toBe('ok');
  });
});

describe('7. a holiday or weekday effect', () => {
  const down = { zWeekday: -4, dir: 'down' as const };
  test('Christmas Day: doubt, by name', () => {
    expect(checkCalendar('2026-12-25', down, [0])).toMatchObject({ state: 'doubt', holiday: 'Christmas Day' });
  });
  test('the plain same-weekday median says the day was normal: doubt', () => {
    expect(checkCalendar('2026-12-22', { zWeekday: -0.5, dir: 'down' }, [0])).toMatchObject({
      state: 'doubt',
      label: 'Normal for a Tuesday',
    });
  });
  test('the same date last year fell too: doubt', () => {
    expect(checkCalendar('2026-12-22', down, [0.3, -2.6, 0.1]).state).toBe('doubt');
    expect(checkCalendar('2026-12-22', down, [0.3, 2.6, 0.1]).state).toBe('ok');
  });
  test('without a year of history, it says it couldn’t check last year', () => {
    expect(checkCalendar('2026-12-22', down, null).state).toBe('unknown');
  });
});

describe('how sure', () => {
  const ok = (id: Check['id']): Check => ({ id, state: 'ok', label: '' });
  const all = (over: Partial<Record<Check['id'], Partial<Check> & { earned?: boolean }>> = {}) =>
    (['complete', 'tracking', 'bots', 'google', 'release', 'one-page', 'calendar'] as const).map((id) => ({
      ...ok(id),
      ...over[id],
    }));
  const strong = { zc: -6, bar: 3, rare: { count: 0, of: 120 } };
  test('everything passed and far past the bar: sure; nearer the bar or one check couldn’t run: likely', () => {
    expect(levelOf(strong, all())).toBe('sure');
    expect(levelOf({ ...strong, zc: -3.4 }, all())).toBe('likely');
    expect(levelOf(strong, all({ google: { state: 'unknown' } }))).toBe('likely');
    expect(levelOf({ ...strong, rare: { count: 0, of: 40 } }, all())).toBe('likely');
  });
  test('a doubt open: unsure', () => {
    expect(levelOf(strong, all({ calendar: { state: 'doubt' } }))).toBe('unsure');
    expect(levelOf(strong, all({ release: { state: 'doubt', earned: false } }))).toBe('unsure');
  });
  test('"because" only with the release earned and Google ruled out', () => {
    expect(levelOf(strong, all({ release: { state: 'doubt', earned: true } }))).toBe('cause');
    expect(levelOf(strong, all({ release: { state: 'doubt', earned: true }, google: { state: 'unknown' } }))).toBe(
      'unsure',
    );
  });
});
