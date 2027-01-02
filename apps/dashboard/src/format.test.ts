import { expect, test } from 'bun:test';
import { countWhenFew, goalBy } from './format';

test('under 20 visitors a share is a count, never a percentage', () => {
  // 1 of 3 people bought: "33.3%" would claim more than three visits know.
  expect(countWhenFew(1, 3, 3)).toBe('1 of 3');
  expect(countWhenFew(0, 19, 19)).toBe('0 of 19');
  expect(countWhenFew(undefined, 5, 5)).toBe('0 of 5');
  // From 20 on, the percentage is shown as before.
  expect(countWhenFew(2, 20, 20)).toBeUndefined();
  // Still loading: nothing to say yet (the screen shows its dash).
  expect(countWhenFew(1, 3, undefined)).toBeUndefined();
});

test('a goal says how many people are behind its number, so the percent can be checked', () => {
  expect(goalBy(4913, 4169, 46.6)).toBe('times, by 4,169 people (46.6%)');
  expect(goalBy(278, 278, 3.1)).toBe('people, 3.1% of visitors');
  expect(goalBy(3, 1, 0)).toBe('times, by 1 person (under 0.1%)');
  expect(goalBy(1, 1, 5)).toBe('person, 5% of visitors');
  // an event from the owner's server has no visitor to count
  expect(goalBy(7, 0, 0)).toBe('times');
  expect(goalBy(0, 0, 0)).toBe('times');
});
