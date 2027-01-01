import { expect, test } from 'bun:test';
import { places } from './inOrder';

const none = [0, 0, 0];

test('a card waits for every card above it, never for the ones under it', () => {
  expect(places([false, false, false], false, none)).toEqual([0, 0, 0]);
  expect(places([false, false, true], false, none)).toEqual([0, 0, 0]);
  expect(places([true, false, true], false, none)).toEqual([1, 0, 0]);
  expect(places([true, true, true], false, none)).toEqual([1, 2, 3]);
  expect(places([], false, [])).toEqual([]);
});

test('a slow card holds the ones under it only until the wait is over, and then comes after them', () => {
  const shown = places([false, true, true], true, none);
  expect(shown).toEqual([0, 1, 2]);
  expect(places([true, true, true], true, shown)).toEqual([3, 1, 2]);
  const one = places([false, true, false], true, none);
  expect(places([false, true, true], true, one)).toEqual([0, 1, 2]);
  expect(places([true, true, true], true, [0, 1, 2])).toEqual([3, 1, 2]);
});

test('a place once given is kept, also while a card loads again', () => {
  expect(places([false, true, true], true, [1, 2, 3])).toEqual([1, 2, 3]);
});

test('a card that never waits for an answer counts as ready, in its own place', () => {
  expect(places([false, undefined], false, [0, 0])).toEqual([0, 0]);
  expect(places([true, undefined], false, [0, 0])).toEqual([1, 2]);
  expect(places([false, undefined], true, [0, 0])).toEqual([0, 1]);
});
