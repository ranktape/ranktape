import { afterEach, expect, spyOn, test } from 'bun:test';
import { askMe } from './askMe';

const answers = (status: number, body: unknown) =>
  spyOn(globalThis, 'fetch').mockImplementation((async () => new Response(JSON.stringify(body), { status })) as never);
let now: ReturnType<typeof answers>;
afterEach(() => now.mockRestore());

test('a refused first question is asked again, and never taken for an answer', async () => {
  // A limit that is reached answers in JSON too. The dashboard used to open with it, and broke on its first
  // line.
  for (const status of [429, 403, 500, 503]) {
    now = answers(status, { error: 'Too many requests. Wait a moment.' });
    await expect(askMe()).rejects.toThrow(String(status));
    now.mockRestore();
  }
  now = answers(200, { user: null, features: { contact: null } });
  expect((await askMe()).features).toMatchObject({ contact: null });
});
