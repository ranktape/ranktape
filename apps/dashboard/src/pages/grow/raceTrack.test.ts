import { expect, test } from 'bun:test';
import { busiest, monthOf, spot } from './raceTrack';

test('first place is the start of the track, page one takes two thirds, and nothing runs off the end', () => {
  expect(spot(1)).toBe(0);
  expect(spot(0.4)).toBe(0);
  expect(spot(10)).toBe(68);
  expect(spot(20)).toBe(89);
  // Page two starts a dot's width away: on a phone's track (324px) the pale stretch reaches 17px past place
  // 10.
  expect(((spot(11) - spot(10)) / 100) * 324).toBeGreaterThan(17 + 8);
  expect(spot(80)).toBe(100);
  for (let p = 1; p < 40; p += 0.5) expect(spot(p + 0.5)).toBeGreaterThanOrEqual(spot(p));
});

test('a busy month is named only when it stands out, over a whole year', () => {
  const flat = Array.from({ length: 12 }, () => 1000);
  expect(busiest(flat, '2026-11')).toBeNull();
  expect(
    busiest(
      flat.map((n, i) => (i === 3 ? 2400 : n)),
      '2026-11',
    ),
  ).toBe('March');
  expect(busiest([1, 9], '2026-11')).toBeNull();
  expect([monthOf('2026-11', 0), monthOf('2026-01', 1)]).toEqual(['November', 'December']);
});
