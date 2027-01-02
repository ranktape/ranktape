import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp, pagePolicy } from '../app';
import { config } from '../config';
import { db, getSite } from '../db/app';
import { sentForTests } from '../lib/email';
import { createSession, createUser, findUserByEmail } from './accounts';
import { DEMO_EMAIL } from './routes';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
let ipSeq = 10;

/** A browser (cookie jar) or an API client talking to the app in memory. */
class Client {
  cookie = '';
  ip = `198.51.100.${ipSeq++}`;
  constructor(private bearer = '') {}
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const h: Record<string, string> = { 'x-forwarded-for': this.ip };
    if (this.cookie) h.cookie = this.cookie;
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET') h.origin = config.appOrigin;
    for (const [k, v] of Object.entries(extra)) {
      if (v === '') delete h[k];
      else h[k] = v;
    }
    const res = await app.fetch(
      new Request('http://localhost:3300' + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('rt_s=')) this.cookie = /^rt_s=;|Max-Age=0/.test(set) ? '' : set.split(';')[0]!;
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  }
}

const PASSWORD = 'a long enough password';
async function signup(email: string): Promise<Client> {
  const c = new Client();
  const r = await c.req('POST', '/api/auth/signup', { email, password: PASSWORD });
  expect(r.status).toBeLessThan(300);
  return c;
}
/** The link in the last email sent to someone. */
function lastLink(to: string): string {
  const mail = [...sentForTests].reverse().find((m) => (Array.isArray(m.to) ? m.to : [m.to]).includes(to));
  expect(mail?.action?.url).toBeTruthy();
  return mail!.action!.url;
}

let owner: Client;
let teamId: string;
let siteId: string;

beforeAll(async () => {
  owner = await signup('owner@example.com');
  teamId = (await owner.req('GET', '/api/auth/me')).json.teams[0].id;
  // Confirm the email (needed before inviting people).
  const verify = new URL(lastLink('owner@example.com'));
  await owner.req('GET', verify.pathname + verify.search);
  const site = await owner.req('POST', '/api/sites', { domain: 'acme-auth.com', teamId });
  siteId = site.json.site.id;
});

describe('accounts', () => {
  test('sign up makes a workspace and a session', async () => {
    const me = await owner.req('GET', '/api/auth/me');
    expect(me.json.user.email).toBe('owner@example.com');
    expect(me.json.user.email_verified_at).toBeTruthy();
    expect(me.json.user.has_password).toBe(true);
    // Never the stored password (or anything else from the raw row).
    expect(Object.keys(me.json.user).sort()).toEqual([
      'created_at',
      'email',
      'email_verified_at',
      'google',
      'has_password',
      'id',
      'last_login_at',
      'name',
      'pro',
      'proOnPhone',
      'toured',
    ]);
  });

  test('a computer starts on Pro and a phone on Simple, each keeps its own choice, and the tour is asked once', async () => {
    const me = async (c = owner) => (await c.req('GET', '/api/auth/me')).json.user;
    expect(await me()).toMatchObject({ pro: true, proOnPhone: false, toured: false });
    expect((await owner.req('PATCH', '/api/auth/me', { proOnPhone: true })).status).toBe(200);
    expect((await owner.req('PATCH', '/api/auth/me', { toured: true })).status).toBe(200);
    expect(await me()).toMatchObject({ pro: true, proOnPhone: true, toured: true, email: 'owner@example.com' });
    await owner.req('PATCH', '/api/auth/me', { pro: false });
    expect(await me()).toMatchObject({ pro: false, proOnPhone: true });
    // A word instead of yes or no changes nothing, and a name alone leaves the choice as it is.
    await owner.req('PATCH', '/api/auth/me', { pro: 'maybe', proOnPhone: 1, toured: false });
    await owner.req('PATCH', '/api/auth/me', { name: 'Olive Owner' });
    expect(await me()).toMatchObject({ pro: false, proOnPhone: true, toured: true, name: 'Olive Owner' });
    await owner.req('PATCH', '/api/auth/me', { pro: true, proOnPhone: false });
    expect(await me()).toMatchObject({ pro: true, proOnPhone: false, toured: true });
  });

  test('wrong password is refused without a session', async () => {
    const c = new Client();
    const r = await c.req('POST', '/api/auth/login', { email: 'owner@example.com', password: 'not it at all' });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(c.cookie).toBe('');
  });

  test('changes need a request from our own pages (CSRF)', async () => {
    expect((await owner.req('POST', '/api/teams', { name: 'X' }, { origin: 'https://evil.example' })).json.code).toBe(
      'csrf',
    );
    expect((await owner.req('POST', '/api/teams', { name: 'X' }, { origin: '' })).status).toBe(403);
    expect((await owner.req('POST', '/api/teams', { name: 'Second' })).status).toBe(201);
  });

  test('a new site gets the default alerts', async () => {
    const r = await owner.req('GET', `/api/sites/${siteId}/alerts`);
    expect(r.json.alerts.map((a: { kind: string }) => a.kind).sort()).toEqual([
      'ai_referral',
      'pdf_report',
      'report',
      'revenue',
      'site_copy',
      'tracking_down',
    ]);
  });
});

describe('teams and roles', () => {
  let viewer: Client;

  beforeAll(async () => {
    const inv = await owner.req('POST', `/api/teams/${teamId}/invites`, {
      email: 'viewer@example.com',
      role: 'viewer',
    });
    expect(inv.status).toBeLessThan(300);
    const token = new URL(lastLink('viewer@example.com')).searchParams.get('invite')!;
    viewer = await signup('viewer@example.com');
    expect((await viewer.req('POST', '/api/auth/invite/accept', { token })).json.teamId).toBe(teamId);
  });

  test('a viewer can look but not change', async () => {
    expect((await viewer.req('GET', `/api/sites/${siteId}`)).json.site.role).toBe('viewer');
    expect((await viewer.req('POST', `/api/sites/${siteId}/links`, { url: 'https://acme-auth.com/' })).status).toBe(
      403,
    );
    expect((await viewer.req('DELETE', `/api/sites/${siteId}`, { confirm: 'acme-auth.com' })).status).toBe(403);
    expect((await viewer.req('POST', `/api/teams/${teamId}/keys`, { name: 'k' })).status).toBe(403);
  });

  test('strangers see nothing (not even that the site exists)', async () => {
    const stranger = await signup('stranger@example.com');
    expect((await stranger.req('GET', `/api/sites/${siteId}`)).status).toBe(404);
    expect((await new Client().req('GET', `/api/sites/${siteId}`)).status).toBe(401);
  });

  test('the only owner cannot delete their account while others depend on the workspace', async () => {
    const r = await owner.req('DELETE', '/api/auth/me', { confirm: 'owner@example.com', password: PASSWORD });
    expect(r.status).toBe(409);
    expect(r.json.error).toContain('only owner');
  });
});

describe('API keys and share links', () => {
  test('read keys read, write keys write, revoked keys stop working', async () => {
    const read = await owner.req('POST', `/api/teams/${teamId}/keys`, { name: 'reporting', scope: 'read' });
    const write = await owner.req('POST', `/api/teams/${teamId}/keys`, { name: 'automation', scope: 'write' });
    // The key itself, once. Its fingerprint is how we know it again, and nobody else's business.
    expect(JSON.stringify(write.json)).not.toContain('key_hash');
    const r = new Client(read.json.key);
    const w = new Client(write.json.key);
    expect((await r.req('GET', `/api/sites/${siteId}`)).status).toBe(200);
    expect((await r.req('POST', `/api/sites/${siteId}/links`, { url: 'https://acme-auth.com/pricing' })).status).toBe(
      403,
    );
    expect(
      (await w.req('POST', `/api/sites/${siteId}/links`, { url: 'https://acme-auth.com/pricing' })).status,
    ).toBeLessThan(300);
    await owner.req('DELETE', `/api/teams/${teamId}/keys/${read.json.apiKey.id}`);
    expect((await r.req('GET', `/api/sites/${siteId}`)).status).toBe(401);
  });

  test('share links open the dashboard read-only', async () => {
    const shared = await owner.req('POST', `/api/sites/${siteId}/share`);
    const token = new URL(shared.json.site.share_url).searchParams.get('share');
    const anon = new Client();
    expect((await anon.req('GET', `/api/sites/${siteId}?share=${token}`)).status).toBe(200);
    expect((await anon.req('GET', `/api/sites/${siteId}?share=wrong`)).status).toBe(401);
    expect(
      (await anon.req('POST', `/api/sites/${siteId}/links?share=${token}`, { url: 'https://acme-auth.com/' })).status,
    ).toBe(401);
  });

  test('a share link shows totals, never one visit, a payment or a note', async () => {
    const shared = await owner.req('POST', `/api/sites/${siteId}/share`);
    const token = new URL(shared.json.site.share_url).searchParams.get('share');
    const anon = new Client();
    const get = (what: string) =>
      anon.req('GET', `/api/sites/${siteId}/${what}${what.includes('?') ? '&' : '?'}share=${token}`);
    const site = await anon.req('GET', `/api/sites/${siteId}?share=${token}`);
    expect(site.status).toBe(200);
    expect(site.json.site.shared).toEqual({ link: true, public: false, live: false, money: false });
    expect(site.json.site.settings).toBeUndefined();
    expect((await get('funnels')).status).toBe(200);
    for (const what of [
      'sessions?period=7d',
      'sessions/s1',
      'payments',
      'integrations',
      'notes',
      'export.csv?period=7d',
      'breakdown?period=7d&dim=prop&event=Signup',
      'live',
      'revenue?period=7d',
    ]) {
      // Refused either way: 403 "private to the team", or 401 "log in" for what only members can open.
      expect([401, 403]).toContain((await get(what)).status);
    }
    // Money opens only when the owner shows it; single visits never do.
    await owner.req('PATCH', `/api/sites/${siteId}`, { settings: { share: { money: true } } });
    expect((await get('revenue?period=7d')).status).not.toBe(403);
    expect([401, 403]).toContain((await get('sessions?period=7d')).status);
    await owner.req('PATCH', `/api/sites/${siteId}`, { settings: { share: { money: false, live: false } } });
    await owner.req('DELETE', `/api/sites/${siteId}/share`);
  });
});

describe('what the browser is told', () => {
  test('API answers are never kept by a browser or a server along the way', async () => {
    expect((await app.request('/api/auth/me')).headers.get('cache-control')).toBe('private, no-store');
  });

  test("the page policy allows our own files and the page's one inline script, nothing else", () => {
    const policy = pagePolicy(
      '<html><script>var a = 1;</script><script type="module" src="/assets/x.js"></script></html>',
    );
    expect(policy).toContain("script-src 'self' 'sha256-");
    expect(policy.match(/sha256-/g)?.length).toBe(1);
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("object-src 'none'");
    // The Earth picture to post is made in the page as a blob: without it the preview is an empty frame.
    expect(policy.split('; ').find((d) => d.startsWith('img-src'))).toContain('blob:');
    expect(policy).not.toContain('unsafe-eval');
    expect(policy.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe-inline');
  });
});

describe('demo account', () => {
  test('anyone can open it, nobody can change it', async () => {
    const demo = (await findUserByEmail(DEMO_EMAIL)) ?? (await createUser({ email: DEMO_EMAIL, verified: true }));
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      teamId,
      demo.id,
      'viewer',
      Date.now(),
    );
    const c = new Client();
    expect((await c.req('POST', '/api/auth/demo', {})).status).toBe(200);
    expect((await c.req('GET', `/api/sites/${siteId}`)).status).toBe(200);
    expect((await c.req('POST', '/api/teams', { name: 'Mine now' })).json.code).toBe('demo');
    expect((await c.req('DELETE', '/api/auth/me', { confirm: DEMO_EMAIL })).json.code).toBe('demo');
    expect((await c.req('POST', '/api/auth/password', { password: 'hijacked password' })).json.code).toBe('demo');
    // The link generator preview is a read, so it stays available.
    expect((await c.req('POST', `/api/sites/${siteId}/links/suggest`, { text: 'reddit r/SaaS' })).json?.code).not.toBe(
      'demo',
    );
    expect((await c.req('POST', '/api/auth/logout', {})).status).toBe(200);
  });
});

describe('deleting', () => {
  test('a site needs its domain typed, then everything about it goes', async () => {
    const s = await owner.req('POST', '/api/sites', { domain: 'gone-auth.com', teamId });
    const id = s.json.site.id;
    await owner.req('POST', `/api/sites/${id}/links`, { url: 'https://gone-auth.com/' });
    expect((await owner.req('DELETE', `/api/sites/${id}`, { confirm: 'nope' })).status).toBe(400);
    expect((await owner.req('DELETE', `/api/sites/${id}`, { confirm: 'gone-auth.com' })).status).toBe(200);
    expect((await owner.req('GET', `/api/sites/${id}`)).status).toBe(404);
    for (const t of ['links', 'alerts']) {
      expect(await db.get(`SELECT count(*) AS n FROM ${t} WHERE site_id = ?`, id)).toEqual({ n: 0 });
    }
  });

  test('an account, once nobody else depends on its workspace', async () => {
    const solo = await signup('solo@example.com');
    const soloTeam = (await solo.req('GET', '/api/auth/me')).json.teams[0].id;
    expect(
      (await solo.req('DELETE', '/api/auth/me', { confirm: 'wrong@example.com', password: PASSWORD })).status,
    ).toBe(400);
    expect((await solo.req('DELETE', '/api/auth/me', { confirm: 'solo@example.com', password: PASSWORD })).status).toBe(
      200,
    );
    expect(solo.cookie).toBe('');
    expect(await db.get('SELECT count(*) AS n FROM users WHERE email = ?', 'solo@example.com')).toEqual({ n: 0 });
    expect(await db.get('SELECT count(*) AS n FROM teams WHERE id = ?', soloTeam)).toEqual({ n: 0 });
    expect(
      (await solo.req('POST', '/api/auth/login', { email: 'solo@example.com', password: PASSWORD })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  test("a workspace's last website takes every AI connection with it", async () => {
    const solo = await signup('last-site@example.com');
    const team = (await solo.req('GET', '/api/auth/me')).json.teams[0].id;
    const a = (await solo.req('POST', '/api/sites', { domain: 'first-ai-link.com', teamId: team })).json.site.id;
    const b = (await solo.req('POST', '/api/sites', { domain: 'second-ai-link.com', teamId: team })).json.site.id;
    const ai = new Client(
      (await solo.req('POST', `/api/teams/${team}/keys`, { name: 'Claude Code', scope: 'write' })).json.key,
    );
    // One of two goes: the AI carries on with the other.
    expect((await solo.req('DELETE', `/api/sites/${a}`, { confirm: 'first-ai-link.com' })).json.aiEnded).toBe(0);
    expect((await ai.req('GET', `/api/sites/${b}`)).status).toBe(200);
    // The last one goes: nothing it let in keeps working, and adding the site again means approving again.
    expect((await solo.req('DELETE', `/api/sites/${b}`, { confirm: 'second-ai-link.com' })).json.aiEnded).toBe(1);
    expect((await ai.req('GET', '/api/sites')).status).toBe(401);
    await solo.req('POST', '/api/sites', { domain: 'second-ai-link.com', teamId: team });
    expect((await ai.req('GET', '/api/sites')).status).toBe(401);
  });

  test('a key made by someone stops working the moment they leave the workspace', async () => {
    const inv = await owner.req('POST', `/api/teams/${teamId}/invites`, {
      email: 'keymaker@example.com',
      role: 'admin',
    });
    expect(inv.status).toBeLessThan(300);
    const token = new URL(lastLink('keymaker@example.com')).searchParams.get('invite')!;
    const maker = await signup('keymaker@example.com');
    expect((await maker.req('POST', '/api/auth/invite/accept', { token })).json.teamId).toBe(teamId);
    const makerId = (await maker.req('GET', '/api/auth/me')).json.user.id;
    const cli = new Client(
      (await maker.req('POST', `/api/teams/${teamId}/keys`, { name: 'their laptop', scope: 'write' })).json.key,
    );
    expect((await cli.req('GET', `/api/sites/${siteId}`)).status).toBe(200);
    expect((await owner.req('DELETE', `/api/teams/${teamId}/members/${makerId}`)).status).toBe(200);
    expect((await cli.req('GET', `/api/sites/${siteId}`)).status).toBe(401);
  });

  test('a workspace needs its name typed', async () => {
    const t = await owner.req('POST', '/api/teams', { name: 'Throwaway' });
    expect(
      (await owner.req('DELETE', `/api/teams/${t.json.id}`, { confirm: 'throwaway', password: PASSWORD })).status,
    ).toBe(400);
    expect(
      (await owner.req('DELETE', `/api/teams/${t.json.id}`, { confirm: 'Throwaway', password: PASSWORD })).status,
    ).toBe(200);
    expect((await owner.req('GET', `/api/teams/${t.json.id}/members`)).status).toBe(404);
  });

  test('an account or a workspace needs the password too: a signed-in browser alone is not enough', async () => {
    const left = await signup('left-open@example.com');
    const team = await left.req('POST', '/api/teams', { name: 'Keep me' });
    for (const password of [undefined, '', 'not the password']) {
      const r = await left.req('DELETE', '/api/auth/me', {
        confirm: 'left-open@example.com',
        ...(password === undefined ? {} : { password }),
      });
      expect(r.status).toBe(400);
      expect(r.json).toMatchObject({ error: 'Your password is not right.', code: 'password' });
      expect((await left.req('DELETE', `/api/teams/${team.json.id}`, { confirm: 'Keep me', password })).json.code).toBe(
        'password',
      );
    }
    expect(await findUserByEmail('left-open@example.com')).toBeTruthy();
    expect((await left.req('GET', `/api/teams/${team.json.id}/members`)).status).toBe(200);
    expect(
      (await left.req('DELETE', `/api/teams/${team.json.id}`, { confirm: 'Keep me', password: PASSWORD })).status,
    ).toBe(200);
    expect(
      (await left.req('DELETE', '/api/auth/me', { confirm: 'left-open@example.com', password: PASSWORD })).status,
    ).toBe(200);
  });

  test('guessing the password here counts like guessing it at sign-in', async () => {
    const guessed = await signup('guessed@example.com');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++)
      statuses.push(
        (await guessed.req('DELETE', '/api/auth/me', { confirm: 'guessed@example.com', password: `guess ${i}` }))
          .status,
      );
    expect(statuses).toContain(429);
    expect(await findUserByEmail('guessed@example.com')).toBeTruthy();
  });

  test('without a password (Google, a link by email), only a sign-in from the last ten minutes can delete', async () => {
    const user = await createUser({ email: 'no-password@example.com', verified: true });
    const c = new Client();
    c.cookie = `rt_s=${await createSession(user.id)}`;
    await db.run('UPDATE auth_sessions SET created_at = created_at - ? WHERE user_id = ?', 11 * 60_000, user.id);
    const stale = await c.req('DELETE', '/api/auth/me', { confirm: 'no-password@example.com' });
    expect(stale.status).toBe(403);
    expect(stale.json.code).toBe('reauth');
    expect(await findUserByEmail('no-password@example.com')).toBeTruthy();
    // Signing in again starts a new sign-in: now it goes.
    c.cookie = `rt_s=${await createSession(user.id)}`;
    expect((await c.req('DELETE', '/api/auth/me', { confirm: 'no-password@example.com' })).status).toBe(200);
    expect(await findUserByEmail('no-password@example.com')).toBeNull();
  });

  test('starting over: a deleted account frees its website at once, and the new one starts clean', async () => {
    const before = await signup('before@example.com');
    const old = (await before.req('POST', '/api/sites', { domain: 'starting-over.com' })).json.site.id;
    await before.req('POST', `/api/sites/${old}/links`, { url: 'https://starting-over.com/' });
    expect(
      (await before.req('DELETE', '/api/auth/me', { confirm: 'before@example.com', password: PASSWORD })).status,
    ).toBe(200);

    const after = await signup('after@example.com');
    const added = await after.req('POST', '/api/sites', { domain: 'starting-over.com' });
    expect(added.status).toBe(201);
    expect(added.json.site.id).not.toBe(old);
    // The script already on the website names it by its domain, so its visits go to the new account.
    expect(getSite('starting-over.com')?.id).toBe(added.json.site.id);
    expect(await db.get('SELECT count(*) AS n FROM links WHERE site_id = ?', added.json.site.id)).toEqual({ n: 0 });
  });
});

describe('a live server with no email service', () => {
  test('nothing says "check your inbox", and an invite hands over its link instead', async () => {
    const was = config.isProd;
    (config as { isProd: boolean }).isProd = true;
    try {
      const c = new Client();
      expect((await c.req('GET', '/api/auth/me')).json.features.email).toBe(false);
      expect((await c.req('POST', '/api/auth/magic', { email: 'owner@example.com' })).json.code).toBe('no_email');
      expect((await c.req('POST', '/api/auth/forgot', { email: 'owner@example.com' })).json.code).toBe('no_email');

      // Signed up with a password, so never confirmed by email: inviting still works.
      const fresh = await signup('no-email-owner@example.com');
      const team = (await fresh.req('GET', '/api/auth/me')).json.teams[0].id;
      const inv = await fresh.req('POST', `/api/teams/${team}/invites`, {
        email: 'no-email-friend@example.com',
        role: 'viewer',
      });
      expect(inv.status).toBe(201);
      expect(inv.json.emailed).toBe(false);
      const token = new URL(inv.json.url).searchParams.get('invite')!;
      const friend = await signup('no-email-friend@example.com');
      expect((await friend.req('POST', '/api/auth/invite/accept', { token })).json.teamId).toBe(team);
    } finally {
      (config as { isProd: boolean }).isProd = was;
    }
  });
});
