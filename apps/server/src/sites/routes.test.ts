import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-sites-'));

const { createApp } = await import('../app');
const { createSite, db, moveSite } = await import('../db/app');
const { authApiKey, createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { siteResolver } = await import('../mcp/server');
const { cacheAccessToken, followMove } = await import('../gsc/gsc');
const { integrationFor, saveIntegration } = await import('../revenue/integrations');
const { connections } = await import('../connect/connect');
const { config } = await import('../config');

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

async function aSite() {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const user = await createUser({
    email: `sites-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Sites team', user.id);
  made.teams.push(team.id);
  const site = await createSite({ domain: `sites-${stamp}.example`, teamId: team.id });
  const key = await createApiKey(team.id, 'sites', 'read', user.id);
  return { site, key, cookie: `rt_s=${await createSession(user.id)}` };
}

// Tests reach no visits database (ClickHouse points at a closed port), so every visit count fails, as in an
// outage.

test('the list of websites never shows 0 visitors it could not count', async () => {
  const { cookie } = await aSite();
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const res = await app.request('/api/sites/glance', { headers: { cookie } });
  const text = await res.text();
  // Before: 200 with "visitors":0 and a flat line for every site, and "No visits in 30 days" on the page.
  expect(text).not.toContain('"visitors":0');
  expect(res.status).toBeGreaterThanOrEqual(500);
});

test('a key (the command line, an AI) can read the list of websites', async () => {
  // A workspace with no sites asks the visits database nothing, so this is about the address, not the
  // numbers.
  const stamp = Date.now().toString(36) + 'k';
  const user = await createUser({
    email: `empty-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(user.id);
  const team = await createTeam('Empty team', user.id);
  made.teams.push(team.id);
  const key = await createApiKey(team.id, 'empty', 'read', user.id);
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  // Before: 500, because the step that writes down what a key did read the site's name from an address that
  // has none.
  const res = await app.request('/api/sites/glance', { headers: { authorization: `Bearer ${key.key}` } });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual([]);
});

test('a connected platform with numbers the database could not give shows none, never 0', async () => {
  const { site } = await aSite();
  const all = await connections(site);
  expect(all.platforms.length).toBeGreaterThan(0);
  // Here only ClickHouse can't answer. Vercel's and GitHub's releases are counted in Postgres, which did
  // answer, so its 0 is a real count (none yet); every tile read from ClickHouse has none.
  for (const p of all.platforms) {
    const fromPostgres = p.id === 'vercel' || p.id === 'github';
    expect(p.visits).toBe(fromPostgres ? 0 : null);
    expect(p.rows).toBe(fromPostgres ? 0 : null);
  }
  expect(all.platforms.some((p) => p.id === 'vercel')).toBe(true);
});

test('a site moves only to an address that is proven or said to be the owner’s, and only an admin moves it', async () => {
  const { site, key, cookie } = await aSite();
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const home = `new-home-${site.id}.example.com`;
  const move = (host: string, headers: Record<string, string> = { cookie }) =>
    app.request(`/api/sites/${site.id}/move`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: config.appOrigin, ...headers },
      body: JSON.stringify({ host }),
    });
  const known = (host: string, status: string) =>
    db.run(
      'INSERT INTO site_copies (site_id, host, first_seen, last_seen, status) VALUES (?, ?, 1, 1, ?)',
      site.id,
      host,
      status,
    );
  // Never seen, still a question, or somebody's copy: not a home.
  expect((await move(home)).status).toBe(404);
  await known(home, 'maybe');
  await known('clone.example.com', 'copy');
  expect([(await move(home)).status, (await move('clone.example.com')).status]).toEqual([404, 404]);
  await db.run("UPDATE site_copies SET status = 'moved' WHERE site_id = ? AND host = ?", site.id, home);
  expect((await move(home, { authorization: `Bearer ${key.key}` })).status).toBe(403);
  const res = await move(home);
  expect([res.status, ((await res.json()) as { site: { id: string; domain: string } }).site]).toEqual([
    200,
    expect.objectContaining({ id: site.id, domain: home }),
  ]);
  // It is the site now, so it is no longer "another address"; the copy stays one.
  const left = (await (await app.request(`/api/sites/${site.id}/copies`, { headers: { cookie } })).json()) as {
    moved: unknown[];
    copies: Array<{ host: string }>;
  };
  expect([left.moved.length, left.copies.map((c) => c.host)]).toEqual([0, ['clone.example.com']]);
  await db.run('DELETE FROM site_copies WHERE site_id = ?', site.id);
});

test('after a move, an AI that still says the old name finds the site, and Search Console is read at the new one', async () => {
  const { site, key } = await aSite();
  const old = site.domain;
  const home = `after-${site.id}.example.com`;
  const i = await saveIntegration(site.id, 'gsc', {
    secret: 'refresh',
    config: {
      via: 'oauth',
      property: `https://${old}/`,
      properties: [`https://${old}/`],
      initialSyncDone: true,
      lastSyncAt: 5,
    },
  });
  cacheAccessToken(i.id, 'token', 3600);
  const moved = await moveSite(site.id, home);
  const { access } = siteResolver({ kind: 'key', key: (await authApiKey(key.key))! });
  expect((await access(old)).site.domain).toBe(home);
  expect((await access(home)).site.id).toBe(site.id);

  const google = (list: string[]) =>
    (async () =>
      Response.json({
        siteEntry: list.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteOwner' })),
      })) as unknown as typeof fetch;
  // The account can't open the new address yet: what it reads today stays.
  expect(await followMove(moved, google([`https://${old}/`]))).toBeNull();
  expect((await integrationFor(site.id, 'gsc'))!.config).toMatchObject({
    property: `https://${old}/`,
    initialSyncDone: true,
  });
  expect(await followMove(moved, google([`https://${old}/`, `sc-domain:${home}`]))).toBe(`sc-domain:${home}`);
  expect((await integrationFor(site.id, 'gsc'))!.config).toMatchObject({
    property: `sc-domain:${home}`,
    properties: [`https://${old}/`, `sc-domain:${home}`],
    initialSyncDone: false,
    lastSyncAt: 0,
  });
  await saveIntegration(site.id, 'gsc', { config: { via: 'service', property: `https://${old}/` } });
  expect(await followMove(moved, google([`sc-domain:${home}`]))).toBeNull();
});
