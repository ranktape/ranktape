import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-private-'));

const { createSite, db, getSite, updateSite } = await import('../db/app');
const { createApp } = await import('../app');
const { config } = await import('../config');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { listAlerts, runAlerts } = await import('../alerts/alerts');
const { processHit } = await import('../ingest/collect');
const { usePushSender, b64u } = await import('../push/webpush');
const {
  checkPrivate,
  cleanPrivatePath,
  describePerson,
  forgetPrivate,
  notePrivateVisit,
  privateArea,
  privateNews,
  privatePeople,
} = await import('./private');

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));

const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const geo = (country: string, city = '', region = '') => ({ country, region, city, lat: 0, lon: 0, tz: '' });

let n = 0;
const made: string[] = [];
async function owner(tag: string) {
  const user = await createUser({
    email: `private-${tag}-${++n}-${Date.now()}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.push(user.id);
  const team = await createTeam(`Private ${tag}`, user.id);
  const site = await createSite({ domain: `private-${tag}-${n}.example`, teamId: team.id });
  const token = await createSession(user.id);
  const headers = { 'content-type': 'application/json', cookie: `rt_s=${token}`, origin: config.appOrigin };
  return { user, team, site, token, headers };
}
const watching = async (siteId: string, paths: string[]) =>
  updateSite(siteId, { settings: { ...getSite(siteId)!.settings, privatePaths: paths } });

afterEach(() => usePushSender());
afterAll(async () => {
  for (const id of made) {
    await db.run('DELETE FROM push_devices WHERE user_id = ?', id);
    await db.run('DELETE FROM memberships WHERE user_id = ?', id);
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
    await db.run('DELETE FROM users WHERE id = ?', id);
  }
});

describe('which addresses can be private', () => {
  test('a path or a whole link is made regular; the whole website and patterns are refused', () => {
    expect(cleanPrivatePath('/admin/')).toBe('/admin');
    expect(cleanPrivatePath('admin')).toBe('/admin');
    expect(cleanPrivatePath('  https://shop.example/Admin/Panel?tab=1#x ')).toBe('/Admin/Panel');
    expect(cleanPrivatePath('//admin//users/')).toBe('/admin/users');
    expect(cleanPrivatePath('/caf%C3%A9-staff')).toBe('/café-staff');
    for (const bad of [
      '/',
      '',
      '   ',
      'https://shop.example/',
      '/a b',
      '/admin*',
      '/' + 'x'.repeat(201),
      7,
      null,
      undefined,
      {},
    ])
      expect(cleanPrivatePath(bad)).toBeNull();
  });

  test('an address belongs to an area by whole parts, whatever its capitals or extra slashes', async () => {
    const { site } = await owner('match');
    const s = await watching(site.id, ['/admin', '/Staff/Rota']);
    expect(privateArea(s, '/admin')).toBe('/admin');
    expect(privateArea(s, '/admin/users/7')).toBe('/admin');
    expect(privateArea(s, '/ADMIN/Users')).toBe('/admin');
    expect(privateArea(s, '//admin//x')).toBe('/admin');
    expect(privateArea(s, '/staff/rota/today')).toBe('/Staff/Rota');
    expect(privateArea(s, '/administrators')).toBeNull();
    expect(privateArea(s, '/admin-tips')).toBeNull();
    expect(privateArea(s, '/staff')).toBeNull();
    expect(privateArea(s, '/')).toBeNull();
    // The list changing is seen at once.
    const later = await watching(site.id, ['/staff']);
    expect(privateArea(later, '/admin')).toBeNull();
    expect(privateArea(later, '/staff/rota')).toBe('/staff');
  });
});

describe('a visit inside a private area', () => {
  test('never becomes part of the website numbers: no visit, no visitor, no session', async () => {
    const { site } = await owner('hit');
    await watching(site.id, ['/admin']);
    const at = Date.UTC(2026, 10, 15, 9, 0, 0);
    const ctx = { ua: MAC, ip: '203.0.113.20', now: at, geo: geo('IN', 'Pune', 'Maharashtra') };
    const opened = await processHit(
      { s: site.domain, t: 'pageview', u: `https://${site.domain}/admin/users?id=7`, w: 1440 },
      ctx,
    );
    expect(opened.ok).toBe(false);
    if (opened.ok || opened.reason !== 'private') throw new Error('expected a private visit');
    expect(opened.visit).toMatchObject({ area: '/admin', path: '/admin/users', status: 0 });
    expect(opened.visit!.ua).toMatchObject({ browser: 'Chrome', device: 'desktop' });
    // What the tag sends after the page view (time on page, clicks, events) is dropped whole.
    for (const t of ['engagement', 'event', 'ping', 'clicks', 'identify'] as const) {
      const r = await processHit({ s: site.domain, t, n: 'Saved', u: `https://${site.domain}/admin/users` }, ctx);
      expect(r).toMatchObject({ ok: false, reason: 'private' });
      expect((r as { visit?: unknown }).visit).toBeUndefined();
    }
    // The page says it answered "not found": the person was turned away.
    const refused = await processHit(
      { s: site.domain, t: 'pageview', u: `https://${site.domain}/Admin`, st: 404 },
      ctx,
    );
    expect((refused as { visit?: { status: number } }).visit!.status).toBe(404);
    // The rest of the website is counted as before, and a search engine reading the area is still a read.
    expect(
      (await processHit({ s: site.domain, t: 'pageview', u: `https://${site.domain}/administrators` }, ctx)).ok,
    ).toBe(true);
    const google = await processHit(
      { s: site.domain, t: 'pageview', u: `https://${site.domain}/admin` },
      { ...ctx, ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
    );
    expect(google).toMatchObject({ ok: false, reason: 'bot' });
  });

  test('is remembered by place and device, the same person once, and never by their address', async () => {
    const { site } = await owner('people');
    const s = await watching(site.id, ['/admin']);
    const t0 = Date.UTC(2026, 10, 15, 9, 0, 0);
    const visit = (ip: string, ua: string, g: ReturnType<typeof geo>, now: number, status = 0, path = '/admin') => {
      const hit = { ok: false, ua, ip };
      void hit;
      return processHit(
        { s: s.domain, t: 'pageview', u: `https://${s.domain}${path}`, st: status || undefined },
        { ua, ip, now, geo: g },
      ).then((r) => {
        if (r.ok || r.reason !== 'private' || !r.visit) throw new Error('expected a private visit');
        return notePrivateVisit(r.visit);
      });
    };
    await visit('203.0.113.20', MAC, geo('IN', 'Pune', 'Maharashtra'), t0);
    await visit('203.0.113.20', MAC, geo('IN', 'Pune', 'Maharashtra'), t0 + 60_000, 0, '/admin/users');
    // The same kind of device in the same place on another network: another person, but not "someone new".
    await visit('203.0.113.99', MAC, geo('IN', 'Mumbai', 'Maharashtra'), t0 + 120_000);
    // A phone, then another country: each is new.
    await visit('203.0.113.20', IPHONE, geo('IN', 'Pune', 'Maharashtra'), t0 + 180_000);
    await visit('198.51.100.5', MAC, geo('RU', 'Moscow', 'Moscow'), t0 + 240_000, 404);

    const people = await privatePeople(s.id, t0 + 300_000);
    expect(people.length).toBe(4);
    expect(people.map((p) => [p.country, p.city, p.device, p.visits, p.opened, p.fresh])).toEqual([
      ['RU', 'Moscow', 'desktop', 1, 0, 1],
      ['IN', 'Pune', 'mobile', 1, 1, 1],
      ['IN', 'Mumbai', 'desktop', 1, 1, 0],
      ['IN', 'Pune', 'desktop', 2, 2, 1],
    ]);
    expect(people[3]!.last_path).toBe('/admin/users');
    const kept = JSON.stringify(await db.all('SELECT * FROM private_people WHERE site_id = ?', s.id));
    for (const ip of ['203.0.113.20', '203.0.113.99', '198.51.100.5']) expect(kept).not.toContain(ip);
    expect(describePerson(people[0]!)).toBe('Chrome on macOS, a computer in Moscow, Russia');

    // After a restart nothing is forgotten: the same place and device is still not new.
    forgetPrivate();
    await visit('203.0.113.77', MAC, geo('IN', 'Nashik', 'Maharashtra'), t0 + 400_000);
    expect((await privatePeople(s.id, t0 + 500_000))[0]).toMatchObject({ city: 'Nashik', fresh: 0 });
  });

  test('the owner is told once about each new one, and again if someone turned away later gets in', async () => {
    const { site } = await owner('news');
    const s = await watching(site.id, ['/backoffice']);
    const t0 = Date.UTC(2026, 10, 15, 9, 0, 0);
    const base = {
      site: s,
      area: '/backoffice',
      path: '/backoffice',
      ua: { browser: 'Firefox', os: 'Windows', device: 'desktop' } as never,
      now: t0,
    };
    await notePrivateVisit({ ...base, ip: '198.51.100.9', geo: geo('BR', 'Recife'), status: 403 });
    const first = await privateNews(s);
    expect(first.map((m) => m.title)).toEqual(['Someone was turned away from /backoffice']);
    expect(first[0]!.text).toContain('Firefox on Windows, a computer in Recife, Brazil');
    expect(await privateNews(s)).toEqual([]);
    // Turned away again: nothing new to say.
    await notePrivateVisit({ ...base, ip: '198.51.100.9', geo: geo('BR', 'Recife'), status: 403, now: t0 + 1000 });
    expect(await privateNews(s)).toEqual([]);
    // Now the page opens for them.
    await notePrivateVisit({ ...base, ip: '198.51.100.9', geo: geo('BR', 'Recife'), status: 0, now: t0 + 2000 });
    const second = await privateNews(s);
    expect(second.map((m) => m.title)).toEqual(['Someone new opened /backoffice']);
    expect(second[0]!.data).toMatchObject({ area: '/backoffice', opened: true, country: 'BR' });
    expect(await privateNews(s)).toEqual([]);
  });
});

describe('what a stranger gets', () => {
  /** A made-up website: each address answers what the test says. Anything else is "not found". */
  const web = (pages: Record<string, { status?: number; text?: string; headers?: Record<string, string> }>) => {
    const asked: Array<{ url: string; ua: string }> = [];
    const fetcher: Fetcher = async (url, o = {}) => {
      asked.push({ url, ua: o.headers?.['User-Agent'] ?? '' });
      const p = pages[url.replace(/^https?:\/\/[^/]+/, '')];
      return {
        status: p ? (p.status ?? 200) : 404,
        url,
        headers: new Headers(p?.headers ?? {}),
        text: p?.text ?? '',
        ms: 1,
        redirected: false,
      };
    };
    return { fetcher, asked };
  };
  const line = (c: { findings: Array<{ id: string; state: string; line: string }> }, id: string) =>
    c.findings.find((f) => f.id === id);

  test('hidden, locked, a sign-in, or open: said from what came back, as a browser with no sign-in', async () => {
    const { site } = await owner('door');
    const hidden = web({});
    const a = await checkPrivate(site, '/admin', hidden.fetcher);
    expect(a.door).toBe('hidden');
    expect(line(a, 'door')).toMatchObject({ state: 'good', line: 'A stranger is told there is nothing here.' });
    expect(hidden.asked[0]).toMatchObject({ url: `https://${site.domain}/admin` });
    expect(hidden.asked[0]!.ua).toContain('Chrome/');
    // A page that can't open can't be listed in search: nothing is said about that.
    expect(line(a, 'search')).toBeUndefined();

    expect((await checkPrivate(site, '/admin', web({ '/admin': { status: 403 } }).fetcher)).door).toBe('locked');
    const sent = await checkPrivate(
      site,
      '/admin',
      web({ '/admin': { status: 302, headers: { location: '/login?next=/admin' } } }).fetcher,
    );
    expect(sent.door).toBe('sign-in');
    expect(line(sent, 'door')!.line).toBe('A stranger is sent to /login.');

    const form = await checkPrivate(
      site,
      '/admin',
      web({ '/admin': { text: '<html><form><input type="password" name="p"></form></html>' } }).fetcher,
    );
    expect(form.door).toBe('sign-in');
    expect(line(form, 'search')).toMatchObject({ state: 'bad' });

    const open = await checkPrivate(
      site,
      '/admin',
      web({
        '/admin': { text: '<html><h1>All customers</h1></html>', headers: { 'x-robots-tag': 'noindex, nofollow' } },
      }).fetcher,
    );
    expect(open.door).toBe('open');
    expect(line(open, 'door')).toMatchObject({ state: 'bad', line: 'A stranger gets a page here.' });
    expect(line(open, 'search')).toMatchObject({ state: 'good' });
    const meta = await checkPrivate(
      site,
      '/admin',
      web({
        '/admin': { text: '<html><head><meta charset="utf-8"><META NAME="robots" CONTENT="NOINDEX"></head></html>' },
      }).fetcher,
    );
    expect(line(meta, 'search')).toMatchObject({ state: 'good' });
  });

  test('a hop that only tidies the address is followed; no answer is "unknown", never a guess', async () => {
    const { site } = await owner('hop');
    const tidy = web({
      '/admin': { status: 301, headers: { location: `https://www.${site.domain}/admin/` } },
      '/admin/': { status: 401 },
    });
    expect((await checkPrivate(site, '/admin', tidy.fetcher)).door).toBe('locked');
    const down: Fetcher = async (url) => ({
      status: 0,
      url,
      headers: new Headers(),
      text: '',
      ms: 1,
      redirected: false,
      error: 'timed out',
    });
    const none = await checkPrivate(site, '/admin', down);
    expect(none.door).toBe('unknown');
    expect(none.findings.every((f) => f.state === 'unknown')).toBe(true);
    const odd = await checkPrivate(site, '/admin', web({ '/admin': { status: 503 } }).fetcher);
    expect(odd.door).toBe('unknown');
    expect(line(odd, 'door')!.line).toContain('503');
  });

  test('robots.txt or the sitemap naming the address gives it away', async () => {
    const { site } = await owner('leak');
    const base = `https://${site.domain}`;
    const leaky = web({
      '/robots.txt': {
        text: `User-agent: *\nDisallow: /cart\nDisallow: /Admin/\nSitemap: ${base}/maps/index.xml\nSitemap: https://elsewhere.example/sitemap.xml`,
      },
      '/maps/index.xml': {
        text: `<sitemapindex><sitemap><loc>${base}/maps/pages.xml</loc></sitemap><sitemap><loc>https://elsewhere.example/x.xml</loc></sitemap></sitemapindex>`,
      },
      '/maps/pages.xml': {
        text: `<urlset><url><loc>${base}/pricing</loc></url><url><loc>${base}/admin/reports</loc></url></urlset>`,
      },
    });
    const c = await checkPrivate(site, '/admin', leaky.fetcher);
    expect(line(c, 'robots')).toMatchObject({ state: 'bad' });
    expect(line(c, 'sitemap')).toMatchObject({ state: 'bad', line: 'Your sitemap lists it.' });
    // Only the website's own files are opened, whatever its robots.txt points to.
    expect(leaky.asked.some((x) => x.url.includes('elsewhere.example'))).toBe(false);

    const clean = web({
      '/robots.txt': { text: 'User-agent: *\nDisallow: /cart\nDisallow: /administrators\nDisallow: /a' },
      '/sitemap.xml': {
        text: `<urlset><url><loc>${base}/pricing</loc></url><url><loc>${base}/administrators</loc></url></urlset>`,
      },
    });
    const ok = await checkPrivate(site, '/admin', clean.fetcher);
    expect(line(ok, 'robots')).toMatchObject({ state: 'good' });
    expect(line(ok, 'sitemap')).toMatchObject({ state: 'good' });
    const bare = await checkPrivate(site, '/admin', web({}).fetcher);
    expect(line(bare, 'robots')).toMatchObject({ state: 'good', line: 'There is no robots.txt to name it.' });
    expect(line(bare, 'sitemap')).toMatchObject({ state: 'unknown' });
  });
});

describe('the list of private areas', () => {
  test('only a signed-in person adds or removes one; a key can look and can try an address from outside', async () => {
    const o = await owner('routes');
    const base = `/api/sites/${o.site.domain}/private`;
    const { key } = await createApiKey(o.team.id, 'My AI', 'write', o.user.id);
    const asKey = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
    const refused = await call(base, { method: 'POST', headers: asKey, body: JSON.stringify({ path: '/admin' }) });
    expect(refused.status).toBe(403);
    expect(getSite(o.site.id)!.settings.privatePaths ?? []).toEqual([]);
    expect(
      (
        await call(base, {
          method: 'POST',
          headers: { ...o.headers, origin: 'https://evil.example' },
          body: JSON.stringify({ path: '/admin' }),
        })
      ).status,
    ).toBe(403);
    for (const bad of ['/', '', '/a b', 7])
      expect(
        (await call(base, { method: 'POST', headers: o.headers, body: JSON.stringify({ path: bad }) })).status,
      ).toBe(400);

    const added = await call(base, {
      method: 'POST',
      headers: o.headers,
      body: JSON.stringify({ path: `https://${o.site.domain}/admin/users/` }),
    });
    expect(added.status).toBe(200);
    expect(getSite(o.site.id)!.settings.privatePaths).toEqual(['/admin/users']);
    // Already inside: said so. A wider area takes the narrower one's place.
    expect(
      (await call(base, { method: 'POST', headers: o.headers, body: JSON.stringify({ path: '/admin/users/7' }) }))
        .status,
    ).toBe(400);
    await call(base, { method: 'POST', headers: o.headers, body: JSON.stringify({ path: '/admin' }) });
    expect(getSite(o.site.id)!.settings.privatePaths).toEqual(['/admin']);
    // The alert that tells the owner is set up with the first area, once, to the person who added it.
    const alerts = (await listAlerts(o.site.id)).filter((a) => a.kind === 'private_page');
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.channels).toEqual([{ type: 'email', to: [o.user.email] }]);

    // The ordinary settings route can't touch the list.
    await call(`/api/sites/${o.site.domain}`, {
      method: 'PATCH',
      headers: asKey,
      body: JSON.stringify({ settings: { privatePaths: [], excludePaths: ['/x'] } }),
    });
    expect(getSite(o.site.id)!.settings).toMatchObject({ privatePaths: ['/admin'], excludePaths: ['/x'] });

    await notePrivateVisit({
      site: getSite(o.site.id)!,
      area: '/admin',
      path: '/admin',
      ip: '203.0.113.50',
      ua: { browser: 'Chrome', os: 'Mac OS', device: 'desktop' } as never,
      geo: geo('IN', 'Pune'),
      status: 0,
      now: Date.now(),
    });
    const seen = await call(base, { headers: asKey });
    expect(seen.status).toBe(200);
    const view = (await seen.json()) as {
      areas: Array<{ path: string; people: number; opened: number }>;
      people: Array<Record<string, unknown>>;
    };
    expect(view.areas).toMatchObject([{ path: '/admin', people: 1, opened: 1 }]);
    expect(view.people[0]).toMatchObject({
      who: 'Chrome on Mac OS, a computer in Pune, India',
      visits: 1,
      isNew: true,
    });
    expect(JSON.stringify(view)).not.toContain('203.0.113.50');

    expect(
      (await call(base, { method: 'DELETE', headers: asKey, body: JSON.stringify({ path: '/admin' }) })).status,
    ).toBe(403);
    const gone = await call(base, { method: 'DELETE', headers: o.headers, body: JSON.stringify({ path: '/admin' }) });
    expect(gone.status).toBe(200);
    expect(getSite(o.site.id)!.settings.privatePaths).toEqual([]);
    expect(await privatePeople(o.site.id)).toEqual([]);
    // Someone outside the workspace sees nothing at all.
    const other = await owner('outsider');
    expect((await call(base, { headers: other.headers })).status).toBe(404);
  });

  test('someone new in a private area reaches the owner on their phone', async () => {
    const o = await owner('alert');
    const base = `/api/sites/${o.site.domain}/private`;
    await call(base, { method: 'POST', headers: o.headers, body: JSON.stringify({ path: '/admin' }) });
    // The owner's phone has notifications on.
    const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const sub = {
      endpoint: `https://fcm.googleapis.com/fcm/send/private-${Date.now()}`,
      keys: {
        p256dh: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))),
        auth: b64u(crypto.getRandomValues(new Uint8Array(16))),
      },
    };
    expect(
      (await call('/api/push/devices', { method: 'POST', headers: o.headers, body: JSON.stringify(sub) })).status,
    ).toBe(200);
    const sent: Array<{ url: string; headers: Record<string, string> }> = [];
    usePushSender(async (url, _body, headers) => {
      sent.push({ url, headers });
      return 201;
    });
    await notePrivateVisit({
      site: getSite(o.site.id)!,
      area: '/admin',
      path: '/admin/users',
      ip: '198.51.100.77',
      ua: { browser: 'Chrome', os: 'Windows', device: 'desktop' } as never,
      geo: geo('NG', 'Lagos'),
      status: 0,
      now: Date.now(),
    });
    expect(await runAlerts(Date.now(), (a) => a.site_id === o.site.id && a.kind === 'private_page')).toBe(1);
    expect(sent.map((x) => x.url)).toEqual([sub.endpoint]);
    // Told at once, not held back for a quiet moment.
    expect(sent[0]!.headers.Urgency).toBe('high');
    const event = await db.get<{ title: string; body: string; delivered: string }>(
      'SELECT title, body, delivered FROM alert_events WHERE site_id = ? ORDER BY at DESC LIMIT 1',
      o.site.id,
    );
    expect(event!.title).toBe('Someone new opened /admin');
    expect(event!.body).toContain('Chrome on Windows, a computer in Lagos, Nigeria');
    expect(JSON.parse(event!.delivered)).toContain('device');
    // Said once.
    expect(await runAlerts(Date.now(), (a) => a.site_id === o.site.id && a.kind === 'private_page')).toBe(0);
  });
});
