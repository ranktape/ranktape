import { expect, test } from 'bun:test';
import { places } from './inOrder';

/** A column fills from the top, and nothing that shows is ever pushed down (inOrder.tsx). */
const none = [0, 0, 0];

test('a card waits for every card above it, never for the ones under it', () => {
  // Nothing has answered: none has a place.
  expect(places([false, false, false], false, none)).toEqual([0, 0, 0]);
  // The third answered first: it still waits, because the first hasn't.
  expect(places([false, false, true], false, none)).toEqual([0, 0, 0]);
  // The first answered: it shows; the third waits for the second.
  expect(places([true, false, true], false, none)).toEqual([1, 0, 0]);
  // Everyone answered: all show, in their order.
  expect(places([true, true, true], false, none)).toEqual([1, 2, 3]);
  expect(places([], false, [])).toEqual([]);
});

test('a slow card holds the ones under it only until the wait is over, and then comes after them', () => {
  const shown = places([false, true, true], true, none);
  expect(shown).toEqual([0, 1, 2]);
  // Its answer came: under what is being read, never above it.
  expect(places([true, true, true], true, shown)).toEqual([3, 1, 2]);
  // Two late ones take the order they came in.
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
