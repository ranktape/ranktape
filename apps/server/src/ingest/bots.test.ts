import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-bots-'));

const { createSite, getSite } = await import('../db/app');
const { handleBeacon, noteRender, sink, useList, listUrls, verifyBot } = await import('./bots');
const { subscribe } = await import('../live/live');

type Row = Awaited<ReturnType<typeof handleBeacon>>;
const rows: Row[] = [];
sink.push = (row) => void rows.push(row);

const CHATGPT =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const beacon = (over: Record<string, unknown> = {}) => ({
  s: 'reads.test',
  u: 'https://reads.test/pricing/',
  a: CHATGPT,
  i: '203.0.113.9',
  c: 200,
  ...over,
});

beforeAll(async () => {
  await createSite({ domain: 'reads.test', timezone: 'UTC' });
  for (const url of listUrls({ name: 'ChatGPT-User', org: 'OpenAI' }) ?? []) useList(url, ['23.98.142.176/28']);
});

describe("reads reported by the site's own server", () => {
  test('a read by an AI app is kept, with the page cleaned up', async () => {
    const row = await handleBeacon(beacon({ i: '23.98.142.180' }));
    expect(row?.org).toBe('OpenAI');
    expect(row?.path).toBe('/pricing');
    expect(row?.via).toBe('edge');
    expect(row?.verified).toBe(1);
    expect(rows.at(-1)).toEqual(row);
  });

  test('someone only claiming to be ChatGPT is marked as likely fake', async () => {
    expect((await handleBeacon(beacon({ i: '203.0.113.9' })))?.verified).toBe(2);
    expect(await verifyBot({ name: 'ChatGPT-User', org: 'OpenAI' }, 'not an address')).toBe(0);
  });

  test("Claude opening a page for someone, from Anthropic's own network, is real and shows live", async () => {
    const CLAUDE =
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)';
    // The crawlers' list holds other addresses: a chat's read comes from Anthropic's outbound network
    // instead.
    for (const url of listUrls({ name: 'Claude-User', org: 'Anthropic' }) ?? []) useList(url, ['216.73.216.0/22']);
    const site = getSite('reads.test')!;
    const heard: unknown[] = [];
    const stop = subscribe(site.id, (event, data) => void (event === 'ai-read' && heard.push(data)));
    const v4 = await handleBeacon(beacon({ a: CLAUDE, i: '160.79.106.21', u: 'https://reads.test/' }));
    const v6 = await handleBeacon(beacon({ a: CLAUDE, i: '2607:6bc0::10', u: 'https://reads.test/pricing' }));
    const crawlerList = await handleBeacon(beacon({ a: CLAUDE, i: '216.73.216.40' }));
    const other = await handleBeacon(beacon({ a: CLAUDE, i: '203.0.113.9' }));
    stop();
    expect(v4).toMatchObject({ org: 'Anthropic', bot: 'Claude-User', purpose: 'user_fetch', path: '/', verified: 1 });
    expect(v6?.verified).toBe(1);
    expect(crawlerList?.verified).toBe(1);
    // Someone only using Claude's name from anywhere else is still a likely fake, and never shown live.
    expect(other?.verified).toBe(2);
    expect(heard).toHaveLength(3);
    expect(await verifyBot({ name: 'Claude-User', org: 'Anthropic' }, '153.61.215.4')).toBe(1);
    // Anthropic's addresses prove nothing for another company's name.
    expect(await verifyBot({ name: 'ChatGPT-User', org: 'OpenAI' }, '160.79.106.21')).toBe(2);
  });

  test('anything else is dropped: people, unknown tools, other sites, broken reports', async () => {
    const before = rows.length;
    for (const p of [
      beacon({ a: BROWSER }),
      beacon({ a: '' }),
      beacon({ a: 'curl/8.0' }),
      beacon({ s: 'nobody.test' }),
      beacon({ u: 'https://other.test/x' }),
      beacon({ u: 'not a url' }),
      beacon({ u: 'ftp://reads.test/x' }),
    ]) {
      expect(await handleBeacon(p)).toBeNull();
    }
    expect(await handleBeacon(null as never)).toBeNull();
    expect(rows.length).toBe(before);
  });
});

describe("Google's reads, seen through the tag with nothing added to the site", () => {
  const GOOGLEBOT =
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/141.0.7390.122 Safari/537.36';

  test('Googlebot running the tag is a read of that exact page, shown the moment it happens', async () => {
    const site = await createSite({ domain: 'render.test', timezone: 'UTC' });
    for (const url of listUrls({ name: 'Googlebot', org: 'Google' }) ?? []) useList(url, ['66.249.64.0/27']);
    const heard: unknown[] = [];
    const stop = subscribe(site.id, (event, data) => void (event === 'read' && heard.push(data)));
    const row = await noteRender(site, GOOGLEBOT, '/pricing', '66.249.64.5');
    stop();
    expect(row).toMatchObject({
      org: 'Google',
      bot: 'Googlebot',
      category: 'search',
      path: '/pricing',
      via: 'render',
      verified: 1,
      status: 200,
    });
    expect(heard).toEqual([expect.objectContaining({ org: 'Google', bot: 'Googlebot', path: '/pricing' })]);
  });

  test("a claim to be Googlebot from someone else's address, and real people, never count", async () => {
    const site = getSite('render.test')!;
    expect(await noteRender(site, GOOGLEBOT, '/', '203.0.113.9')).toBeNull();
    expect(await noteRender(site, BROWSER, '/', '66.249.64.5')).toBeNull();
  });

  test("when the site's own server reports reads, the tag never counts the same read again", async () => {
    // reads.test reported a read through its own server in the tests above.
    expect(await noteRender(getSite('reads.test')!, GOOGLEBOT, '/', '66.249.64.5')).toBeNull();
  });
});

describe('readers whose addresses are checked against the right list', () => {
  test('an agent its company publishes no addresses for is unchecked, never called fake', async () => {
    for (const url of listUrls({ name: 'ClaudeBot', org: 'Anthropic' }) ?? []) useList(url, ['198.51.100.0/24']);
    expect(listUrls({ name: 'Claude-Agent', org: 'Anthropic' })).toBeUndefined();
    expect(await verifyBot({ name: 'Claude-Agent', org: 'Anthropic' }, '203.0.113.50')).toBe(0);
    expect(await verifyBot({ name: 'Claude-Agent', org: 'Anthropic' }, '160.79.104.10')).toBe(1);
  });
  test("Gemini Deep Research is Google when it comes from any of Google's lists", async () => {
    const urls = listUrls({ name: 'Gemini-Deep-Research', org: 'Google' }) ?? [];
    expect(urls.some((u) => u.endsWith('user-triggered-agents.json'))).toBe(true);
    for (const u of urls)
      useList(u, u.endsWith('user-triggered-fetchers-google.json') ? ['192.0.2.0/24'] : ['198.18.0.0/24']);
    expect(await verifyBot({ name: 'Gemini-Deep-Research', org: 'Google' }, '192.0.2.7')).toBe(1);
    expect(await verifyBot({ name: 'Gemini-Deep-Research', org: 'Google' }, '203.0.113.50')).toBe(2);
  });
});
