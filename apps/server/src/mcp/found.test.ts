import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { aiCatalog, CARD_TYPE, CATALOG_TYPE, serverCard } from '@ranktape/shared/src/mcp-card';
import { config } from '../config';
import { createApp } from '../app';
import { askedForFile } from '../lib/address';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

describe('an AI app finds us by itself', () => {
  test('the domain says where the card is, and the card says where to connect', async () => {
    const list = await get('/.well-known/ai-catalog.json');
    expect([list.status, list.headers.get('content-type'), list.headers.get('access-control-allow-origin')]).toEqual([
      200,
      CATALOG_TYPE,
      '*',
    ]);
    const { entries } = (await list.json()) as ReturnType<typeof aiCatalog>;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.type).toBe(CARD_TYPE);
    const card = await get(new URL(entries[0]!.url).pathname, { accept: CARD_TYPE });
    expect([card.status, card.headers.get('content-type'), card.headers.get('cache-control')]).toEqual([
      200,
      CARD_TYPE,
      'public, max-age=3600',
    ]);
    const said = (await card.json()) as ReturnType<typeof serverCard>;
    expect(said.remotes[0]!.url).toBe(`${config.appUrl}/mcp`);
    // The standard's own limits.
    expect(said.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(said.description.length).toBeLessThanOrEqual(100);
    // A card never lists the tools: an app asks for those once it is let in.
    expect(Object.keys(said).sort()).toEqual([
      '$schema',
      'description',
      'icons',
      'name',
      'remotes',
      'title',
      'version',
      'websiteUrl',
    ]);
  });

  test('each skill is there, and its fingerprint is of the bytes that come', async () => {
    const list = (await (await get('/.well-known/agent-skills/index.json')).json()) as {
      skills: Array<{ name: string; description: string; url: string; digest: string; type: string }>;
    };
    expect(list.skills.map((s) => s.name).sort()).toEqual(['ranktape-page', 'ranktape-start', 'ranktape-week']);
    for (const s of list.skills) {
      const file = await get(new URL(s.url).pathname);
      expect([s.name, file.status, file.headers.get('content-type'), s.type]).toEqual([
        s.name,
        200,
        'text/markdown; charset=utf-8',
        'skill-md',
      ]);
      expect(
        `sha256:${createHash('sha256')
          .update(new Uint8Array(await file.arrayBuffer()))
          .digest('hex')}`,
      ).toBe(s.digest);
      expect(s.description.length).toBeGreaterThan(20);
    }
  });

  test('an app that has it already is told so, and gets nothing twice', async () => {
    for (const path of [
      '/mcp/server-card',
      '/.well-known/ai-catalog.json',
      '/.well-known/mcp.json',
      '/.well-known/agent-skills/index.json',
    ]) {
      const first = await get(path);
      const etag = first.headers.get('etag')!;
      const again = await get(path, { 'if-none-match': `"other", W/${etag}` });
      expect([path, first.status, again.status, await again.text()]).toEqual([path, 200, 304, '']);
    }
  });

  test("what isn't there is not there: a program never gets the dashboard's page for a file", async () => {
    for (const path of [
      '/.well-known/agent-card.json',
      '/.well-known/nothing',
      '/.well-known/agent-skills/other/SKILL.md',
      '/.well-known/agent-skills/..%2F..%2Fpackage.json/SKILL.md',
    ]) {
      const res = await get(path);
      expect([path, res.status, res.headers.get('content-type')?.startsWith('text/plain')]).toEqual([path, 404, true]);
    }
    // Where a password manager sends somebody who wants a new password, and where a hole is reported.
    const to = async (path: string) => {
      const r = await get(path);
      return [r.status, r.headers.get('location')];
    };
    expect(await to('/.well-known/change-password')).toEqual([302, '/?view=settings&tab=account']);
    expect(await to('/.well-known/security.txt')).toEqual([302, 'https://ranktape.com/.well-known/security.txt']);
    for (const path of ['/openapi.json', '/sitemap.xml', '/.env', '/.git/config', '/wp-login.php', '/a/b.yaml'])
      expect([path, askedForFile(path)]).toEqual([path, true]);
    // The app's own addresses, a share or a client's report among them, are pages.
    for (const path of ['/', '/login', '/share/shop.zip', '/r/a.b', '/admin/people', '/signup'])
      expect([path, askedForFile(path)]).toEqual([path, false]);
  });
});
