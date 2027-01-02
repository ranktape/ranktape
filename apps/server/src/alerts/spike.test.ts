import { afterAll, describe, expect, test } from 'bun:test';
import { createSite } from '../db/app';
import { createTeam, createUser, type User } from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { alertView, createAlert, getAlert, updateAlert } from './alerts';
import { db } from '../db/sql';
import {
  BLOCKS_PER_DAY,
  HISTORY_BLOCKS,
  LEVEL_BLOCKS,
  MIN_SPIKE,
  howUnusual,
  learn,
  levels,
  needs,
  overLine,
  ownLine,
  rankFor,
  scoreFor,
  timesSeen,
  type History,
} from './spike';

/** A history of `days` days after a week of level, every block's busiest 15 minutes from `top(i)`. */
const history = (days: number, top: (i: number) => number): History => {
  const tops = Array.from({ length: LEVEL_BLOCKS + days * BLOCKS_PER_DAY }, (_, i) => top(i));
  return { from: 1000, to: 1000 + tops.length, since: 1000, tops };
};

describe('the learned line', () => {
  test('the rank keeps the expected false alarms at or under 1 a month: none under 30 days, 3 of 90 days', () => {
    expect([rankFor(238), rankFor(239), rankFor(479), rankFor(HISTORY_BLOCKS)]).toEqual([0, 1, 2, 3]);
    // 240 blocks a month × r / (n + 1) ≤ 1
    for (const n of [239, 300, 500, 720]) expect((240 * rankFor(n)) / (n + 1)).toBeLessThanOrEqual(1);
  });

  test('under 30 days of blocks there is no line, so nothing made up', () => {
    const h = history(29, () => 3);
    expect(learn(h).bar).toBeNull();
    expect(needs(learn(h))).toBeNull();
    expect(overLine(learn(h), 50)).toBe(false);
  });

  test("it is the 3rd highest of 90 days' blocks, for the week's level", () => {
    // Every block's busiest 15 minutes is 2, except four: 9, 8, 7 and 6 visits.
    const odd: Record<number, number> = { 100: 9, 200: 8, 300: 7, 400: 6 };
    const h = history(90, (i) =>
      i >= LEVEL_BLOCKS && odd[i - LEVEL_BLOCKS] !== undefined ? odd[i - LEVEL_BLOCKS]! : 2,
    );
    const l = learn(h);
    expect(l.scores.length).toBe(HISTORY_BLOCKS);
    expect(l.rank).toBe(3);
    // the week before each odd block was all 2s: level 2, so 7 visits score 8 / 3
    expect(l.bar).toBeCloseTo(scoreFor(7, 2), 10);
    expect(l.level).toBe(2);
    // Now (level 2), 7 visits are not above it, 8 are.
    expect([overLine(l, 7), overLine(l, 8), needs(l)]).toEqual([false, true, 8]);
  });

  test('a quiet site never calls fewer than 5 visits a spike', () => {
    const h = history(90, (i) => (i % 97 === 0 ? 1 : 0));
    const l = learn(h);
    expect(l.bar).not.toBeNull();
    expect(overLine(l, MIN_SPIKE - 1)).toBe(false);
    expect(overLine(l, MIN_SPIKE)).toBe(true);
    expect(needs(l)).toBe(MIN_SPIKE);
  });

  test('a site that grew is judged by its own level now, not by its quieter past', () => {
    // 83 days at 10 (three blocks of 14), then a last week at 20. Counted in visits alone, the line would be
    // 20 and 25 visits would set it off every busy hour; for the level now, 25 is only 25% over and doesn't.
    const h = history(90, (i) => (i >= LEVEL_BLOCKS + 83 * BLOCKS_PER_DAY ? 20 : 10));
    h.tops[LEVEL_BLOCKS + 40] = 14;
    h.tops[LEVEL_BLOCKS + 41] = 14;
    h.tops[LEVEL_BLOCKS + 42] = 14;
    const l = learn(h);
    expect(l.level).toBe(20);
    expect(overLine(l, 25)).toBe(false);
    expect(needs(l)!).toBeGreaterThan(30);
    expect(overLine(l, needs(l)!)).toBe(true);
    expect(overLine(l, needs(l)! - 1)).toBe(false);
  });

  test('a new site: the first week after its first visit only sets the level', () => {
    const h = history(90, (i) => (i < 300 ? 0 : 3));
    h.since = h.from + 300;
    expect(learn(h).scores.length).toBe(h.tops.length - 300 - LEVEL_BLOCKS);
  });

  test("each block's level is the week of blocks before it", () => {
    const tops = Array.from({ length: LEVEL_BLOCKS + 3 }, (_, i) => i);
    const lv = levels(tops);
    expect(lv[0]).toBe(0);
    expect(lv[2]).toBe(0.5);
    expect(lv[LEVEL_BLOCKS + 1]).toBe((LEVEL_BLOCKS + 1) / 2);
  });
});

describe('the words', () => {
  const l = learn(history(90, (i) => (i % 240 === 7 ? 12 : 2)));
  test('how often a 15 minutes like this happened', () => {
    expect(timesSeen(l, 12)).toBe(3);
    expect(howUnusual(l, 12)).toBe('A 15 minutes like this happened 3 times in the last 90 days.');
    const two = learn(history(90, (i) => (i === LEVEL_BLOCKS + 10 || i === LEVEL_BLOCKS + 500 ? 12 : 2)));
    expect(howUnusual(two, 12)).toBe('A 15 minutes like this happened twice in the last 90 days.');
    const one = learn(history(90, (i) => (i === LEVEL_BLOCKS + 10 ? 12 : 2)));
    expect(howUnusual(one, 11)).toBe('A 15 minutes like this happened once in the last 90 days.');
    expect(howUnusual(one, 13)).toBe('Nothing like it in the last 90 days: the busiest 15 minutes had 12 visits.');
  });
  test('with less history, it says how much', () => {
    expect(howUnusual(learn(history(40, () => 2)), 9)).toBe(
      'Nothing like it in the last 40 days: the busiest 15 minutes had 2 visits.',
    );
  });
});

describe("the owner's own numbers", () => {
  test('kept exactly as typed; the old form’s 3× and 20, never chosen, is the learned line', () => {
    expect(ownLine({})).toBeNull();
    expect(ownLine({ factor: 3, minVisitors: 20 })).toBeNull();
    expect(ownLine({ own: false, factor: 5, minVisitors: 50 })).toBeNull();
    expect(ownLine({ factor: 2.5, minVisitors: 20 })).toEqual({ factor: 2.5, minVisitors: 20 });
    expect(ownLine({ factor: 3, minVisitors: 7 })).toEqual({ factor: 3, minVisitors: 7 });
    expect(ownLine({ own: true, factor: 3, minVisitors: 20 })).toEqual({ factor: 3, minVisitors: 20 });
  });

  const stamp = Date.now().toString(36);
  const people: User[] = [];
  afterAll(async () => {
    for (const u of people) await deleteAccount(u);
  });

  test('saved and shown: learned by default, an own choice as typed, an old alert on the learned line', async () => {
    const user = await createUser({ email: `spike-${stamp}@example.com`, password: 'a long test password' });
    people.push(user);
    const team = await createTeam('Test', user.id);
    const site = await createSite({ domain: `spike-${stamp}.example.com`, teamId: team.id });
    const to = [{ type: 'email', to: [user.email] }];
    const learned = (await createAlert(site, { kind: 'traffic_spike', config: {}, channels: to }, user.id)).alert;
    expect(learned.config).toEqual({});
    expect(alertView(learned).config).toEqual({ own: false });
    const own = (
      await createAlert(
        site,
        { kind: 'traffic_spike', config: { own: true, factor: 2, minVisitors: 7 }, channels: to },
        user.id,
      )
    ).alert;
    expect(own.config).toEqual({ own: true, factor: 2, minVisitors: 7 });
    expect(alertView(own).config).toEqual({ own: true, factor: 2, minVisitors: 7 });
    // Back to the learned line from the screen.
    expect((await updateAlert(site, own.id, { config: { own: false } })).alert.config).toEqual({});
    // An alert the old form saved: 3× and 20, never chosen.
    await db.run(
      'UPDATE alerts SET config = ? WHERE id = ?',
      JSON.stringify({ factor: 3, minVisitors: 20 }),
      learned.id,
    );
    expect(alertView((await getAlert(site.id, learned.id))!).config).toEqual({ own: false });
    // One the owner changed then: kept.
    await db.run(
      'UPDATE alerts SET config = ? WHERE id = ?',
      JSON.stringify({ factor: 5, minVisitors: 20 }),
      learned.id,
    );
    expect(alertView((await getAlert(site.id, learned.id))!).config).toEqual({ own: true, factor: 5, minVisitors: 20 });
  });
});
