import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { config } from '../config';
import { createSite, getSite } from '../db/app';
import {
  checkPassword,
  claimUnproven,
  createApiKey,
  createSession,
  createTeam,
  createUser,
  getUser,
  markVerified,
  sessionUser,
} from './accounts';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);

async function owner(tag: string) {
  const user = await createUser({ email: `${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const { key } = await createApiKey(team.id, 'My AI', 'write', user.id);
  return { user, team, site, key };
}
const asKey = (key: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('what a connected AI or a key may not do', () => {
  test('it cannot delete a website, share it, or open it to everyone', async () => {
    const o = await owner('keep');
    const del = await asKey(o.key, 'DELETE', `/api/sites/${o.site.id}`, { confirm: o.site.domain });
    expect(del.status).toBe(403);
    expect(((await del.json()) as { error: string }).error).toContain('Only a signed-in person can delete a website');
    expect(getSite(o.site.id)).toBeTruthy();
    expect((await asKey(o.key, 'POST', `/api/sites/${o.site.id}/share`)).status).toBe(403);
    expect((await asKey(o.key, 'PATCH', `/api/sites/${o.site.id}`, { settings: { public: true } })).status).toBe(403);
    expect(
      (await asKey(o.key, 'PATCH', `/api/sites/${o.site.id}`, { settings: { share: { money: true } } })).status,
    ).toBe(403);
    expect(getSite(o.site.id)?.settings.public).toBeFalsy();
  });

  test('it cannot change the workspace or end other keys', async () => {
    const o = await owner('team');
    expect((await asKey(o.key, 'PATCH', `/api/teams/${o.team.id}`, { name: 'Taken' })).status).toBe(403);
    expect(
      (await asKey(o.key, 'PATCH', `/api/teams/${o.team.id}/members/${o.user.id}`, { role: 'viewer' })).status,
    ).toBe(403);
    expect((await asKey(o.key, 'DELETE', `/api/teams/${o.team.id}/keys/anything`)).status).toBe(403);
    expect((await asKey(o.key, 'DELETE', `/api/teams/${o.team.id}/apps/anything`)).status).toBe(403);
  });

  test('it cannot quieten the alarm about pages dropping out of Google, but it can read it and ask for another look', async () => {
    const o = await owner('alarm');
    const read = await asKey(o.key, 'GET', `/api/sites/${o.site.id}/grow/risks`);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ checked_at: null, checking: false, watched: 0, total: 0, groups: [] });
    expect((await asKey(o.key, 'POST', `/api/sites/${o.site.id}/grow/risks/check`)).status).toBe(200);
    const hush = await asKey(o.key, 'POST', `/api/sites/${o.site.id}/grow/risks/dismiss`, {});
    expect(hush.status).toBe(403);
    expect(((await hush.json()) as { error: string }).error).toContain(
      'Only a signed-in person can say a page was removed on purpose',
    );
    // the owner, signed in, can
    const cookie = `rt_s=${await createSession(o.user.id)}`;
    const mine = await app.request(`/api/sites/${o.site.id}/grow/risks/dismiss`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(mine.status).toBe(200);
    // a stranger's key sees nothing
    const other = await owner('alarm-other');
    expect((await asKey(other.key, 'GET', `/api/sites/${o.site.id}/grow/risks`)).status).toBeGreaterThanOrEqual(403);
  });

  test('it can still read and set things up', async () => {
    const o = await owner('work');
    expect((await asKey(o.key, 'GET', `/api/sites/${o.site.id}`)).status).toBe(200);
    expect(
      (
        await asKey(o.key, 'PATCH', `/api/sites/${o.site.id}`, {
          name: 'New name',
          settings: { excludePaths: ['/admin/*'] },
        })
      ).status,
    ).toBe(200);
    expect(getSite(o.site.id)?.name).toBe('New name');
  });

  test('a pattern that could freeze the server is turned away in plain words', async () => {
    const o = await owner('slow');
    const res = await asKey(o.key, 'PATCH', `/api/sites/${o.site.id}`, { settings: { keyPages: '(a+)+$' } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('pricing|checkout|signup');
    expect(
      (await asKey(o.key, 'PATCH', `/api/sites/${o.site.id}`, { settings: { keyPages: 'pricing|plans?|sign-?up' } }))
        .status,
    ).toBe(200);
  });
});

describe('an account made before its email was proven', () => {
  test('the first proof throws out the password, browsers and keys set up before it', async () => {
    const o = await owner('early');
    const browser = await createSession(o.user.id);
    expect(await claimUnproven(o.user)).toBe(true);
    expect(await checkPassword(o.user.email, 'a long test password')).toBeNull();
    expect(await sessionUser(browser)).toBeNull();
    expect((await asKey(o.key, 'GET', `/api/sites/${o.site.id}`)).status).toBe(401);
  });

  test('a proven account keeps everything', async () => {
    const o = await owner('proven');
    await markVerified(o.user.id);
    expect(await claimUnproven((await getUser(o.user.id))!)).toBe(false);
    expect(await checkPassword(o.user.email, 'a long test password')).toBeTruthy();
  });
});
