import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-area-tools-'));

const { Client } = await import('@modelcontextprotocol/client');
const { InMemoryTransport } = await import('@modelcontextprotocol/client');
const { createSite, getSite, kvSet, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createTeam, createUser } = await import('../auth/accounts');
const { buildServer } = await import('../mcp/server');

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

async function setUp() {
  const stamp = Math.random().toString(36).slice(2, 8);
  const user = await createUser({
    email: `areas-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Areas team', user.id);
  made.teams.push(team.id);
  const site = await createSite({ domain: `market-${stamp}.example`, teamId: team.id });
  const ai = async (scope: 'read' | 'write') => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({
      kind: 'key',
      key: { id: `k-${scope}`, name: 'test', team_id: team.id, scope },
    } as never).connect(a);
    const client = new Client({ name: 'areas-test', version: '1' });
    await client.connect(b);
    return async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: { site: site.domain, ...args } });
      const text = (r.content as Array<{ text: string }>)[0]!.text;
      return { error: Boolean(r.isError), text, json: r.isError ? null : JSON.parse(text) };
    };
  };
  return { site, read: await ai('read'), write: await ai('write') };
}

describe("the owner's AI reads and chooses what we watch", () => {
  test('nobody has looked yet and the AI may only read: it is told so, and nothing opens the website', async () => {
    const { read } = await setUp();
    const r = await read('get_watch_areas', {});
    expect(r).toMatchObject({
      error: true,
      text: 'Nobody has looked at this website yet, and looking needs someone who may change the settings.',
    });
  });

  test('the last look and the choice come back; never chosen reads as null (everything counted)', async () => {
    const { site, read } = await setUp();
    const found = {
      at: Date.now(),
      domain: site.domain,
      model: null,
      areas: [{ where: '/admin', kind: 'staff', role: 'Admins', clues: ['robots'], views: 0, people: 0 }],
      roles: [],
      total: { views: 0, people: 0 },
      read: { robots: true, home: true, scripts: 0, visits: false },
    };
    await kvSet(`areas:found:${site.id}`, found);
    const r = await read('get_watch_areas', {});
    expect(r.json).toMatchObject({
      choice: null,
      found: { areas: [{ where: '/admin', role: 'Admins' }] },
      recordings: false,
    });
    expect(r.json.off_means).toContain('Sign-ups and sales made there still count');
    const again = await read('get_watch_areas', { look_again: true });
    expect(again).toMatchObject({
      error: true,
      text: 'Looking again needs someone who may change the settings. Here is the last look: call without look_again.',
    });
  });

  test('an AI that may change settings saves a choice; one that may only read cannot; a wrong part is named plainly', async () => {
    const { site, read, write } = await setUp();
    const refused = await read('set_watch_areas', { areas: [{ where: '/admin', role: 'Admins', count: false }] });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('access');
    const saved = await write('set_watch_areas', {
      areas: [
        { where: '/admin', role: 'Admins', count: false },
        { where: '/seller', role: 'Sellers', count: true },
      ],
      roles: [{ name: 'Admin', count: false }],
    });
    expect(saved.error).toBe(false);
    const kept = (await getSite(site.id))!.settings.watch!;
    expect(kept.areas).toEqual([
      { where: '/admin', role: 'Admins', count: false, rec: false },
      { where: '/seller', role: 'Sellers', count: true, rec: true },
    ]);
    expect(kept.roles).toEqual([{ name: 'admin', count: false }]);
    const elsewhere = await write('set_watch_areas', {
      areas: [{ where: 'https://other.example/admin', role: 'Admins', count: false }],
    });
    expect(elsewhere.error).toBe(true);
    expect(elsewhere.text).toStartWith('"https://other.example/admin" is not a part of');
  });
});
