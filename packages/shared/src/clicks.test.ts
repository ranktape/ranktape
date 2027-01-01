import { expect, test } from 'bun:test';
import { clicksOn } from './clicks';

test('a click that did nothing is still one click', () => {
  expect(clicksOn({ clicks: 1081, rage: 0, dead: 178 })).toBe(1081);
  expect(clicksOn({ clicks: 3, rage: 1, dead: 0 })).toBe(3);
});

test('a dead click whose click fell outside the dates still counts', () => {
  expect(clicksOn({ clicks: 0, rage: 1, dead: 2 })).toBe(3);
  expect(clicksOn({ clicks: 0, rage: 0, dead: 0 })).toBe(0);
});
