import { afterEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createSession, createTeam, createUser, removeMember, setRole } from '../auth/accounts';
import { config } from '../config';
import { createSite, db, updateSite, type Site } from '../db/app';
import { setDemoDomain } from '../proxy/proxy';
import type { Period } from '../api/period';
import { LENS_TTL_MS, lensReads, lensSite, lensToken, lensUrl, readLensToken } from './lens';
import { readViewToken, viewToken, type PageFilters } from './watch';

/**
 * The Owner Lens's two doors: the button that makes a short-lived link (signed in, members and up), and the
 * reads the customer's page makes with it (the token is the only key). Real accounts and sites in the test
 * database; the ClickHouse readers are stand-ins (tests never reach a real ClickHouse), which also lets each
 * test see exactly what was asked for, and that nothing was asked for at all when the token was refused.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '', lensJs: '/*lens*/' });
const stamp = Date.now().toString(36);
let n = 0;

async function workspace(tag = 'lens') {
  const i = ++n;
  const owner = await createUser({ email: `${tag}-${i}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Lens test', owner.id);
  const site = await createSite({ domain: `${tag}-${i}-${stamp}.example.com`, teamId: team.id });
  const person = async (role: 'admin' | 'member' | 'viewer') => {
    const u = await createUser({ email: `${tag}-${i}-${role}-${stamp}@example.com`, password: 'a long test password' });
    await db.run(
      'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      team.id,
      u.id,
      role,
      Date.now(),
    );
    return { user: u, cookie: `rt_s=${await createSession(u.id)}` };
  };
  return { owner, team, site, cookie: `rt_s=${await createSession(owner.id)}`, person };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers: { Origin: config.appOrigin, ...headers } });

/** Stand-in readers that write down every question. */
type Asked = { what: string; site: string; path: string; period: string; f?: PageFilters };
function standIns() {
  const asked: Asked[] = [];
  const note = (what: string) => (site: Site, p: Period, path: string, f?: PageFilters) =>
    void asked.push({ what, site: site.id, path, period: p.key, f });
  const saved = { ...lensReads };
  Object.assign(lensReads, {
    clicks: async (...a: [Site, Period, string, PageFilters]) => {
      note('clicks')(...a);
      return [
        {
          s: 'a#buy',
          l: 'Start free',
          i: 1,
          clicks: 41,
          people: 30,
          rage: 5,
          dead: 0,
          ex: 500,
          ey: 500,
          px: 400,
          py: 120,
        },
        { s: 'p.note', l: '', i: 0, clicks: 0, people: 0, rage: 0, dead: 0, ex: 0, ey: 0, px: 0, py: 0 },
      ];
    },
    reach: async (...a: [Site, Period, string, PageFilters]) => (
      note('reach')(...a),
      [100, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10]
    ),
    leave: async (...a: [Site, Period, string, PageFilters]) => (
      note('leave')(...a),
      { views: 120, exits: 48, left: [0, 0, 20, 10, 5, 5, 3, 2, 1, 1, 1] }
    ),
    came: async (...a: [Site, Period, string]) => (
      note('came')(...a),
      [
        { kind: 'search', name: 'Google', people: 41 },
        { kind: 'ai', name: 'ChatGPT', people: 9 },
      ]
    ),
    sales: async (...a: [Site, Period, string]) => (
      note('sales')(...a),
      { name: a[2], visitors: 88, pageviews: 120, revenue: 240, customers: 3, conversion_rate: 3.4 }
    ),
    searches: async (...a: [Site, Period, string]) => (
      note('searches')(...a),
      {
        from: '2026-12-01',
        to: '2026-12-19',
        rows: [{ query: 'invoice template', clicks: 12, impressions: 300 }],
        aiClicks: 6,
      }
    ),
  });
  return { asked, restore: () => Object.assign(lensReads, saved) };
}
let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('a lens token', () => {
  test('reads back as the site and person it was made for, until it ends', () => {
    const now = Date.UTC(2026, 11, 22, 12);
    const { token, expiresAt } = lensToken('site1', 'user1', now);
    expect(expiresAt).toBe(now + LENS_TTL_MS);
    expect(LENS_TTL_MS).toBeLessThanOrEqual(15 * 60_000);
    expect(readLensToken(token, now)).toEqual({ siteId: 'site1', userId: 'user1', expiresAt });
    expect(readLensToken(token, expiresAt - 1)?.siteId).toBe('site1');
    expect(readLensToken(token, expiresAt)).toBeNull();
    expect(readLensToken(token, expiresAt + 365 * 86_400_000)).toBeNull();
  });

  test('a changed site, person, end or signature is refused', () => {
    const now = Date.now();
    const { token } = lensToken('site1', 'user1', now);
    const [site, user, end, sig] = token.split('.') as [string, string, string, string];
    const later = (parseInt(end, 36) + 86_400).toString(36);
    // Always another character: one signature in 16 already ends in 0, and "changing" it to 0 changed
    // nothing.
    const forged = `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`;
    for (const bad of [
      `site2.${user}.${end}.${sig}`,
      `${site}.user2.${end}.${sig}`,
      `${site}.${user}.${later}.${sig}`,
      `${site}.${user}.${end}.${forged}`,
      `${site}.${user}.${end}`,
      `${token}.x`,
      '',
      'x'.repeat(300),
    ]) {
      expect(readLensToken(bad, now)).toBeNull();
    }
  });

  test('a lens token is not a click-map token, and a click-map token is not a lens token', async () => {
    const w = await workspace('kinds');
    const lens = lensToken(w.site.id, w.owner.id).token;
    const view = viewToken(w.site);
    expect(readViewToken(lens)).toBeNull();
    expect(readLensToken(view)).toBeNull();
    expect(await lensSite(view)).toBeNull();
  });

  test('is checked again at every read: another site, a viewer, someone who left, a removed site are all refused', async () => {
    const a = await workspace('who');
    const b = await workspace('who');
    const member = await a.person('member');
    const viewer = await a.person('viewer');
    expect((await lensSite(lensToken(a.site.id, a.owner.id).token))?.id).toBe(a.site.id);
    expect((await lensSite(lensToken(a.site.id, member.user.id).token))?.id).toBe(a.site.id);
    expect(await lensSite(lensToken(a.site.id, a.owner.id).token, b.site.id)).toBeNull();
    expect(await lensSite(lensToken(a.site.id, b.owner.id).token)).toBeNull();
    expect(await lensSite(lensToken(a.site.id, viewer.user.id).token)).toBeNull();
    const theirs = lensToken(a.site.id, member.user.id).token;
    await setRole(a.team.id, member.user.id, 'viewer');
    expect(await lensSite(theirs)).toBeNull();
    await setRole(a.team.id, member.user.id, 'member');
    expect((await lensSite(theirs))?.id).toBe(a.site.id);
    await removeMember(a.team.id, member.user.id);
    expect(await lensSite(theirs)).toBeNull();
    const loose = await workspace('who');
    const looseToken = lensToken(loose.site.id, loose.owner.id).token;
    await updateSite(loose.site.id, { team_id: null });
    expect(await lensSite(looseToken)).toBeNull();
  });
});

describe('the lens reads (/api/lens/:token)', () => {
  test('a good token gets this page, these dates and this kind of screen, of its own site only', async () => {
    const s = standIns();
    restore = s.restore;
    const w = await workspace('read');
    const { token } = lensToken(w.site.id, w.owner.id);
    const r = await get(`/api/lens/${token}?path=/pricing/&period=7d&device=mobile`);
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = (await r.json()) as Record<string, any>;
    expect(s.asked.map((a) => a.what).sort()).toEqual(['came', 'clicks', 'leave', 'reach', 'sales', 'searches']);
    for (const a of s.asked) expect([a.site, a.path, a.period]).toEqual([w.site.id, '/pricing', '7d']);
    for (const a of s.asked.filter((x) => ['clicks', 'reach', 'leave'].includes(x.what)))
      expect(a.f).toEqual({ device: 'mobile' });
    expect(body).toMatchObject({
      path: '/pricing',
      device: 'mobile',
      currency: w.site.currency,
      views: 120,
      exits: 48,
      reached: [100, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10],
      left: [0, 0, 20, 10, 5, 5, 3, 2, 1, 1, 1],
    });
    expect(body.period.key).toBe('7d');
    expect(body.clicks).toEqual([
      { s: 'a#buy', l: 'Start free', clicks: 41, rage: 5, dead: 0, ex: 500, ey: 500, px: 400, py: 120 },
    ]);
    expect(body.came).toEqual([
      { kind: 'search', name: 'Google', people: 41 },
      { kind: 'ai', name: 'ChatGPT', people: 9 },
    ]);
    expect(body.searches).toEqual({
      from: '2026-12-01',
      to: '2026-12-19',
      rows: [{ query: 'invoice template', clicks: 12, impressions: 300 }],
      aiClicks: 6,
    });
    expect(body.sales).toEqual({ people: 88, buyers: 3, revenue: 240 });
    expect(JSON.stringify(body)).not.toMatch(/visitor_id|session|"people":30/);
  });

  test("dates it doesn't know are 30 days, a screen it doesn't know is a computer, an odd address is the home page", async () => {
    const s = standIns();
    restore = s.restore;
    const w = await workspace('odd');
    const { token } = lensToken(w.site.id, w.owner.id);
    expect((await get(`/api/lens/${token}?path=//evil.example/x&period=all&device=tv`)).status).toBe(200);
    for (const a of s.asked) expect([a.path, a.period]).toEqual(['/', '30d']);
    expect(s.asked.find((a) => a.what === 'clicks')?.f).toEqual({ device: 'desktop' });
  });

  test('without a good token there is nothing, and nothing is even asked of the database', async () => {
    const s = standIns();
    restore = s.restore;
    const w = await workspace('refuse');
    const viewer = await w.person('viewer');
    const now = Date.now();
    const ended = lensToken(w.site.id, w.owner.id, now - LENS_TTL_MS - 1000).token;
    const forged = `${w.site.id}.${w.owner.id}.${Math.floor(now / 1000 + 600).toString(36)}.${'0'.repeat(32)}`;
    const answers = new Set<string>();
    for (const bad of [ended, forged, lensToken(w.site.id, viewer.user.id).token, viewToken(w.site), 'x1y2z3']) {
      const r = await get(`/api/lens/${encodeURIComponent(bad)}?path=/`);
      expect(r.status).toBe(403);
      answers.add(await r.text());
    }
    expect(answers.size).toBe(1);
    expect(s.asked).toEqual([]);
  });

  test("on a customer's own tracking address: the lens file is there, and it reads only that address's own site", async () => {
    const s = standIns();
    restore = s.restore;
    const a = await workspace('own');
    const b = await workspace('own');
    const host = `data.${b.site.domain}`;
    await setDemoDomain(b.site.id, host, 'abc123', 0);
    const req = (path: string) => app.fetch(new Request(`http://${host}${path}`, { headers: { host } }));
    const js = await req('/abc123/l.js');
    expect([js.status, await js.text()]).toEqual([200, '/*lens*/']);
    const forA = lensToken(a.site.id, a.owner.id).token;
    expect((await req(`/abc123/l?t=${forA}&path=/`)).status).toBe(403);
    expect(s.asked).toEqual([]);
    const forB = lensToken(b.site.id, b.owner.id).token;
    const ok = await req(`/abc123/l?t=${forB}&path=/pricing`);
    expect(ok.status).toBe(200);
    expect(new Set(s.asked.map((x) => x.site))).toEqual(new Set([b.site.id]));
  });

  test('the lens file is served next to the tracker', async () => {
    const r = await get('/js/lens.js');
    expect([r.status, await r.text()]).toEqual([200, '/*lens*/']);
    expect(r.headers.get('content-type')).toContain('javascript');
  });
});

describe('"Open on your site" (/watch/lens)', () => {
  test('a member or more gets a link to this page on the real site, for themself, ending in a few minutes', async () => {
    const w = await workspace('open');
    const member = await w.person('member');
    for (const who of [
      { cookie: w.cookie, id: w.owner.id },
      { cookie: member.cookie, id: member.user.id },
    ]) {
      const before = Date.now();
      const r = await get(`/api/sites/${w.site.id}/watch/lens?path=/pricing&period=7d`, { Cookie: who.cookie });
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-store');
      const { url, expiresAt } = (await r.json()) as { url: string; expiresAt: number };
      const u = new URL(url);
      expect(`${u.origin}${u.pathname}`).toBe(`https://${w.site.domain}/pricing`);
      const hash = /^#rt-lens=([\w.-]+)&rt-p=7d$/.exec(u.hash);
      expect(hash).not.toBeNull();
      expect(readLensToken(hash![1]!)).toEqual({ siteId: w.site.id, userId: who.id, expiresAt });
      expect(expiresAt).toBeGreaterThan(before);
      expect(expiresAt).toBeLessThanOrEqual(before + LENS_TTL_MS + 1000);
    }
  });

  test('a viewer, a stranger, a share link and an API key get no link', async () => {
    const w = await workspace('nolink');
    const viewer = await w.person('viewer');
    await updateSite(w.site.id, { share_token: `share-${stamp}` });
    const { key } = await createApiKey(w.team.id, 'lens test', 'write', w.owner.id);
    const at = `/api/sites/${w.site.id}/watch/lens?path=/`;
    expect((await get(at, { Cookie: viewer.cookie })).status).toBe(403);
    expect((await get(at)).status).toBe(401);
    expect((await get(`${at}&share=share-${stamp}`)).status).toBe(401);
    expect((await get(at, { Authorization: `Bearer ${key}` })).status).toBe(403);
  });

  test('the link can only lead to the site itself', () => {
    const { token } = lensToken('site1', 'user1');
    // Browsers read "\" as "/" and drop tabs and line breaks, so the last four would otherwise name another
    // website.
    for (const path of [
      '//evil.example/x',
      'https://evil.example/',
      '',
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r\n/evil.example',
    ]) {
      expect(new URL(lensUrl('https://shop.example', path, token, '30d')).origin).toBe('https://shop.example');
    }
    expect(lensUrl('https://shop.example', '/a b', token, 'forever')).toBe(
      `https://shop.example/a%20b#rt-lens=${token}&rt-p=30d`,
    );
  });
});
