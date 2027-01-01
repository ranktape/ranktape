import { beforeEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-unanswered-'));

const { createSite } = await import('../db/app');
const u = await import('./unanswered');

const A = 'https://a.example/invoice';
const B = 'https://b.example/invoice';
const need = (ask: string, by: string[] = [], yours: string | null = null) => ({
  ask,
  by: by.map((url) => ({ url, words: 'Put it at the bottom.' })),
  yours,
});
const hole = (question: string, needs: unknown[], more: object = {}) => ({
  question,
  needs,
  pages: [
    { url: A, kind: 'guide' },
    { url: B, kind: 'guide' },
  ],
  missed: [],
  place: null,
  about: 2,
  open: 1,
  ...more,
});

let site: Awaited<ReturnType<typeof createSite>>;
let n = 0;
beforeEach(async () => {
  site = await createSite({ domain: `holes${++n}.example`, name: 'Holes' });
});

test('widest first, another meaning behind it, what is answered last', async () => {
  await u.keepUnanswered(site, {
    typed: true,
    openings: [
      hole('answered everywhere', [need('one?', [A, B]), need('two?', [A, B])]),
      hole('means something else', [need('one?'), need('two?')], { about: 0 }),
      hole('a small hole', [need('one?', [A, B]), need('two?')]),
      hole('a wide hole', [need('one?'), need('two?')]),
    ],
  });
  const seen = await u.unanswered(site);
  expect(seen.map((h) => [h.question, h.open, h.other])).toEqual([
    ['a wide hole', 2, false],
    ['a small hole', 1, false],
    ['means something else', 2, true],
    ['answered everywhere', 0, false],
  ]);
  expect(seen[0]!.typed).toBe(true);
});

test('a hole beside pages nobody could open counts for less', async () => {
  await u.keepUnanswered(site, {
    openings: [
      hole('half seen', [need('one?'), need('two?')], { missed: ['x (403)', 'y (403)', 'z (403)'] }),
      hole('well seen', [need('one?', [A]), need('two?')]),
    ],
  });
  expect((await u.unanswered(site)).map((h) => h.question)).toEqual(['well seen', 'half seen']);
});

test('looked at again, a question is replaced; other ones stay', async () => {
  await u.keepUnanswered(site, {
    openings: [hole('first one', [need('one?'), need('two?')]), hole('second one', [need('one?'), need('two?')])],
  });
  await u.keepUnanswered(site, { openings: [hole('First one', [need('one?', [A, B]), need('two?', [A, B])])] });
  const seen = await u.unanswered(site);
  expect(seen.map((h) => [h.question, h.open])).toEqual([
    ['second one', 2],
    ['First one', 0],
  ]);
});

test('what comes in is a stranger’s text: only real addresses, and nobody answered who wasn’t read', async () => {
  await u.keepUnanswered(site, {
    openings: [
      {
        question: ' how to\nwrite  an invoice ',
        needs: [
          need('one?', [A, 'https://never-read.example/', 'javascript:alert(1)']),
          { ask: 'x'.repeat(900), by: 'no', yours: 5 },
          { ask: '' },
          null,
        ],
        pages: [{ url: A }, { url: B }, { url: 'javascript:alert(1)' }, null, { url: 'https://' }],
        missed: 'many',
        place: -4,
        about: 99,
      },
    ],
  });
  const [h] = await u.unanswered(site);
  expect(h!.question).toBe('how to write an invoice');
  expect(h!.pages).toEqual([A, B]);
  expect(h!.needs[0]!.by.map((b) => b.url)).toEqual([A]);
  expect(h!.needs[1]!.ask).toHaveLength(240);
  expect([h!.needs.length, h!.missed, h!.place, h!.about]).toEqual([2, 0, null, 2]);
});

test('nothing in it is refused, and nothing is kept', async () => {
  for (const bad of [
    null,
    {},
    { openings: 'x' },
    { openings: [hole('', [need('one?'), need('two?')])] },
    { openings: [hole('one need only', [need('one?')])] },
    { openings: [hole('it failed', [need('one?'), need('two?')], { failed: 'no pages' })] },
  ]) {
    await expect(u.keepUnanswered(site, bad)).rejects.toThrow('could not be read');
  }
  expect(await u.unanswered(site)).toEqual([]);
});

test('no more than a list somebody reads is kept', async () => {
  for (let k = 0; k < 3; k++)
    await u.keepUnanswered(site, {
      openings: Array.from({ length: 20 }, (_, i) => hole(`question ${k} ${i}`, [need('one?'), need('two?')])),
    });
  expect(await u.unanswered(site)).toHaveLength(24);
});
