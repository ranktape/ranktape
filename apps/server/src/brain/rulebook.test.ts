import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Claim } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-rulebook-'));

const { db } = await import('../db/app');
const { checkRulebook, planRulebook, rulebookView, useRuleFetch } = await import('./rulebook');
const { jobOf } = await import('../ops/queue');

const claim = (id: string, url: string, quote: string): Claim => ({
  id,
  says: id,
  grade: 'A',
  topic: 'found',
  source: { url, publisher: 'Test' },
  quote,
  checked: '2026-12-22',
  expires: '2027-06-22',
});

const STEADY = claim(
  'steady',
  'https://docs.example/steady',
  'A sitemap helps search engines discover URLs on your site',
);
const MOVED = claim('moved', 'https://docs.example/moved', 'This sentence was removed from the page');
const AWAY = claim('away', 'https://docs.example/away', 'Pages that did not open this week');

let pages: Record<string, { status: number; text: string; url?: string } | Error> = {};
const opened: string[] = [];

beforeEach(async () => {
  await db.run('DELETE FROM rule_checks');
  await db.run('DELETE FROM jobs');
  opened.length = 0;
  pages = {
    [STEADY.source.url]: {
      status: 200,
      text: '<main><p>A sitemap helps search engines <em>discover</em> URLs on your site, but…</p></main>',
    },
    [MOVED.source.url]: { status: 200, text: '<p>Here is what the page says now.</p>' },
    [AWAY.source.url]: new Error('docs.example took longer than 20 seconds to answer.'),
  };
  useRuleFetch(async (url) => {
    opened.push(url);
    const p = pages[url];
    if (p instanceof Error) throw p;
    return p ?? { status: 404, text: '' };
  });
});
afterAll(() => useRuleFetch(null));

const states = async () =>
  Object.fromEntries(
    (await db.all<{ claim_id: string; state: string }>('SELECT claim_id, state FROM rule_checks')).map((r) => [
      r.claim_id,
      r.state,
    ]),
  );

describe('reading every source again', () => {
  test('a quote still on its page is found; a page that dropped it is changed; a page that did not open is unreachable', async () => {
    const two = claim('steady-2', STEADY.source.url, 'helps search engines discover URLs');
    expect(await checkRulebook(1000, [STEADY, two, MOVED, AWAY])).toEqual({ found: 2, changed: 1, unreachable: 1 });
    // One visit per page, however many claims quote it.
    expect(opened).toEqual([STEADY.source.url, MOVED.source.url, AWAY.source.url]);
    expect(await states()).toEqual({ steady: 'found', 'steady-2': 'found', moved: 'changed', away: 'unreachable' });
    const moved = await db.get<{ note: string; changed_at: number }>(
      "SELECT note, changed_at FROM rule_checks WHERE claim_id = 'moved'",
    );
    expect(moved).toEqual({ note: 'The quote is no longer on the page.', changed_at: 1000 });
  });

  test("one night a page doesn't open is no reason to switch good advice off, and a quote that comes back counts again", async () => {
    await checkRulebook(1000, [STEADY, MOVED]);
    pages[STEADY.source.url] = new Error('the page did not open');
    pages[MOVED.source.url] = { status: 200, text: '<p>This sentence was removed from the page, then put back.</p>' };
    await checkRulebook(2000, [STEADY, MOVED]);
    expect(await states()).toEqual({ steady: 'found', moved: 'found' });
    const steady = await db.get<{ note: string; checked_at: number }>(
      "SELECT note, checked_at FROM rule_checks WHERE claim_id = 'steady'",
    );
    expect(steady).toEqual({ note: 'the page did not open', checked_at: 2000 });
    // A page that answers with an error is not read as "changed".
    pages[MOVED.source.url] = { status: 503, text: 'Service Unavailable' };
    await checkRulebook(3000, [MOVED]);
    expect((await states()).moved).toBe('found');
  });

  test('a bot check page (an answer of 202 with no page in it) is not read as the quote being gone', async () => {
    await checkRulebook(1000, [STEADY]);
    pages[STEADY.source.url] = { status: 202, text: '<html><body><script>challenge()</script></body></html>' };
    expect(await checkRulebook(2000, [STEADY])).toEqual({ found: 0, changed: 0, unreachable: 1 });
    expect((await states()).steady).toBe('found');
    const steady = await db.get<{ note: string }>("SELECT note FROM rule_checks WHERE claim_id = 'steady'");
    expect(steady!.note).toBe('the page answered 202');
  });

  test("a robot check at another address that answers 200 doesn't switch a true rule off", async () => {
    // eCFR sends programs to unblock.federalregister.gov, which answers 200 with a captcha.
    await checkRulebook(1000, [STEADY]);
    pages[STEADY.source.url] = {
      status: 200,
      text: '<title>Request Access</title><p>Flagged as automated.</p>',
      url: 'https://unblock.example.gov/',
    };
    expect(await checkRulebook(2000, [STEADY])).toEqual({ found: 0, changed: 0, unreachable: 1 });
    expect((await states()).steady).toBe('found');
    const steady = await db.get<{ note: string }>("SELECT note FROM rule_checks WHERE claim_id = 'steady'");
    expect(steady!.note).toBe('it sent us to unblock.example.gov instead');
  });
});

describe('what owners and their AI see', () => {
  test('every claim is listed with its state; a changed one stops counting; never-read ones say so', async () => {
    const v0 = await rulebookView(Date.UTC(2026, 11, 22));
    expect(v0.summary['not yet']).toBe(v0.claims.length);
    const first = v0.claims.find((c) => c.id === 'g-lang-from-words')!;
    expect(first).toMatchObject({ grade: 'A', state: 'not yet', counts: true, checks: ['found:lang'] });
    await db.run(
      "INSERT INTO rule_checks (claim_id, state, note, checked_at) VALUES ('g-lang-from-words', 'changed', 'gone', 1)",
    );
    const v1 = await rulebookView(Date.UTC(2026, 11, 22));
    expect(v1.claims.find((c) => c.id === 'g-lang-from-words')).toMatchObject({ state: 'changed', counts: false });
    // D claims are listed (they are the exam's false statements) but never count.
    expect(v1.claims.find((c) => c.id === 'd-fid')).toMatchObject({ grade: 'D', counts: false });
    expect(v1.summary.changed).toBe(1);
    expect(v1.summary.counting).toBe(v1.claims.filter((c) => c.grade !== 'D').length - 1);
  });
});

describe('once a week', () => {
  test('the reading is planned once a week, whoever asks, and not again until a week after the last one', async () => {
    const DAY = 86_400_000;
    const now = Date.UTC(2026, 11, 22, 3);
    expect(await planRulebook(now)).toBe(true);
    expect(await planRulebook(now + 60_000)).toBe(false);
    const week = Math.floor(now / (7 * DAY));
    expect((await jobOf(`rules:${week}`))?.kind).toBe('rule-check');
    await db.run('DELETE FROM jobs');
    await db.run("INSERT INTO rule_checks (claim_id, state, note, checked_at) VALUES ('x', 'found', '', ?)", now);
    expect(await planRulebook(now + 6 * DAY)).toBe(false);
    expect(await planRulebook(now + 8 * DAY)).toBe(true);
  });
});

describe('time to read them all', () => {
  test('the weekly job has time for every page to take its full wait, so a slow night is not cut short', async () => {
    const { CLAIMS } = await import('@ranktape/engine');
    const { FETCH_MS, PAUSE_MS, RULE_CHECK_LIMIT_MS } = await import('./rulebook');
    const pages = new Set(CLAIMS.map((c) => c.source.url)).size;
    expect(RULE_CHECK_LIMIT_MS).toBeGreaterThanOrEqual(pages * (FETCH_MS + PAUSE_MS));
  });
});
