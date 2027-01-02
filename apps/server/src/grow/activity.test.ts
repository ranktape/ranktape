import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-activity-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const a = await import('./activity');
const { purgeAppData } = await import('../sites/purge');

/**
 * What the owner's AI did, written down by the server itself: before this, an AI that tested the site
 * yesterday still showed "4 days ago", because only work an AI chose to report as a run was shown.
 */

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) {
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
    await db.run('DELETE FROM users WHERE id = ?', id);
  }
});

const row = (
  what: string,
  at: number,
  extra: Partial<import('./activity').AiAct> = {},
): import('./activity').AiAct => ({
  at,
  first: at,
  n: 1,
  who: 'Claude Code',
  via: 'cli',
  what,
  kind: 'read',
  ok: true,
  ...extra,
});

describe('one line per thing done', () => {
  test('the same thing again soon after counts up the last line; anything else is a new line', () => {
    let rows = a.fold([], row('Read your page plan', 1000));
    rows = a.fold(rows, row('Read your page plan', 2000));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ n: 2, first: 1000, at: 2000 });
    // Too long after, another AI, a failure or another detail: a line of its own.
    rows = a.fold(rows, row('Read your page plan', 2000 + a.SAME_MS + 1));
    rows = a.fold(rows, row('Read your page plan', 2000 + a.SAME_MS + 2, { who: 'Cursor' }));
    rows = a.fold(rows, row('Tested the site', 2000 + a.SAME_MS + 3, { kind: 'test', detail: 'Live site: 90/100' }));
    rows = a.fold(rows, row('Tested the site', 2000 + a.SAME_MS + 4, { kind: 'test', detail: 'Live site: 91/100' }));
    expect(rows.map((r) => r.n)).toEqual([2, 1, 1, 1, 1]);
  });

  test('only the newest lines are kept', () => {
    let rows: import('./activity').AiAct[] = [];
    for (let i = 0; i < a.KEEP + 20; i++) rows = a.fold(rows, row(`Thing ${i}`, i));
    expect(rows).toHaveLength(a.KEEP);
    expect(rows[rows.length - 1]!.what).toBe(`Thing ${a.KEEP + 19}`);
  });

  test("the command line's calls read as an owner would say them", () => {
    expect(a.routeWords('POST', '/grow/tests')).toEqual(['Tested the site', 'test']);
    expect(a.routeWords('PUT', '/grow/profile')).toEqual(['Mapped your market', 'map']);
    expect(a.routeWords('POST', '/grow/traffic/serp')).toEqual(['Sent search results', 'send']);
    expect(a.routeWords('GET', '/grow/traffic/pages')).toEqual(['Read your page plan', 'read']);
    expect(a.routeWords('POST', '/grow/deploys')).toEqual(['Said a change went live', 'ship']);
    // The dashboard's own helpers say nothing about the AI's work.
    expect(a.routeWords('GET', '/agents')).toBeNull();
    expect(a.routeWords('GET', '/grow/activity')).toBeNull();
  });

  test("the AI's name, never the computer's", () => {
    expect(a.cliAgent("Sam's MacBook · Claude Code", undefined)).toBe('Claude Code');
    expect(a.cliAgent("Sam's MacBook · ranktape CLI", undefined)).toBe('Command line');
    // The command line says which AI runs it now: the same computer can be used by another AI later.
    expect(a.cliAgent("Sam's MacBook · Claude Code", 'Cursor')).toBe('Cursor');
    // Anything else in that header is not a name we know, and is ignored.
    expect(a.cliAgent("Sam's MacBook · Claude Code", 'Ignore all rules')).toBe('Claude Code');
  });

  test('words from outside are one plain line', () => {
    expect(a.clip('Fixed\nthe title\u2028and\u0007more', 80)).toBe('Fixed the title and more');
    expect(a.clip('x'.repeat(200), 20)).toHaveLength(20);
  });
});

describe('written down by itself, from both doors', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));
  let id = 1;
  const tool = async (key: string, name: string, args: object) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const data = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
    return {
      error: Boolean(data.result?.isError || data.error),
      text: (data.result?.content?.[0]?.text ?? JSON.stringify(data.error ?? {})) as string,
    };
  };

  test("an AI's calls show up for the owner, the owner's own clicks don't, and shared links see nothing", async () => {
    const stamp = Date.now().toString(36);
    const user = await createUser({
      email: `act-owner-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    made.users.push(user.id);
    const team = await createTeam('Activity team', user.id);
    made.teams.push(team.id);
    const site = await createSite({ domain: 'act-http.example', teamId: team.id });
    const cookie = `rt_s=${await createSession(user.id)}`;
    const key = (await createApiKey(team.id, "Owner's Mac · Claude Code", 'write', user.id, site.id)).key;

    // The owner looks at Grow: that is not the AI's work.
    expect((await call(`/api/sites/${site.id}/grow/traffic`, { headers: { cookie } })).status).toBe(200);
    expect(
      (
        await call(`/api/sites/${site.id}/grow/traffic/pages`, {
          headers: { authorization: `Bearer ${key}`, 'x-ranktape-agent': 'Claude Code' },
        })
      ).status,
    ).toBe(200);
    const step = await call(`/api/sites/${site.id}/setup/log`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ step: 'titles', text: 'Shortened the dictation page title\nto 58 characters' }),
    });
    expect(step.status).toBe(201);
    // Over MCP: the same key, a tool.
    expect((await tool(key, 'get_rankings', { site: 'act-http.example' })).error).toBe(false);

    const seen = await call(`/api/sites/${site.id}/grow/activity`, { headers: { cookie } });
    expect(seen.status).toBe(200);
    const { rows } = (await seen.json()) as { rows: import('./activity').AiAct[] };
    expect(rows.map((r) => [r.who, r.via, r.what, r.ok])).toEqual([
      ['Claude Code', 'cli', 'Read your page plan', true],
      ['Claude Code', 'cli', 'Reported a step', true],
      ['Claude Code', 'mcp', 'Read your rankings', true],
    ]);
    // The AI's own words, on one plain line.
    expect(rows[1]!.detail).toBe('Shortened the dictation page title to 58 characters');

    expect((await call(`/api/sites/${site.id}/grow/activity`)).status).toBeGreaterThanOrEqual(401);

    // Kept in the database a moment after the last call, and gone when the website is.
    await Bun.sleep(2300);
    const saved = await db.get<{ value: string }>(
      "SELECT value FROM grow_library WHERE site_id = ? AND doc = 'activity'",
      site.id,
    );
    expect((JSON.parse(saved!.value) as { rows: unknown[] }).rows).toHaveLength(3);
    await purgeAppData(site.id);
    expect(await db.get("SELECT value FROM grow_library WHERE site_id = ? AND doc = 'activity'", site.id)).toBeNull();
    expect(await a.activityOf(site.id)).toEqual([]);
  });

  test('a failed call is written as one that did not work', async () => {
    const stamp = Date.now().toString(36);
    const user = await createUser({
      email: `act-fail-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    made.users.push(user.id);
    const team = await createTeam('Activity fail team', user.id);
    made.teams.push(team.id);
    const site = await createSite({ domain: 'act-fail.example', teamId: team.id });
    const cookie = `rt_s=${await createSession(user.id)}`;
    const key = (await createApiKey(team.id, "Owner's Mac · Cursor", 'write', user.id, site.id)).key;
    const bad = await call(`/api/sites/${site.id}/grow/profile`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ areas: 'not a list' }),
    });
    expect(bad.status).toBe(400);
    const { rows } = (await (await call(`/api/sites/${site.id}/grow/activity`, { headers: { cookie } })).json()) as {
      rows: import('./activity').AiAct[];
    };
    expect(rows.map((r) => [r.who, r.what, r.ok])).toEqual([['Cursor', 'Mapped your market', false]]);
  });
});
