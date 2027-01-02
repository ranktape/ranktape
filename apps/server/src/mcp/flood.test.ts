import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-flood-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createTeam, createUser } = await import('../auth/accounts');

// One key used to be able to fill the server's memory: each call built a whole server with every tool before
// it was counted, and 1,500 at once took it from 417 MB to 1,433 MB. Now a caller gets 16 at once and the
// rest are told to wait, plainly, before anything is built.
const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

test('a flood from one key: 16 at once, the rest told to wait, and the next call works', async () => {
  const stamp = Date.now().toString(36);
  const user = await createUser({
    email: `flood-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Flood team', user.id);
  made.teams.push(team.id);
  await createSite({ domain: `flood-${stamp}.example`, teamId: team.id });
  const key = (await createApiKey(team.id, 'flood', 'read', user.id)).key;
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (id: number) =>
    Promise.resolve(
      app.request('/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'list_sites', arguments: {} },
        }),
      }),
    ).then(async (res: Response) => {
      const text = await res.text();
      const line = text.split('\n').find((l: string) => l.startsWith('data: '));
      const data = JSON.parse(line ? line.slice(6) : text);
      return { status: res.status, id: data.id as number, text: String(data.result?.content?.[0]?.text ?? '') };
    });

  // One call first, so the key is known: then all 40 reach the count before any of them can finish, however
  // fast the database is today.
  expect((await call(0)).text).toContain(`flood-${stamp}.example`);
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => call(i + 1)));
  const waited = all.filter((r) => /Too many calls at once/.test(r.text));
  expect(all.every((r) => r.status === 200)).toBe(true);
  expect(all.map((r) => r.id)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  expect(40 - waited.length).toBe(16);
  expect(waited.length).toBe(24);
  // Every call has finished, so the key is free again.
  const next = await call(41);
  expect(next.text).toContain(`flood-${stamp}.example`);
});
