import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brokenPages, stopwatch } from '../../../../packages/engine/src/broken.testing';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-broken-'));

const { calm, openForms, parsePage } = await import('@ranktape/engine');
const { readProduct } = await import('../../../../packages/engine/src/checkout');
const { namedIn, modelOf, routesIn } = await import('../areas/find');
const { linksTo, stripTags } = await import('../attribution/posts');
const { parsePage: auditPage } = await import('../audit/audit');
const { carriesScript } = await import('../copies/copies');
const { factsOf } = await import('../getfound/gate');
const { hasMeta } = await import('../getfound/getfound');
const { linksIn, printOf } = await import('../getfound/pages');
const { listingTags } = await import('../grow/guard');
const { iconLinks } = await import('../icons/icons');
const { readPage: namesPage } = await import('../mentions/domains');
const { markdownWords, wordsOf } = await import('../copies/words');
const { readFront } = await import('../rewind/front');
const { readPage: setupPage } = await import('../setup/check');
const { readPage } = await import('./readiness');
const { parseRobots } = await import('./robots');
const { safeFetch } = await import('./safe-fetch');
const { gently } = await import('../lib/gently');

const AT = 'https://a.example/x';
const site = { id: 's1', domain: 'a.example', settings: {} } as unknown as Parameters<typeof namedIn>[2];
/** Everything here that reads a page somebody else made. */
const READERS: Record<string, (page: string) => unknown> = {
  parsePage: (p) =>
    parsePage(p, AT, { status: 200, ms: 1, xRobots: '', contentType: 'text/html', finalUrl: AT, depth: 0 }),
  readProduct: (p) => readProduct(p, AT),
  openForms: (p) => openForms(p),
  factsOf: (p) => factsOf('/x', p, []),
  linksIn: (p) => linksIn(p, AT),
  printOf,
  hasMeta: (p) => hasMeta(p, 'x'),
  modelOf,
  namedIn: (p) => namedIn(p, AT, site),
  routesIn,
  listingTags,
  setupPage: (p) => setupPage(p, new Headers(), AT, 'a.example'),
  namesPage,
  auditPage: (p) => auditPage(p, AT),
  readPage,
  iconLinks: (p) => iconLinks(p, AT),
  stripTags,
  linksTo: (p) => linksTo(p, 'a.example'),
  carriesScript: (p) => carriesScript(p, site),
  wordsOf,
  markdownWords,
  parseRobots,
  readFront: (p) => gently(readFront(p, 'a.example')),
};

test('no page from outside, however broken, keeps this server from answering anyone else', async () => {
  const slow: string[] = [];
  for (const [how, page] of Object.entries(brokenPages(300_000))) {
    const text = calm(page);
    for (const [reader, read] of Object.entries(READERS)) {
      const took = stopwatch();
      await read(text);
      const ms = took();
      if (ms > 1500) slow.push(`${reader} on ${how}: ${Math.round(ms)} ms`);
    }
  }
  expect(slow).toEqual([]);
}, 120_000);

test('the front page in an old copy of the web comes in by another door, and is read once however it is broken', () => {
  const slow: string[] = [];
  for (const [how, page] of Object.entries(brokenPages(2_000_000))) {
    const reading = readFront(page, 'a.example');
    const took = stopwatch();
    let longest = 0;
    for (let done = false; !done; ) {
      const piece = stopwatch();
      done = reading.next().done ?? false;
      longest = Math.max(longest, piece());
    }
    const ms = took();
    if (ms > 1500 || longest > 500)
      slow.push(`${how}: ${Math.round(ms)} ms, ${Math.round(longest)} ms of it without a pause`);
  }
  expect(slow).toEqual([]);
}, 120_000);

test('every page comes in through the door that looks for them, and says it was cut', async () => {
  const before = process.env.ALLOW_PRIVATE_FETCH;
  process.env.ALLOW_PRIVATE_FETCH = '1';
  const start = '<html><head><title>Fine so far</title></head><body>';
  const server = Bun.serve({
    port: 0,
    fetch: (r) =>
      new Response(new URL(r.url).pathname === '/ok' ? `${start}</body></html>` : start + '<div>'.repeat(60_000), {
        headers: { 'content-type': 'text/html' },
      }),
  });
  try {
    const [ok, broken] = await Promise.all([safeFetch(`${server.url}ok`), safeFetch(`${server.url}broken`)]);
    expect([ok.text, ok.truncated]).toEqual([`${start}</body></html>`, false]);
    expect(broken.truncated).toBe(true);
    expect(broken.text.startsWith(start)).toBe(true);
    expect(broken.text.length).toBeLessThan(30_000);
  } finally {
    await server.stop(true);
    if (before === undefined) delete process.env.ALLOW_PRIVATE_FETCH;
    else process.env.ALLOW_PRIVATE_FETCH = before;
  }
});
