import { afterEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { createSite, type Site } from '../db/app';
import type { Period } from '../api/period';
import type { PageSearches } from '../gsc/gsc';
import { pathOn, wordsMissing, writingCheck, writingReads, type WritingCheck } from './writing';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

/**
 * check_writing: the open-source draft check, plus the searches that already bring the page clicks. The
 * Search Console reader is a stand-in (tests never reach a real ClickHouse; mcp-check runs the real one on
 * the demo site), so each test also sees exactly which page and period were asked for.
 */

const real = writingReads.searches;
afterEach(() => {
  writingReads.searches = real;
});

const SITE = { id: 'site-w', domain: 'acme.example', timezone: 'Asia/Kolkata' } as Site;
const SEARCHES: PageSearches = {
  from: '2026-11-20',
  to: '2026-12-19',
  rows: [
    { query: 'gst invoice format', clicks: 40, impressions: 900 },
    { query: 'gst invoice format in excel', clicks: 9, impressions: 300 },
    { query: 'gst invoice pdf', clicks: 0, impressions: 50 },
  ],
  aiClicks: 6,
};
function standIn(answer: PageSearches | null = SEARCHES) {
  const asked: Array<{ site: string; path: string; period: string }> = [];
  writingReads.searches = async (site: Site, p: Period, path: string) => {
    asked.push({ site: site.id, path, period: p.key });
    return answer;
  };
  return asked;
}

const GOOD = [
  '# GST invoice format',
  '',
  'A GST invoice needs 16 fields by law, from the GSTIN to the place of supply ([CBIC rule 46](https://cbic-gst.gov.in/)).',
  '',
  'We checked 120 invoices our customers sent in 2026: 31 left out the HSN code, the field auditors ask about first.',
].join('\n');

describe('the words of a search', () => {
  test('a word the draft never uses is missing; plurals and filler words are not', () => {
    expect(wordsMissing('gst invoice format in excel', 'The GST invoices format, as a table.')).toEqual(['excel']);
    expect(wordsMissing('how to write an invoice', 'Write each invoice the same day.')).toEqual([]);
    expect(wordsMissing('best invoice companies', 'Invoice company list.')).toEqual([]);
  });
});

describe('which page', () => {
  test('a path or a full address on the site; another site is refused', () => {
    expect(pathOn(SITE, '/blog/gst?ref=x#top')).toBe('/blog/gst');
    expect(pathOn(SITE, 'https://www.acme.example/pricing')).toBe('/pricing');
    expect(() => pathOn(SITE, 'https://rival.example/pricing')).toThrow(/rival\.example isn't acme\.example/);
    expect(() => pathOn(SITE, 'pricing page')).toThrow(/path like \/pricing/);
  });
});

describe('the check with the real searches', () => {
  test("the page's top search becomes the search the tests read, and each search says which of its words the draft dropped", async () => {
    const asked = standIn();
    const r = await writingCheck(SITE, { text: GOOD, page: 'https://acme.example/blog/gst-invoice-format' });
    expect(asked).toEqual([{ site: 'site-w', path: '/blog/gst-invoice-format', period: '30d' }]);
    expect(r.query).toEqual({ text: 'gst invoice format', from: 'search_console' });
    expect(r.searches!.rows.map((x) => [x.query, x.words_missing])).toEqual([
      ['gst invoice format', []],
      ['gst invoice format in excel', ['excel']],
      ['gst invoice pdf', ['pdf']],
    ]);
    expect(r.searches!.ai_clicks).toBe(6);
  });

  test('a passing draft that lost the words of a search with clicks is told so; a search with no clicks is not named', async () => {
    standIn();
    const r = await writingCheck(SITE, { text: GOOD, page: '/blog/gst-invoice-format' });
    expect(r.verdict).toBe('ready');
    expect(r.next).toContain('"gst invoice format in excel" (excel)');
    expect(r.next).not.toContain('pdf');
  });

  test('the search the owner gives wins over Search Console; no page means no read at all', async () => {
    const asked = standIn();
    const mine = await writingCheck(SITE, { text: GOOD, page: '/blog/gst-invoice-format', query: 'gst invoice rules' });
    expect(mine.query).toEqual({ text: 'gst invoice rules', from: 'you' });
    const none = await writingCheck(SITE, { text: GOOD });
    expect(none.searches).toBeNull();
    expect(none.query).toBeNull();
    expect(asked.length).toBe(1);
  });

  test('without Search Console the eleven tests still run, and say nothing about searches', async () => {
    standIn(null);
    const r = await writingCheck(SITE, {
      text: 'When it comes to invoices, there are many things to consider.',
      page: '/blog/x',
    });
    expect(r.searches).toBeNull();
    expect(r.verdict).toBe('fix');
    expect(r.tests.length).toBe(11);
    expect(r.next).toMatch(/^Fix the (failed test|\d+ failed tests) line by line/);
  });

  test('the largest draft allowed is checked in well under a second', async () => {
    standIn(null);
    const para = 'We timed 40 invoice apps in March 2026 and Zoho took 3 minutes to send the first one. ';
    const text = Array.from({ length: 1700 }, (_, i) => (i % 8 === 0 ? `\n\n## Part ${i}\n\n` : '') + para)
      .join('')
      .slice(0, 150_000);
    const took = stopwatch();
    await writingCheck(SITE, { text, rivals: [text.slice(0, 100_000)] });
    expect(took()).toBeLessThan(1500);
  });
});

describe('over MCP', () => {
  test('a key that can only read may check a draft; the answer is the full report', async () => {
    standIn();
    const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
    const stamp = Date.now().toString(36);
    const user = await createUser({
      email: `writing-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    const team = await createTeam('Writing', user.id);
    await createSite({ domain: `writing-${stamp}.example.com`, teamId: team.id });
    const key = (await createApiKey(team.id, 'Reads only', 'read', user.id)).key;
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'check_writing', arguments: { text: GOOD, page: '/blog/gst-invoice-format' } },
      }),
    });
    const body = await res.text();
    const line = body.split('\n').find((l) => l.startsWith('data: '));
    const data = JSON.parse(line ? line.slice(6) : body);
    expect(data.result?.isError).toBeFalsy();
    const r = JSON.parse(data.result.content[0].text) as WritingCheck;
    expect(r.tests.map((t) => t.id)).toEqual([
      'answer',
      'rhythm',
      'gain',
      'openers',
      'swap',
      'compress',
      'judgement',
      'facts',
      'fresh',
      'passages',
      'tells',
    ]);
    expect(r.searches!.rows[1]!.words_missing).toEqual(['excel']);
  });
});
