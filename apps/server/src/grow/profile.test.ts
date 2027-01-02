import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-profile-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createTeam, createUser } = await import('../auth/accounts');
const { subscribe } = await import('../live/live');
const { cliCommand } = await import('../lib/cli');
const p = await import('./profile');
const t = await import('./traffic');
const r = await import('./run');
const { rivalsWeb, lookingAtRivals, rivalLooks } = await import('./checkout');

/**
 * The map of what a site offers, area by area. The owner's AI writes it after reading every page; every part
 * of Grow then works per area. It is the same for every site: one product is one area.
 */

/** There is no visits database beside the tests, and no real web: a rival's site answers that it has nothing. */
const real = { ...t.ours, fetcher: rivalsWeb.fetcher };
t.ours.signals = async () => [];
t.ours.reads = async () => [];
const opened: string[] = [];
const nowhere: Fetcher = async (url) => {
  opened.push(url);
  return {
    status: 404,
    url,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: '',
    ms: 1,
    redirected: false,
  };
};
rivalsWeb.fetcher = nowhere;

const waitForRivals = async (siteId: string) => {
  for (let i = 0; i < 300 && lookingAtRivals(siteId); i++) await Bun.sleep(10);
  expect(lookingAtRivals(siteId)).toBe(false);
};

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  const { fetcher, ...ours } = real;
  Object.assign(t.ours, ours);
  rivalsWeb.fetcher = fetcher;
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

const clipboardApp = {
  oneLine: 'Ten clipboards, a launcher and PDF tools for Windows',
  audience: 'People who copy and paste all day',
  unique: ['ten clipboards on number keys'],
  areas: [
    {
      name: 'clipboard manager',
      searches: ['clipboard manager for windows', 'clipboard history app', 'copy paste tool'],
      pages: ['/', '/clipboard'],
      rivals: [
        { name: 'Ditto', url: 'https://ditto.example/' },
        { name: 'Maccy', url: 'https://maccy.example/' },
      ],
    },
    {
      name: 'launcher',
      searches: ['app launcher for windows'],
      pages: ['/launcher'],
      rivals: [{ name: 'Raycast', url: 'https://raycast.example/' }],
    },
    { name: 'pdf tools', searches: ['merge pdf offline'], pages: [] },
  ],
};

describe('what an AI sends is kept only as far as it is true', () => {
  test("this site's own pages, real rival addresses, nothing twice", async () => {
    const site = await createSite({ domain: 'clipto.example' });
    const kept = p.normalizeProfile(
      site,
      {
        oneLine: '  Ten   clipboards and a launcher  ',
        audience: 'People on Windows',
        unique: ['Ten clipboards', 'ten CLIPBOARDS', '', 'Number keys'],
        areas: [
          {
            name: ' Clipboard Manager ',
            searches: ['Clipboard manager for Windows', 'clipboard  manager for windows', 'clipboard history'],
            pages: [
              '/',
              'https://www.clipto.example/pricing?ref=x#top',
              'https://other.example/x',
              'not a page',
              '/pricing',
            ],
            rivals: [
              { name: 'Ditto', url: 'ditto-cp.sourceforge.io' },
              { name: 'ditto', url: 'https://ditto.example' },
              // The site itself, a page of its own app, an address that runs code and a bare word are never a
              // rival's site.
              { name: 'Us', url: 'https://clipto.example/' },
              { name: 'Our app', url: 'https://app.clipto.example/' },
              { name: 'Trick', url: 'javascript:alert(1)' },
              { name: 'Word', url: 'maccy' },
              { name: 'Maccy', url: 'https://maccy.app/#top' },
            ],
          },
          // The same area twice is one area: the first one counts.
          { name: 'clipboard manager', searches: ['something else'] },
          {
            name: 'Launcher',
            searches: ['app launcher for windows'],
            rivals: [{ name: 'Raycast', url: 'https://www.raycast.com/' }],
          },
        ],
      },
      'ai',
      '  Claude ',
      1000,
    );
    expect(kept).toEqual({
      at: 1000,
      by: 'ai',
      agent: 'Claude',
      oneLine: 'Ten clipboards and a launcher',
      audience: 'People on Windows',
      unique: ['Ten clipboards', 'Number keys'],
      areas: [
        {
          name: 'clipboard manager',
          searches: ['clipboard manager for windows', 'clipboard history'],
          pages: ['/', '/pricing'],
          rivals: [
            { name: 'Ditto', url: 'https://ditto-cp.sourceforge.io/' },
            { name: 'Maccy', url: 'https://maccy.app/' },
          ],
        },
        {
          name: 'launcher',
          searches: ['app launcher for windows'],
          pages: [],
          rivals: [{ name: 'Raycast', url: 'https://www.raycast.com/' }],
        },
      ],
    });
  });

  test('a map with no area is refused, with what to send instead', async () => {
    const site = await createSite({ domain: 'empty-map.example' });
    expect(() => p.normalizeProfile(site, { areas: [] }, 'ai', undefined, 1)).toThrow('Send at least one area');
    expect(() => p.normalizeProfile(site, { areas: [{ name: ' x ' }] }, 'ai', undefined, 1)).toThrow(
      'Send at least one area',
    );
    expect(await p.getProfile(site.id)).toBeNull();
  });
});

describe('every part of Grow works per area', () => {
  test("a test opens each area's main rival before anyone's second, and keeps the owner's own rivals after them", async () => {
    const site = await createSite({ domain: 'per-area.example' });
    const profile = {
      ...p.normalizeProfile(site, clipboardApp, 'ai', undefined, 1),
      oneLine: 'Clipboards and more',
      audience: '',
    };
    expect(p.profileRivals(profile).map((x) => x.name)).toEqual(['Ditto', 'Raycast', 'Maccy']);
    const ctx = p.contextWith(
      { category: 'clipboard', rivals: ['Raycast', { name: 'CopyQ', url: 'https://copyq.example/' }] },
      profile,
    );
    expect(ctx.category).toBe('clipboard manager');
    expect(ctx.oneLine).toBe('Clipboards and more');
    expect(ctx.audience).toBeUndefined();
    expect(ctx.rivals!.map((x) => (typeof x === 'string' ? x : x.name))).toEqual([
      'Ditto',
      'Raycast',
      'Maccy',
      'CopyQ',
    ]);
    expect(p.contextWith({ category: 'clipboard' }, null)).toEqual({ category: 'clipboard' });
    expect(p.areaOfRival(profile).get('raycast')).toBe('launcher');
  });

  test('a saved map is read back, shows on the screens at once, and its rivals are looked at by themselves', async () => {
    const site = await createSite({ domain: 'mapped.example' });
    expect(await p.getProfile(site.id)).toBeNull();
    const heard: unknown[] = [];
    const stop = subscribe(site.id, (event, data) => void (event === 'grow' && heard.push(data)));
    const saved = await p.saveProfile(site, clipboardApp, 'ai', 'Claude');
    stop();
    expect(await p.getProfile(site.id)).toEqual(saved);
    expect(heard).toContainEqual({ type: 'profile' });
    await waitForRivals(site.id);
    expect((await rivalLooks(site.id))!.rows.map((x) => x.name)).toEqual(['Ditto', 'Raycast', 'Maccy']);
    expect(opened.some((u) => u.startsWith('https://raycast.example/'))).toBe(true);
    // Each area is asked about, in its buyers' words.
    const questions = (await t.trafficView(site)).ai.questions.map((q) => q.question);
    expect(questions.slice(0, 3)).toEqual([
      'What is the best clipboard manager for windows?',
      'What is the best app launcher for windows?',
      'What are the best pdf tools?',
    ]);
  });

  test('a run asks for the map first, and once it is saved the same run looks up every area', async () => {
    const site = await createSite({ domain: 'map-run.example' });
    // As if the site had been read a moment ago, so nothing here opens the real web.
    await t.library.write(site.id, 'researched', Date.now() - 60_000);
    const first = await r.runJobs(site, { via: 'mcp', agent: 'Claude' });
    expect(first.jobs[0]).toMatchObject({
      job: 'profile',
      title: 'Map the product first',
      left: ['map the product'],
      done: 0,
      of: 1,
    });
    const askedBefore = first.jobs.find((j) => j.job === 'questions')?.left ?? [];
    // In a terminal the same job says the command to save it with, ready to paste.
    const inTerminal = await r.runJobs(site, { via: 'cli' });
    expect(inTerminal.run).toBe(first.run);
    expect(inTerminal.jobs[0]!.how).toContain(`\`${cliCommand()} grow map save --file map.json\``);
    expect(inTerminal.jobs[0]!.how).not.toContain('save_product_profile');

    await p.saveProfile(site, clipboardApp, 'ai', 'Claude');
    await waitForRivals(site.id);
    const after = await r.runJobs(site, { via: 'mcp' });
    expect(after.run).toBe(first.run);
    expect(after.jobs.some((j) => j.job === 'profile')).toBe(false);
    // The first two searches of each area, the main area first; the third waits for another run.
    expect(after.jobs.find((j) => j.job === 'searches')!.left).toEqual([
      'clipboard manager for windows',
      'app launcher for windows',
      'merge pdf offline',
      'clipboard history app',
    ]);
    const asked = after.jobs.find((j) => j.job === 'questions')!.left;
    // What the run asked before stays; every area is asked about too.
    expect(asked.slice(0, askedBefore.length)).toEqual(askedBefore);
    expect(asked).toEqual(
      expect.arrayContaining([
        'What is the best clipboard manager for windows?',
        'What is the best app launcher for windows?',
        'What are the best pdf tools?',
        'What are the best alternatives to Ditto?',
      ]),
    );

    // Two months later the site has likely changed: a new run asks the AI to read it again.
    const later = Date.now() + p.PROFILE_STALE_MS + 86_400_000;
    const old = await r.runJobs(site, { via: 'mcp', again: true, now: later });
    expect(old.run).not.toBe(first.run);
    expect(old.jobs[0]).toMatchObject({ job: 'profile', title: 'Map the product again' });
  });
});

describe('over MCP and in a terminal', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));
  const owner = async (domain: string) => {
    const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const user = await createUser({
      email: `profile-owner-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    made.users.push(user.id);
    const team = await createTeam('Map team', user.id);
    made.teams.push(team.id);
    const site = await createSite({ domain, teamId: team.id });
    return {
      site,
      read: (await createApiKey(team.id, 'Reads only', 'read', user.id)).key,
      write: (await createApiKey(team.id, 'My AI', 'write', user.id)).key,
    };
  };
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

  test('an AI that can only read is told how to map the site, and one that can write saves the map', async () => {
    const { site, read, write } = await owner('map-mcp.example');

    const none = JSON.parse((await tool(read, 'get_product_profile', { site: 'map-mcp.example' })).text) as {
      profile: null;
      how: string;
    };
    expect(none.profile).toBeNull();
    expect(none.how).toContain('Read every page of the site first');

    // The first thing an AI reads about the site says it isn't mapped, and how to map it.
    const first = JSON.parse((await tool(read, 'get_setup_status', { site: 'map-mcp.example' })).text) as {
      product_map: { mapped: boolean; next: string };
      grow_loop: { at: string; next: string };
    };
    expect(first.product_map.mapped).toBe(false);
    expect(first.product_map.next).toContain('save_product_profile');
    // Grow's loop starts at the map, the same as the owner's screen.
    expect(first.grow_loop.at).toBe('map');

    const refused = await tool(read, 'save_product_profile', { site: 'map-mcp.example', ...clipboardApp });
    expect(refused.error).toBe(true);
    expect(refused.text).toBe(
      'This needs "member" access. Reconnect RankTape with "View and create" access, or use a write API key.',
    );
    expect(await p.getProfile(site.id)).toBeNull();

    const empty = await tool(write, 'save_product_profile', { site: 'map-mcp.example', areas: [{ name: '  ' }] });
    expect(empty.error).toBe(true);

    const saved = await tool(write, 'save_product_profile', {
      site: 'map-mcp.example',
      agent: 'Claude',
      ...clipboardApp,
    });
    expect(saved.error).toBe(false);
    expect((JSON.parse(saved.text) as { next: string }).next).toContain('Saved.');
    await waitForRivals(site.id);
    const got = JSON.parse((await tool(read, 'get_product_profile', { site: 'map-mcp.example' })).text) as {
      profile: { agent: string; areas: Array<{ name: string }> };
      stale: boolean;
    };
    expect(got.stale).toBe(false);
    expect(got.profile.agent).toBe('Claude');
    expect(got.profile.areas.map((a) => a.name)).toEqual(['clipboard manager', 'launcher', 'pdf tools']);
    // Mapped: the status says so in a few words, with nothing more to do.
    const after = JSON.parse((await tool(read, 'get_setup_status', { site: 'map-mcp.example' })).text) as {
      product_map: { mapped: string; areas: string[]; next?: string };
      grow_loop: { at: string; next: string };
    };
    expect(after.product_map).toEqual({
      mapped: new Date().toISOString().slice(0, 10),
      areas: ['clipboard manager', 'launcher', 'pdf tools'],
    });
    // Mapped, never tested: the next move is to read the live site.
    expect(after.grow_loop).toMatchObject({ at: 'check', next: expect.stringContaining('run_checks') });
  });

  test('a map over two months old is to be made again', async () => {
    const { mapState } = await import('../setup/routes');
    const old = {
      at: Date.parse('2026-01-01'),
      by: 'ai' as const,
      oneLine: '',
      audience: '',
      unique: [],
      areas: [{ name: 'clipboard manager', searches: [], pages: [], rivals: [] }],
    };
    expect(mapState(old, Date.parse('2026-02-01'))).toEqual({ mapped: '2026-01-01', areas: ['clipboard manager'] });
    expect(mapState(old, Date.parse('2026-03-15')).next).toContain('over two months ago');
  });

  test('in a terminal: a key that can only read cannot save, a broken map says what is wrong, a good one is saved', async () => {
    const { site, read, write } = await owner('map-cli.example');
    const path = `/api/sites/${site.id}/grow/profile`;
    const put = (key: string, body: unknown) =>
      call(path, {
        method: 'PUT',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect((await call(path)).status).toBeGreaterThanOrEqual(401);
    const none = await call(path, { headers: { authorization: `Bearer ${read}` } });
    expect(none.status).toBe(200);
    expect(await none.json()).toMatchObject({ profile: null, how: expect.stringContaining("in the site's code") });

    expect((await put(read, clipboardApp)).status).toBe(403);
    const broken = await put(write, { areas: [{ name: 'x' }] });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: string }).error).toContain('areas.0.name');
    expect((await put(write, { areas: [] })).status).toBe(400);
    expect(await p.getProfile(site.id)).toBeNull();

    const saved = await put(write, { ...clipboardApp, agent: 'Codex' });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { saved: { agent: string; by: string } }).saved).toMatchObject({
      agent: 'Codex',
      by: 'ai',
    });
    await waitForRivals(site.id);
    const got = (await (await call(path, { headers: { authorization: `Bearer ${read}` } })).json()) as {
      profile: { areas: unknown[] };
      stale: boolean;
    };
    expect(got.stale).toBe(false);
    expect(got.profile.areas).toHaveLength(3);
  });
});
