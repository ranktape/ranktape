import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-attribution-'));

const { createSite } = await import('../db/app');
const { parseRedditAtom } = await import('./feeds');
const { matchVisit } = await import('./match');
const { fromReferrer } = await import('./posts');
const { drainForTests, setFetcher, want } = await import('./finder');
const { postsFor } = await import('./store');
const { creditedTouch } = await import('./routes');

const NOW = Date.UTC(2026, 10, 3, 15, 0, 0);
const HOUR = 3_600_000;
const post = (over: Record<string, unknown> = {}) => ({
  platform: 'Reddit',
  external_id: 'abc123',
  kind: 'post' as const,
  url: 'https://www.reddit.com/r/macapps/comments/abc123/my_app/',
  title: 'My app',
  author: 'u/maker',
  community: 'r/macapps',
  parent_id: '',
  targets: ['/windows'],
  posted_at: NOW - 5 * HOUR,
  score: 12,
  comments: 3,
  ...over,
});
const visit = (over: Record<string, unknown> = {}) => ({
  at: NOW,
  platform: 'Reddit',
  host: 'www.reddit.com',
  path: '/',
  landing: '/windows',
  ...over,
});

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry>
  <author><name>/u/maker</name></author><category term="macapps" label="r/macapps"/>
  <content type="html">&lt;a href="https://shopfinder-test.com/windows?ref=x"&gt;site&lt;/a&gt;</content>
  <id>t3_abc123</id><link href="https://www.reddit.com/r/macapps/comments/abc123/my_app/"/>
  <published>2026-11-03T10:00:00+00:00</published><title>My app &amp;amp; more</title></entry></feed>`;

describe("the post named by a visit's own address", () => {
  test('a Reddit thread is that exact post', () => {
    const r = fromReferrer('www.reddit.com', '/r/macapps/comments/abc123/my_app/');
    expect(r?.kind).toBe('post');
    expect(r?.post.url).toContain('/comments/abc123');
  });
  test('old and mobile Reddit lead to the same post', () => {
    expect(fromReferrer('old.reddit.com', '/r/macapps/comments/abc123/')?.post.external_id).toBe(
      fromReferrer('www.reddit.com', '/r/macapps/comments/abc123/my_app/')?.post.external_id,
    );
  });
  test('a bare home page names nothing', () => {
    expect(fromReferrer('www.reddit.com', '/')).toBeNull();
    expect(fromReferrer('www.reddit.com', '')).toBeNull();
  });
  test('a visit with the thread in its address is exact, even with no post found', () => {
    const m = matchVisit(visit({ path: '/r/macapps/comments/abc123/my_app/' }), []);
    expect(m?.confidence).toBe('exact');
  });
});

describe('matching a visit to posts we found', () => {
  test('the only post live before the visit that links to the landing page is very likely', () => {
    expect(matchVisit(visit(), [post()])?.confidence).toBe('very_likely');
  });
  test("a post written after the visit can't be what brought it", () => {
    expect(matchVisit(visit(), [post({ posted_at: NOW + HOUR })])).toBeNull();
  });
  test("another platform's post is not used", () => {
    expect(matchVisit(visit(), [post({ platform: 'Hacker News' })])).toBeNull();
  });
  test('with several candidates it says likely and names the others, best first', () => {
    const m = matchVisit(visit(), [
      post({ external_id: 'old', targets: ['/'], posted_at: NOW - 400 * HOUR }),
      post({ external_id: 'new' }),
    ]);
    expect(['very_likely', 'likely']).toContain(m!.confidence);
    expect(m!.post.external_id).toBe('new');
  });
  test('every match says why, in words', () => {
    expect(matchVisit(visit(), [post()])?.why.length).toBeGreaterThan(10);
  });
});

describe('reading a feed', () => {
  test('a Reddit search feed gives the post, its author, community and the page it links to', () => {
    const [p] = parseRedditAtom(ATOM, { domain: 'shopfinder-test.com' });
    expect(p?.url).toBe('https://www.reddit.com/r/macapps/comments/abc123/my_app/');
    expect(p?.author).toBe('u/maker');
    expect(p?.community).toBe('r/macapps');
    expect(p?.targets).toEqual(['/windows']);
    expect(p?.title).toBe('My app & more');
    expect(p?.posted_at).toBe(Date.parse('2026-11-03T10:00:00Z'));
  });
});

describe('the post finder', () => {
  let site: { id: string; domain: string };
  beforeAll(async () => {
    site = await createSite({ domain: 'shopfinder-test.com', timezone: 'UTC' });
  });
  test("it searches once, saves what it finds and doesn't search again right away", async () => {
    let calls = 0;
    setFetcher((async (url: string) => {
      calls++;
      expect(url).toContain('shopfinder-test.com');
      return { status: 200, url, headers: new Headers(), text: ATOM, ms: 1 };
    }) as never);
    const first = await want(site, 'Reddit');
    expect(first.refreshing).toBe(true);
    await drainForTests();
    const saved = await postsFor(site.id, ['Reddit']);
    expect(saved.map((p) => p.external_id)).toContain('t3_abc123');
    const made = calls;
    expect(made).toBeGreaterThan(0);
    const again = await want(site, 'Reddit');
    expect(again.refreshing).toBe(false);
    expect(calls).toBe(made);
    setFetcher(null);
  });
  test('platforms without a public search, and private sites, are left alone', async () => {
    expect((await want(site, 'X (Twitter)')).status).toBe('unsupported');
    expect((await want({ id: 'x', domain: 'shop.local' }, 'Reddit')).status).toBe('private');
  });
});

describe('who gets the credit for a new person', () => {
  const t = (at: number, chan: string) => ({ at, chan });
  test('the first visit with a known source before they signed up', () => {
    expect(
      creditedTouch([t(NOW - 3 * HOUR, 'direct'), t(NOW - 2 * HOUR, 'organic_social'), t(NOW - HOUR, 'email')], NOW)
        ?.chan,
    ).toBe('organic_social');
  });
  test("a source that came after sign-up doesn't count", () => {
    expect(creditedTouch([t(NOW - HOUR, 'direct'), t(NOW + HOUR, 'organic_social')], NOW)?.chan).toBe('direct');
  });
  test('no visits, no credit', () => {
    expect(creditedTouch([], NOW)).toBeUndefined();
  });
});
