import { expect, test } from 'bun:test';
import { INSTRUCTIONS, LEAN_INSTRUCTIONS } from './server';

test('what every AI reads first fits on one screen', () => {
  expect(INSTRUCTIONS.length).toBeLessThan(3600);
  expect(LEAN_INSTRUCTIONS.length).toBeLessThan(3600);
});
