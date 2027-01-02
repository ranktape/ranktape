import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-news-'));

const { createSite, db } = await import('../db/app');
const t = await import('./traffic');

/**
 * What is new on a competitor's list of pages: read again, compared with the read before, and kept as prints
 * of the addresses (never a copy of their list). Nothing here touches the network: the files are made up.
 */

const files = new Map<string, { text: string }>();
const opened: string[] = [];
const fetcher: Fetcher = async (url) => {
  opened.push(url);
  const f = files.get(url);
  return {
    status: f ? 200 : 404,
    url,
    headers: new Headers({ 'content-type': 'text/plain' }),
    text: f?.text ?? '',
    ms: 1,
    redirected: false,
  };
};
/** A competitor's robots.txt and sitemap, as they stand now. */
function serve(origin: string, paths: string[]) {
  files.set(`${origin}/robots.txt`, { text: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml` });
  files.set(`${origin}/sitemap.xml`, {
    text: `<urlset>${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
  });
}
const gone = (origin: string) => {
  files.delete(`${origin}/robots.txt`);
  files.delete(`${origin}/sitemap.xml`);
};

const ACME = 'https://acme-news.example';
const BOLT = 'https://bolt-news.example';
const ACME_LIST = ['/', '/pricing', '/templates/invoice', '/blog/how-to-write-an-invoice'];

describe("what is new on a competitor's list", () => {
  test('the first read sets the baseline, the next read says what is new, and a read with nothing new adds nothing', async () => {
    const site = await createSite({ domain: 'news-owner.example' });
    serve(ACME, ACME_LIST);
    await t.readGaps(site, { competitors: ['acme-news.example'], fetcher, askBox: false });
    const first = await t.gapsView(site);
    expect(first.news).toMatchObject({ window_days: 30, pages: [] });
    expect(first.news.competitors).toEqual([
      expect.objectContaining({
        site: 'acme-news.example',
        new_pages: 0,
        rebuilt_at: null,
        watching_since: expect.any(String),
        last_read: expect.any(String),
      }),
    ]);

    serve(ACME, [...ACME_LIST, '/templates/quote', '/vs/bolt']);
    await t.readGaps(site, { fetcher, askBox: false });
    const second = await t.gapsView(site);
    expect(second.news.pages.map((p) => p.page).sort()).toEqual([`${ACME}/templates/quote`, `${ACME}/vs/bolt`]);
    expect(second.news.pages.find((p) => p.page.endsWith('/templates/quote'))).toMatchObject({
      competitor: 'Acme-news',
      kind: 'template',
      subject: 'quote template',
      about_you: false,
    });
    expect(second.news.competitors[0]).toMatchObject({ new_pages: 2 });
    expect(second.news.said).toContain('not on the list of pages that site publishes');

    // Read again with nothing changed: the news of the read before is still said, and nothing is said twice.
    await t.readGaps(site, { fetcher, askBox: false });
    const third = await t.gapsView(site);
    expect(third.news.pages).toHaveLength(2);
    expect(third.news.competitors[0]).toMatchObject({ new_pages: 2 });
  });

  test('a list that could not be read is kept as it was, and its pages are not new when it comes back', async () => {
    const site = await createSite({ domain: 'news-bolt.example' });
    serve(BOLT, ['/', '/pricing', '/compare/bolt-vs-acme']);
    await t.readGaps(site, { competitors: ['bolt-news.example'], fetcher, askBox: false });
    gone(BOLT);
    await t.readGaps(site, { fetcher, askBox: false });
    expect((await t.gapsView(site)).news).toMatchObject({ pages: [] });
    serve(BOLT, ['/', '/pricing', '/compare/bolt-vs-acme', '/compare/bolt-vs-other']);
    await t.readGaps(site, { fetcher, askBox: false });
    const back = await t.gapsView(site);
    expect(back.news.pages.map((p) => p.page)).toEqual([`${BOLT}/compare/bolt-vs-other`]);
  });

  test('the lists are kept as short prints of the addresses, never as the addresses themselves', async () => {
    const site = await createSite({ domain: 'news-prints.example' });
    serve(ACME, ACME_LIST);
    await t.readGaps(site, { competitors: ['acme-news.example'], fetcher, askBox: false });
    const row = await db.get<{ value: string }>(
      "SELECT value FROM grow_library WHERE site_id = ? AND doc = 'rivalseen'",
      site.id,
    );
    expect(row!.value).not.toContain('https://');
    expect(row!.value).not.toContain('/templates');
    expect(row!.value).not.toContain('invoice');
    const seen = JSON.parse(row!.value) as Record<string, { count: number; marks: string }>;
    expect(seen['acme-news.example']!.count).toBe(ACME_LIST.length);
    expect(seen['acme-news.example']!.marks).toHaveLength(ACME_LIST.length * 11);
  });

  test('the weekly watch reads a site again once a week, and only a site that has been read before', async () => {
    const site = await createSite({ domain: 'news-weekly.example' });
    serve(ACME, ACME_LIST);
    await t.readGaps(site, { competitors: ['acme-news.example'], fetcher, askBox: false });
    const now = Date.now();
    const before = opened.length;
    // A day later it is not yet due for this site.
    await t.watchGapsDue(now + 86_400_000, fetcher, 50);
    expect(opened.slice(before).filter((u) => u === `${ACME}/robots.txt`)).toHaveLength(0);
    // A week and a day later it is, and its competitors are read again.
    expect(await t.watchGapsDue(now + 8 * 86_400_000, fetcher, 500)).toBeGreaterThanOrEqual(1);
    expect(opened.slice(before).filter((u) => u === `${ACME}/robots.txt`).length).toBeGreaterThanOrEqual(1);
  });
});
