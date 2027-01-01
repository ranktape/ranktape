import { expect, test } from 'bun:test';
import { askedLine, cameOf, took } from './askSay';

const H = 3_600_000;
const a = (came: number | null, kept = false, at = 0) => ({
  path: '/x',
  at,
  came,
  stage: kept ? ('kept' as const) : ('read' as const),
});

test('how long Google took, in words', () => {
  expect([10_000, H, 5 * H, 47 * H, 48 * H, 6 * 24 * H].map(took)).toEqual([
    'within the hour',
    'in 1 hour',
    'in 5 hours',
    'in 47 hours',
    'in 2 days',
    'in 6 days',
  ]);
});

test('what became of a page says only what Google told us', () => {
  expect(cameOf(a(5 * H, true), 9 * H)).toBe('In Google. It came in 5 hours');
  expect(cameOf(a(null, true), 9 * H)).toBe('In Google');
  expect(cameOf(a(5 * H), 9 * H)).toBe('Google came in 5 hours, and hasn’t kept it yet');
  expect(cameOf(a(null), 9 * H)).toBe('Asked today');
  expect(cameOf(a(null), 30 * H)).toBe('Google hasn’t come yet');
});

test('one line over them all: the ones that are in, else the ones Google came for', () => {
  expect(askedLine([a(H, true), a(H), a(null)])).toBe('1 of 3 you asked for is in Google');
  expect(askedLine([a(H, true), a(H, true)])).toBe('2 of 2 you asked for are in Google');
  expect(askedLine([a(H), a(null)])).toBe('Google came for 1 of 2');
  expect(askedLine([a(null)])).toBe('Asked for 1 page');
  expect(askedLine([a(null), a(null)])).toBe('Asked for 2 pages');
});
