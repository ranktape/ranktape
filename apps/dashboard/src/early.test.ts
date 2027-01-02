import { expect, test } from 'bun:test';
import { EARLY_FRESH_MS, earlyAnswers } from './early';

const text = async (r: Promise<Response> | null) => (r ? (await r).text() : null);

test('an early answer is used once, by the screen it was asked for', async () => {
  let trips = 0;
  const early = earlyAnswers(async (u) => new Response(`${u} ${++trips}`));
  early.warm('/doors');
  early.warm('/doors');
  expect(await text(early.take('/doors'))).toBe('/doors 1');
  expect(early.take('/doors')).toBeNull();
  expect(trips).toBe(1);
});

test('after something is saved, no answer from before it is ever handed out', async () => {
  let browsers = 2;
  const early = earlyAnswers(async () => new Response(String(browsers)));
  early.warm('/doors');
  await Promise.resolve();
  browsers = 1;
  early.dropAll();
  expect(early.take('/doors')).toBeNull();
  // Asked again after the save, it is today's answer.
  early.warm('/doors');
  expect(await text(early.take('/doors'))).toBe('1');
});

test('an answer that waited too long is asked again', () => {
  let at = 0;
  const early = earlyAnswers(
    async () => new Response('old'),
    () => at,
  );
  early.warm('/doors');
  at = EARLY_FRESH_MS;
  expect(early.take('/doors')).toBeNull();
});
