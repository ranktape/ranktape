import { expect, test } from 'bun:test';
import { hitNumber, lossFrom } from './loss';

/** The loss meter: hits are numbered per page load; a missing number below the highest one never arrived. */

test('only a number the tracker makes is kept: a load id of its shape and a whole number from 1', () => {
  const at = Date.UTC(2026, 11, 23, 10, 0, 0, 5);
  expect(hitNumber('site1', { ld: 'Ab3_x-9ZqP', lq: 3 }, at)).toEqual({
    site_id: 'site1',
    ts: '2026-12-23 10:00:00.005',
    load_id: 'Ab3_x-9ZqP',
    n: 3,
  });
  for (const bad of [
    {},
    { ld: 'Ab3_x-9ZqP' },
    { lq: 1 },
    { ld: 'short', lq: 1 },
    { ld: "x' OR 1=1 --", lq: 1 },
    { ld: 'Ab3_x-9ZqP', lq: 0 },
    { ld: 'Ab3_x-9ZqP', lq: 1.5 },
    { ld: 'Ab3_x-9ZqP', lq: '2' },
    { ld: 'Ab3_x-9ZqP', lq: 1e9 },
  ]) {
    expect(hitNumber('site1', bad, at)).toBeNull();
  }
});

test('dropping every 7th hit reads about 14% lost; a retry that arrived fills its gap; a repeat counts once', () => {
  const rows = [];
  // 71 hits, every 7th lost (10). A lost last hit could not be seen, so the last one here arrived.
  for (let n = 1; n <= 71; n++) if (n % 7 !== 0) rows.push({ load_id: 'loadAAAAAA', n });
  expect(lossFrom(rows)).toEqual({ sent: 71, arrived: 61, lost: 10, share: 10 / 71 });
  // Hit 7 came on a retry, and hit 8 twice: one gap fewer, no number counted twice.
  const later = lossFrom([...rows, { load_id: 'loadAAAAAA', n: 7 }, { load_id: 'loadAAAAAA', n: 8 }]);
  expect(later).toMatchObject({ sent: 71, arrived: 62, lost: 9 });
  // Two loads are summed; one that lost nothing adds only to what was sent and arrived.
  expect(lossFrom([...rows, { load_id: 'loadBBBBBB', n: 1 }, { load_id: 'loadBBBBBB', n: 2 }])).toMatchObject({
    sent: 73,
    arrived: 63,
    lost: 10,
  });
  // Nothing numbered: no share at all, never 0%.
  expect(lossFrom([]).share).toBeNull();
});

test("the last hit of a load that never arrived can't be seen: the meter is a floor", () => {
  const rows = [1, 2, 3].map((n) => ({ load_id: 'loadCCCCCC', n }));
  // Hits 4 and 5 were sent and lost: nothing shows they existed.
  expect(lossFrom(rows)).toMatchObject({ sent: 3, arrived: 3, lost: 0 });
});
