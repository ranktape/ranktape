import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, test } from 'bun:test';

const { createApp } = await import('../app');
const { createSite, db } = await import('../db/app');
const { createApiKey, createTeam, createUser } = await import('../auth/accounts');
const { askedSift, bitsOf, spanOf } = await import('./sift');
const { buildServer } = await import('../mcp/server');
const { LENSES, lensHolds, usualOf } = await import('@ranktape/shared/src/sift');

/** What the sieve is asked, and by whom. */

const stamp = Date.now().toString(36);
const user = await createUser({
  email: `sift-${stamp}@example.com`,
  password: 'a long enough password',
  verified: true,
});
const team = await createTeam('Sift', user.id);
const site = await createSite({ domain: `sift-${stamp}.example`, teamId: team.id });
const key = await createApiKey(team.id, 'sift', 'read', user.id);
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
afterAll(async () => {
  await db.run('DELETE FROM api_keys WHERE team_id = ?', team.id);
  await db.run('DELETE FROM sites WHERE id = ?', site.id);
  await db.run('DELETE FROM memberships WHERE team_id = ?', team.id);
  await db.run('DELETE FROM teams WHERE id = ?', team.id);
  await db.run('DELETE FROM users WHERE id = ?', user.id);
});
const get = (path: string) => app.request(`/api/sites${path}`, { headers: { authorization: `Bearer ${key.key}` } });

describe('what is asked', () => {
  test('buttons, words and a formula all go together', () => {
    expect(
      askedSift({
        sift: { lenses: ['buy'], has: ['invoice'] },
        say: 'long questions about gst in the last month',
        formula: '^how',
      }),
    ).toEqual({ lenses: ['buy', 'long'], has: ['invoice', 'gst'], formula: '^how', days: 28 });
    expect(askedSift({})).toEqual({ lenses: [] });
    expect(askedSift({ sift: 'nonsense', say: '   ' })).toEqual({ lenses: [] });
    // Days asked for beside the words win over nothing said, and words win over nothing asked.
    expect(askedSift({ say: 'questions', days: 480 }).days).toBe(480);
  });

  test('days are the three spans we keep numbers for', () => {
    expect([undefined, 1, 28, 45, 46, 90, 200, 201, 480].map(spanOf)).toEqual([90, 28, 28, 28, 90, 90, 90, 480, 480]);
  });

  test('every search carries one bit for each lens it passes', () => {
    const rows = ['how much does a crown cost in pune for my mother', 'crown', 'crown vs veneer price 2026'].map(
      (q, i) => ({ q, page: 'a.test/', pages: 1, place: 5 + i * 7, shown: 100, clicks: 0, before: null }),
    );
    const u = usualOf(rows, { before: true, rivals: ['veneer'] });
    const bits = bitsOf(rows, u);
    rows.forEach((r, i) =>
      LENSES.forEach((l, k) =>
        expect([r.q, l.id, Boolean(bits[i]! & (1 << k))]).toEqual([r.q, l.id, lensHolds(l.id, r, u)]),
      ),
    );
  });
});

describe('who may ask', () => {
  test('parts that are not JSON are refused with a reason, before anything is read', async () => {
    const r = await get(`/${site.id}/sift?sift=%7Bbroken`);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain('JSON');
  });

  test('a guest of a shared dashboard never sees the searches', async () => {
    await db.run('UPDATE sites SET settings = ? WHERE id = ?', JSON.stringify({ public: true }), site.id);
    expect((await app.request(`/api/sites/${site.id}/sift`)).status).toBeGreaterThanOrEqual(401);
  });

  test('a country is asked of one website at a time', async () => {
    const r = await get('/sift?say=questions%20in%20india');
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain('one website at a time');
  });

  test('an AI finds the tool by what the owner would say', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({ kind: 'user', user, token: '' }).connect(a);
    const client = new Client({ name: 'sift-test', version: '1' });
    await client.connect(b);
    // How many of the six it is shown come before this one: with "search console" in the words, the
    // connection's own tools do.
    for (const [words, before] of [
      ['search console regex', 5],
      ['long questions people ask', 0],
      ['searches shown and never clicked', 0],
    ] as const) {
      const r = await client.callTool({ name: 'find_tools', arguments: { words } });
      const { tools } = JSON.parse((r.content as Array<{ text: string }>)[0]!.text) as {
        tools: Array<{ name: string }>;
      };
      const at = tools.findIndex((t) => t.name === 'sift_searches');
      expect([words, at >= 0 && at <= before]).toEqual([words, true]);
    }
    await client.close();
  });
});
