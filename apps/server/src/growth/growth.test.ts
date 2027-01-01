import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-growth-'));

const { parseRobots, isAllowed } = await import('./robots');
const { isPrivateAddress } = await import('./safe-fetch');
const { createSite, db } = await import('../db/app');
const indexnow = await import('./indexnow');

describe('robots.txt', () => {
  const robots = parseRobots(`
User-agent: *
Disallow: /admin
Allow: /

User-agent: GPTBot
User-agent: CCBot
Disallow: /

User-agent: OAI-SearchBot
Disallow: /
Allow: /blog

Sitemap: https://example.com/sitemap.xml
`);
  test('falls back to * group', () => {
    expect(isAllowed(robots, 'Googlebot', '/')).toBe(true);
    expect(isAllowed(robots, 'Googlebot', '/admin/users')).toBe(false);
  });
  test('specific groups, including multi-agent groups', () => {
    expect(isAllowed(robots, 'GPTBot', '/')).toBe(false);
    expect(isAllowed(robots, 'CCBot', '/anything')).toBe(false);
  });
  test('longest match wins', () => {
    expect(isAllowed(robots, 'OAI-SearchBot', '/')).toBe(false);
    expect(isAllowed(robots, 'OAI-SearchBot', '/blog/post')).toBe(true);
  });
  test('sitemaps and empty files', () => {
    expect(robots.sitemaps).toEqual(['https://example.com/sitemap.xml']);
    expect(isAllowed(parseRobots(''), 'Bingbot', '/')).toBe(true);
    expect(isAllowed(parseRobots('User-agent: *\nDisallow:'), 'Bingbot', '/')).toBe(true);
  });
});

describe('private address guard (SSRF)', () => {
  test('blocks internal ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '192.168.0.10',
      '172.20.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });
  test('allows public addresses', () => {
    for (const ip of ['8.8.8.8', '104.16.1.1', '2606:4700::6810:1']) expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe('IndexNow', async () => {
  const site = await createSite({ domain: 'shop.example' });
  await db.run('INSERT INTO indexnow (site_id, key) VALUES (?, ?)', site.id, 'testkey123');

  test('discovers only public pages on the site domain', async () => {
    await indexnow.discover(site, new URL('https://shop.example/pricing'));
    await indexnow.discover(site, new URL('https://www.shop.example/blog/post/?utm_source=x'));
    await indexnow.discover(site, new URL('https://shop.example/checkout'));
    await indexnow.discover(site, new URL('https://shop.example/account/settings'));
    await indexnow.discover(site, new URL('https://localhost:3000/new-page'));
    await indexnow.discover(site, new URL('https://shop.example/pricing'));
    const s = await indexnow.status(site);
    expect(s.knownPages).toBe(2);
    expect(s.recent.map((r) => r.path).sort()).toEqual(['/blog/post', '/pricing']);
  });

  test('the minute loop asks only about verified sites with new pages waiting', async () => {
    expect(await indexnow.sitesWithPending()).not.toContain(site.id);
    await db.run('UPDATE indexnow SET verified_at = ? WHERE site_id = ?', Date.now(), site.id);
    expect(await indexnow.sitesWithPending()).toContain(site.id);
    await db.run('UPDATE indexnow SET verified_at = NULL WHERE site_id = ?', site.id);
  });

  test('nothing is sent until the key is verified', async () => {
    let calls = 0;
    const n = await indexnow.submitPending(site, (async () => {
      calls++;
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch);
    expect(n).toBe(0);
    expect(calls).toBe(0);
  });

  test('submits pending URLs once verified, then marks them done', async () => {
    await db.run('UPDATE indexnow SET verified_at = ? WHERE site_id = ?', Date.now(), site.id);
    let body: { host: string; key: string; urlList: string[] } | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    expect(await indexnow.submitPending(site, fake)).toBe(2);
    expect(body!.host).toBe('shop.example');
    expect(body!.key).toBe('testkey123');
    expect(body!.urlList.sort()).toEqual(['https://shop.example/blog/post', 'https://shop.example/pricing']);
    expect((await indexnow.status(site)).pending).toBe(0);
    expect(await indexnow.submitPending(site, fake)).toBe(0);
  });

  test('a rejected key un-verifies the site', async () => {
    await indexnow.resubmitAll(site);
    const n = await indexnow.submitPending(
      site,
      (async () => new Response(null, { status: 403 })) as unknown as typeof fetch,
    );
    expect(n).toBe(0);
    expect((await indexnow.status(site)).verified).toBe(false);
  });
});
