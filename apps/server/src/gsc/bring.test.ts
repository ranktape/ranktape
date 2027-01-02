import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser, findUserByEmail, forgetTeams, teamsForUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, getSite, sitesForTeams } from '../db/app';
import { integrationFor } from '../revenue/integrations';
import { domainsFromProperties, landing } from './bring';
import { ONE_YES } from './gsc';

/** "Bring my sites from Google": one consent, and the person's Search Console sites arrive here connected. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const READ = 'https://www.googleapis.com/auth/webmasters.readonly';
const had = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET, fetch: globalThis.fetch };
beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
});
afterEach(() => {
  globalThis.fetch = had.fetch;
});
afterAll(() => {
  for (const [k, v] of [
    ['GOOGLE_CLIENT_ID', had.id],
    ['GOOGLE_CLIENT_SECRET', had.secret],
  ] as const)
    v === undefined ? delete process.env[k] : (process.env[k] = v);
});

/**
 * A stand-in for Google: the token, who the account is, and its Search Console list. Anything else isn't
 * there.
 */
function google(opts: {
  email: string;
  sub: string;
  scope: string;
  sites: Array<{ siteUrl: string; permissionLevel: string }>;
  refresh?: boolean;
  clicks?: Record<string, number>;
}) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token')
      return json({
        access_token: 'at-' + opts.sub,
        refresh_token: opts.refresh === false ? undefined : 'rt-' + opts.sub,
        scope: opts.scope,
        expires_in: 3600,
        token_type: 'Bearer',
      });
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo')
      return json({ sub: opts.sub, email: opts.email, email_verified: true, name: 'Asha Test' });
    if (url === 'https://www.googleapis.com/webmasters/v3/sites') return json({ siteEntry: opts.sites });
    const property = /\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(url)?.[1];
    const clicks = property ? opts.clicks?.[decodeURIComponent(property)] : undefined;
    if (clicks !== undefined) return json({ rows: [{ clicks, impressions: clicks * 20, ctr: 0.05, position: 8 }] });
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
  return asked;
}

const ask = (path: string, cookie = '') =>
  app.request(path, { redirect: 'manual', headers: { Cookie: cookie, Origin: config.appOrigin } });
/** Goes to Google and straight back with a code, as Google does after "Allow". */
async function allow(start: Response, cookie = '') {
  expect(start.status).toBe(302);
  const at = new URL(start.headers.get('location')!);
  const back = await ask(
    `/api/auth/google/callback?state=${encodeURIComponent(at.searchParams.get('state')!)}&code=from-google`,
    cookie,
  );
  expect(back.status).toBe(302);
  return { at, back: new URL(back.headers.get('location')!), cookie: back.headers.get('set-cookie') ?? '' };
}

describe('which Search Console entries become sites', () => {
  test('one site per domain, the whole-domain property first, owners first; folders, addresses and unverified entries never', () => {
    const got = domainsFromProperties([
      { siteUrl: 'https://www.shop.example.com/', permissionLevel: 'siteFullUser' },
      { siteUrl: 'sc-domain:shop.example.com', permissionLevel: 'siteFullUser' },
      { siteUrl: 'https://blog.example.com/posts/', permissionLevel: 'siteOwner' },
      { siteUrl: 'http://203.0.113.9/', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://mine.example.com/', permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:localhost', permissionLevel: 'siteOwner' },
    ]);
    expect(got).toEqual([
      { domain: 'mine.example.com', property: 'https://mine.example.com/' },
      { domain: 'shop.example.com', property: 'sc-domain:shop.example.com' },
    ]);
  });

  test('the landing address carries codes and counts only', () => {
    expect(landing(['a.example.com', 'b.example.com'], { taken: 1, proof: 0, other: 0 })).toBe(
      '/?site=a.example.com&view=seo&brought=2&taken=1',
    );
    expect(landing([], { taken: 0, proof: 2, other: 0 })).toBe('/?brought=0&proof=2');
  });
});

describe('bring my sites from Google', () => {
  test('signed in: one consent adds each site in their own time zone, connected to its own property, and skips one in another account', async () => {
    const owner = await createUser({ email: `bring-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', owner.id);
    forgetTeams();
    const other = await createUser({ email: `other-${stamp}@example.com`, password: 'a long test password' });
    await createSite({ domain: `theirs-${stamp}.example.com`, teamId: (await createTeam('Theirs', other.id)).id });
    const cookie = `rt_s=${await createSession(owner.id)}`;
    google({
      email: `bring-${stamp}@gmail.example.com`,
      sub: `g-${stamp}`,
      scope: `openid email profile ${READ}`,
      sites: [
        { siteUrl: `sc-domain:one-${stamp}.example.com`, permissionLevel: 'siteOwner' },
        { siteUrl: `https://two-${stamp}.example.com/`, permissionLevel: 'siteFullUser' },
        { siteUrl: `sc-domain:theirs-${stamp}.example.com`, permissionLevel: 'siteOwner' },
        { siteUrl: `https://never-${stamp}.example.com/`, permissionLevel: 'siteUnverifiedUser' },
      ],
    });
    const { at, back } = await allow(await ask('/api/auth/google/more?with=sites&tz=Asia/Kolkata', cookie), cookie);
    // The consent screen asks to read Search Console and nothing more, for the person already signed in.
    // Asked for everything once; what they leave ticked is theirs to choose, and reading alone still works
    // (as here).
    expect(at.searchParams.get('scope')!.split(' ')).toEqual(['openid', 'email', 'profile', ...ONE_YES]);
    expect([at.searchParams.get('login_hint'), at.searchParams.get('access_type')]).toEqual([owner.email, 'offline']);
    expect(back.search).toBe(`?site=one-${stamp}.example.com&view=seo&brought=2&taken=1`);
    const sites = sitesForTeams([team.id])
      .map((s) => [s.domain, s.timezone])
      .sort();
    expect(sites).toEqual([
      [`one-${stamp}.example.com`, 'Asia/Kolkata'],
      [`two-${stamp}.example.com`, 'Asia/Kolkata'],
    ]);
    const two = await integrationFor(getSite(`two-${stamp}.example.com`)!.id, 'gsc');
    expect([two?.has_secret, two?.config.property, two?.config.account]).toEqual([
      true,
      `https://two-${stamp}.example.com/`,
      `bring-${stamp}@gmail.example.com`,
    ]);
    // The site in someone else's account stays theirs.
    expect(getSite(`theirs-${stamp}.example.com`)!.team_id).not.toBe(team.id);
    // Signing in with another Google account never signed them in as someone else.
    expect(await findUserByEmail(`bring-${stamp}@gmail.example.com`)).toBeNull();
  });

  test('new to RankTape: "Continue with Google" with sites signs them up and lands on their first site', async () => {
    const email = `new-${stamp}@gmail.example.com`;
    google({
      email,
      sub: `n-${stamp}`,
      scope: `openid email profile ${READ}`,
      sites: [{ siteUrl: `sc-domain:fresh-${stamp}.example.com`, permissionLevel: 'siteOwner' }],
    });
    const { at, back, cookie } = await allow(await ask('/api/auth/google?with=sites&tz=Europe/Berlin'));
    expect(at.searchParams.get('scope')).toContain(ONE_YES.join(' '));
    expect(cookie).toContain('rt_s=');
    expect(back.search).toBe(`?site=fresh-${stamp}.example.com&view=seo&brought=1`);
    const user = (await findUserByEmail(email))!;
    const [team] = await teamsForUser(user.id);
    expect(sitesForTeams([team!.id]).map((s) => [s.domain, s.timezone])).toEqual([
      [`fresh-${stamp}.example.com`, 'Europe/Berlin'],
    ]);
  });

  test('unticking Search Console at Google still signs them in, and adds nothing', async () => {
    const email = `untick-${stamp}@gmail.example.com`;
    google({
      email,
      sub: `u-${stamp}`,
      scope: 'openid email profile',
      sites: [{ siteUrl: `sc-domain:no-${stamp}.example.com`, permissionLevel: 'siteOwner' }],
    });
    const { back, cookie } = await allow(await ask('/api/auth/google?with=sites'));
    expect(cookie).toContain('rt_s=');
    expect(back.search).toBe('?brought=permission');
    expect(getSite(`no-${stamp}.example.com`)).toBeUndefined();
  });

  test('the answer only counts for the person who asked: another browser or nobody gets nothing', async () => {
    const owner = await createUser({ email: `asker-${stamp}@example.com`, password: 'a long test password' });
    await createTeam('Test', owner.id);
    const stranger = await createUser({ email: `stranger-${stamp}@example.com`, password: 'a long test password' });
    await createTeam('Stranger', stranger.id);
    google({
      email: `asker-${stamp}@gmail.example.com`,
      sub: `a-${stamp}`,
      scope: `openid email profile ${READ}`,
      sites: [{ siteUrl: `sc-domain:stolen-${stamp}.example.com`, permissionLevel: 'siteOwner' }],
    });
    const start = await ask('/api/auth/google/more?with=sites', `rt_s=${await createSession(owner.id)}`);
    const { back } = await allow(start, `rt_s=${await createSession(stranger.id)}`);
    expect(back.search).toBe('?brought=forbidden');
    expect(getSite(`stolen-${stamp}.example.com`)).toBeUndefined();
    expect((await ask('/api/auth/google/more?with=sites')).status).toBe(401);
  });

  test('an unknown extra asks Google for nothing more than a sign-in', async () => {
    const r = await ask('/api/auth/google?with=everything');
    expect(new URL(r.headers.get('location')!).searchParams.get('scope')).toBe('openid email profile');
    const signedIn = `rt_s=${await createSession((await createUser({ email: `x-${stamp}@example.com`, password: 'a long test password' })).id)}`;
    expect((await ask('/api/auth/google/more?with=everything', signedIn)).status).toBe(404);
  });
});
