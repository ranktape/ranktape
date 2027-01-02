import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { answer, fitted, MOST_CHARS } from './cards';
import { inTime } from './server';

const row = (i: number) => ({
  id: i,
  page: `/blog/a-post-with-a-long-name-${i}`,
  at: '2026-12-26T10:00:00Z',
  country: 'IN',
  clicks: i * 7,
});
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i));

describe('an answer always reaches the AI whole', () => {
  test('one that fits is not touched, and says nothing extra', () => {
    const data = { period: '7d', rows: rows(100) };
    expect(answer(data).content).toEqual([{ type: 'text', text: JSON.stringify(data) }]);
    expect(answer(undefined).content).toEqual([{ type: 'text', text: 'null' }]);
  });

  test('a very long list keeps its first rows, stays real JSON, and says how many are missing', () => {
    const data = { period: '30d', kind: 'clicks', rows: rows(5000) };
    expect(JSON.stringify(data).length).toBeGreaterThan(MOST_CHARS * 2);
    const { text, left } = fitted(data);
    expect(text.length).toBeLessThanOrEqual(MOST_CHARS);
    // Close to the most it may be: cutting more than needed would throw away what was asked for.
    expect(text.length).toBeGreaterThan(MOST_CHARS * 0.85);
    const got = JSON.parse(text) as typeof data;
    expect([got.period, got.kind]).toEqual(['30d', 'clicks']);
    expect(got.rows).toEqual(data.rows.slice(0, got.rows.length));
    expect(left).toContain(`rows has the first ${got.rows.length.toLocaleString('en-US')} of 5,000`);
    // The caller's own answer is not changed: other code may still hold it.
    expect(data.rows.length).toBe(5000);
    expect(answer(data).content.length).toBe(2);
  });

  test('a bare list, many lists inside a list, and one very long text all fit too', () => {
    const bare = fitted(rows(6000));
    expect(bare.text.length).toBeLessThanOrEqual(MOST_CHARS);
    expect(Array.isArray(JSON.parse(bare.text))).toBe(true);
    expect(bare.left).toContain('the list has the first');

    const many = fitted({ total: 3, pages: Array.from({ length: 8 }, (_, i) => ({ page: i, rows: rows(700) })) });
    const pages = (JSON.parse(many.text) as { pages: Array<{ rows: unknown[] }> }).pages;
    expect(many.text.length).toBeLessThanOrEqual(MOST_CHARS);
    expect(pages.length).toBe(8);
    const kept = pages.reduce((n, p) => n + p.rows.length, 0);
    expect(many.left).toContain(`pages.rows has the first ${kept.toLocaleString('en-US')} of 5,600`);
    // Every page keeps a fair part: not one page whole and another empty.
    const sizes = pages.map((p) => p.rows.length);
    expect(Math.min(...sizes)).toBeGreaterThan(Math.max(...sizes) / 3);

    const text = fitted({ title: 'A page', body: 'word '.repeat(60_000) });
    expect(text.text.length).toBeLessThanOrEqual(MOST_CHARS);
    expect((JSON.parse(text.text) as { title: string }).title).toBe('A page');
    expect(text.left).toContain('of 300,000 characters');
  });

  test("the note about strangers' words stays first, however long the answer", () => {
    const { content } = answer({ posts: rows(5000) }, 'Words from outside.');
    expect((content[0] as { text: string }).text).toStartWith('{"caution":"Words from outside."');
  });
});

describe('a slow tool', () => {
  test('answers in words before the AI app gives up', async () => {
    const started = Date.now();
    await expect(inTime('check', Bun.sleep(5000), 50)).rejects.toThrow(
      'check is taking longer than an answer can wait.',
    );
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await inTime('check', Promise.resolve(7), 50)).toBe(7);
    await expect(inTime('check', Promise.reject(new Error('its own reason')), 50)).rejects.toThrow('its own reason');
  });

  test('is not hung up on by our own server, which drops other quiet requests after a minute', async () => {
    const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
    const user = await createUser({ email: 'slow@example.com', password: 'a long enough password', verified: true });
    const { key } = await createApiKey((await createTeam('Slow', user.id)).id, 'slow', 'read', user.id);
    const given: number[] = [];
    const server = { timeout: (_: Request, s: number) => void given.push(s), requestIP: () => null };
    const req = (auth: string) =>
      new Request('http://localhost:3300/mcp', {
        method: 'POST',
        headers: {
          authorization: auth,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      });
    expect((await app.fetch(req(`Bearer ${key}`), { server })).status).toBe(200);
    expect(given).toEqual([240]);
    // A stranger holds nothing open.
    expect((await app.fetch(req('Bearer nobody'), { server })).status).toBe(401);
    expect(given).toEqual([240]);
  });
});
