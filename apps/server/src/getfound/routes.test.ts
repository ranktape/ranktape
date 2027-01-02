import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db } from '../db/app';
import { saveIntegration } from '../revenue/integrations';

/** The screens' addresses for Get found: who may ask, and what Google's consent screen asks for. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const had = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
});
afterAll(() => {
  for (const [k, v] of [
    ['GOOGLE_CLIENT_ID', had.id],
    ['GOOGLE_CLIENT_SECRET', had.secret],
  ] as const)
    v === undefined ? delete process.env[k] : (process.env[k] = v);
});

async function workspace(tag: string) {
  const owner = await createUser({ email: `${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const viewer = await createUser({ email: `${tag}-viewer-${stamp}@example.com`, password: 'a long test password' });
  await db.run(
    "INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    team.id,
    viewer.id,
    Date.now(),
  );
  return { site, owner: `rt_s=${await createSession(owner.id)}`, viewer: `rt_s=${await createSession(viewer.id)}` };
}
const ask = (cookie: string, method: string, path: string) =>
  app.request(path, {
    method,
    redirect: 'manual',
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
  });

describe('Get found on the screen', () => {
  test('Google is asked once, for reading, for the map, for proving its address and for Analytics, and for nothing more', async () => {
    const w = await workspace('consent');
    for (const path of ['found/google', 'gsc/connect']) {
      const r = await ask(w.owner, 'GET', `/api/sites/${w.site.id}/${path}`);
      expect(r.status).toBe(302);
      const scopes = new URL(r.headers.get('location')!).searchParams.get('scope')!.split(' ');
      expect([path, ...scopes]).toEqual([
        path,
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/webmasters',
        'https://www.googleapis.com/auth/siteverification.verify_only',
        'https://www.googleapis.com/auth/analytics.readonly',
      ]);
    }
  });

  test('connected before, when Google was asked to read only: `again` asks for the rest', async () => {
    const w = await workspace('again');
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: { via: 'oauth', property: `sc-domain:${w.site.domain}`, canSubmit: false },
    });
    const r = await ask(w.owner, 'GET', `/api/sites/${w.site.id}/found/google?again=1`);
    expect(new URL(r.headers.get('location')!).searchParams.get('scope')).toContain('siteverification.verify_only');
  });

  test('a site already in Search Console is not sent through Google again', async () => {
    const w = await workspace('already');
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: { via: 'oauth', property: `sc-domain:${w.site.domain}` },
    });
    const r = await ask(w.owner, 'GET', `/api/sites/${w.site.id}/found/google`);
    expect(r.headers.get('location')).toContain('connect=gsc');
  });

  test('a viewer sees the four steps but not the proof, and can do none of them', async () => {
    const w = await workspace('viewer');
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: {
        via: 'oauth',
        property: null,
        found: {
          site: `https://${w.site.domain}/`,
          domain: w.site.domain,
          file: 'google0123456789abcdef.html',
          meta: null,
          dns: null,
          askedAt: 1,
          verifiedBy: null,
          verifiedAt: null,
          seen: null,
        },
      },
    });
    const seen = (await (await ask(w.viewer, 'GET', `/api/sites/${w.site.id}/found`)).json()) as {
      steps: Array<{ id: string; state: string }>;
      proof: unknown;
    };
    expect(seen.steps.map((s) => `${s.id}:${s.state}`)).toEqual([
      'sitemap:next',
      'google:done',
      'proof:next',
      'bing:waiting',
    ]);
    expect(seen.proof).toBeNull();
    const mine = (await (await ask(w.owner, 'GET', `/api/sites/${w.site.id}/found`)).json()) as {
      proof: { file: { path: string; contents: string } };
    };
    expect(mine.proof.file).toMatchObject({
      path: 'public/google0123456789abcdef.html',
      contents: 'google-site-verification: google0123456789abcdef.html',
    });
    for (const [method, path] of [
      ['POST', 'found/check'],
      ['POST', 'found/sitemap/check'],
      ['POST', 'found/bing'],
      ['GET', 'found/google'],
      ['GET', 'found/sitemap.xml'],
      ['GET', 'found/proof-file'],
    ] as const) {
      expect([path, (await ask(w.viewer, method, `/api/sites/${w.site.id}/${path}`)).status]).toEqual([path, 403]);
    }
    const file = await ask(w.owner, 'GET', `/api/sites/${w.site.id}/found/proof-file`);
    expect([file.status, file.headers.get('content-disposition'), await file.text()]).toEqual([
      200,
      'attachment; filename="google0123456789abcdef.html"',
      'google-site-verification: google0123456789abcdef.html',
    ]);
  });

  test("Bing can't be marked done before Google knows the site is yours", async () => {
    const w = await workspace('bing');
    expect((await ask(w.owner, 'POST', `/api/sites/${w.site.id}/found/bing`)).status).toBe(409);
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: { via: 'oauth', property: `sc-domain:${w.site.domain}` },
    });
    const r = (await (await ask(w.owner, 'POST', `/api/sites/${w.site.id}/found/bing`)).json()) as {
      steps: Array<{ id: string; state: string }>;
    };
    expect(r.steps.find((s) => s.id === 'bing')?.state).toBe('done');
  });

  test('the WordPress plugin may ask whether a file is the one Google gave, and nobody learns its name that way', async () => {
    const w = await workspace('plugin');
    const file = 'google0123456789abcdef.html';
    const proof = (site: string, name: string) =>
      app.request(`/api/google-file?site=${site}&file=${name}`, { headers: { 'x-forwarded-for': '10.44.0.1' } });
    expect((await proof(w.site.domain, file)).status).toBe(404);
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: {
        via: 'oauth',
        property: null,
        found: {
          site: `https://${w.site.domain}/`,
          domain: w.site.domain,
          file,
          meta: null,
          dns: null,
          askedAt: 1,
          verifiedBy: null,
          verifiedAt: null,
          seen: null,
        },
      },
    });
    const yes = await proof(`www.${w.site.domain}`, file);
    expect([yes.status, await yes.text()]).toEqual([200, `google-site-verification: ${file}`]);
    for (const [site, name] of [
      [w.site.domain, 'google9999999999999999.html'],
      [w.site.domain, ''],
      ['nobody.example.com', file],
    ] as const) {
      const no = await proof(site, name);
      expect([name, no.status]).toEqual([name, 404]);
      expect(await no.text()).not.toContain('0123456789abcdef');
    }
  });

  test('"Ask Google": a press is written down only for a page on the list, and not by a viewer', async () => {
    const w = await workspace('press');
    await saveIntegration(w.site.id, 'gsc', {
      secret: 'r',
      config: { via: 'oauth', property: `sc-domain:${w.site.domain}` },
    });
    const page = (path: string, stage: string) => ({
      path,
      by: ['links'],
      people: 0,
      since: 1,
      is: 'ok',
      at: 1,
      google: { stage, said: '', asked: 1, read: null },
    });
    await db.run(
      'INSERT INTO site_maps (site_id, key, origin, pages, count, built_at) VALUES (?, ?, ?, ?, 2, ?)',
      w.site.id,
      `k${stamp}`,
      `https://${w.site.domain}`,
      JSON.stringify([page('/new', 'unknown'), page('/in', 'kept')]),
      Date.now(),
    );
    const press = (cookie: string, path: string) =>
      app.request(`/api/sites/${w.site.id}/found/asked`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
    expect((await press(w.viewer, '/new')).status).toBe(403);
    expect((await press(w.owner, '/in')).status).toBe(404);
    const r = await press(w.owner, '/new');
    const d = (await r.json()) as { ask: { now: unknown[]; asked: Array<{ path: string; came: number | null }> } };
    expect(d.ask.now).toEqual([]);
    expect(d.ask.asked).toMatchObject([{ path: '/new', came: null, stage: 'unknown' }]);
  });
});
