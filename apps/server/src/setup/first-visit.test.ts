import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite, kvGet } from '../db/app';
import type { HitResult } from '../ingest/collect';
import { subscribe } from '../live/live';
import {
  lastTestVisit,
  noteTestVisit,
  outcomeOf,
  readMark,
  TEST_TTL_MS,
  testToken,
  testVisitProblem,
  testVisitUrl,
  type TestVisit,
} from './first-visit';
import { setupKeys } from './options';

const NOW = Date.UTC(2026, 11, 22, 10, 30);
const counted = { ok: true, kind: 'pageview' } as unknown as HitResult;
const turnedAway = (reason: string) => ({ ok: false, reason }) as unknown as HitResult;
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('the test visit link', () => {
  test('names its site and is only read back by this server, for half an hour', () => {
    const url = testVisitUrl({ id: 'abc123def456', domain: 'clipfen.com' }, NOW);
    expect(url.startsWith('https://clipfen.com/#rt-check=abc123def456.')).toBe(true);
    expect(readMark(url, NOW)).toBe('abc123def456');
    expect(readMark(url, NOW + TEST_TTL_MS - 60_000)).toBe('abc123def456');
    expect(readMark(url, NOW + TEST_TTL_MS + 60_000)).toBeNull();
    // A mark from the future (a forged minute) is refused too.
    expect(readMark(url, NOW - 10 * 60_000)).toBeNull();
  });

  test('a changed letter, another site, or no mark at all is nothing', () => {
    const token = testToken('abc123def456', NOW);
    const [site, minute, sig] = token.split('.') as [string, string, string];
    const flipped = sig.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    expect(readMark(`https://clipfen.com/#rt-check=${site}.${minute}.${flipped}`, NOW)).toBeNull();
    expect(readMark(`https://clipfen.com/#rt-check=zzz123def456.${minute}.${sig}`, NOW)).toBeNull();
    expect(readMark('https://clipfen.com/pricing', NOW)).toBeNull();
    expect(readMark(`https://clipfen.com/#rt-check=${token}0`, NOW)).toBeNull();
  });

  test('still found after other things in the # part', () => {
    expect(readMark(`https://clipfen.com/#top&rt-check=${testToken('abc123def456', NOW)}`, NOW)).toBe('abc123def456');
  });

  test('a copy on this computer gets plain http', () => {
    expect(testVisitUrl({ id: 'abc123def456', domain: 'shop.local' }, NOW).startsWith('http://shop.local/#')).toBe(
      true,
    );
    expect(testVisitUrl({ id: 'abc123def456', domain: 'localhost' }, NOW).startsWith('http://localhost/#')).toBe(true);
  });
});

describe('what happened to it', () => {
  test.each([
    ['host', 'other_address'],
    ['excluded', 'excluded'],
    ['unwatched', 'unwatched'],
    ['bot', 'robot'],
    ['private', 'private'],
    ['unknown_site', 'wrong_site'],
  ])('a page view turned away for %s is %s', (reason, outcome) => {
    expect(outcomeOf(turnedAway(reason), true)).toBe(outcome as never);
  });

  test('only page views say anything: time on page and pings after it never do', () => {
    expect(outcomeOf(counted, true)).toBe('counted');
    expect(outcomeOf(turnedAway('excluded'), false)).toBeNull();
    expect(outcomeOf(turnedAway('stale'), true)).toBeNull();
    expect(outcomeOf({ ok: true, kind: 'engagement' } as unknown as HitResult, false)).toBeNull();
  });

  test('every outcome but counted has its one fix, in plain words', () => {
    for (const outcome of ['other_address', 'excluded', 'unwatched', 'robot', 'private', 'wrong_site'] as const) {
      const said = testVisitProblem({ at: NOW, outcome, host: 'preview.example.app', path: '/admin' }, 'clipfen.com');
      expect(said).toBeTruthy();
    }
    expect(testVisitProblem({ at: NOW, outcome: 'counted', host: 'clipfen.com', path: '/' }, 'clipfen.com')).toBeNull();
    expect(
      testVisitProblem({ at: NOW, outcome: 'other_address', host: 'preview.example.app', path: '/' }, 'clipfen.com'),
    ).toContain('Also accept data from');
  });
});

describe('listening for it', () => {
  test('a counted test visit is remembered and told to the setup screen at once', async () => {
    const site = await createSite({ domain: `tv${Date.now()}a.com` });
    const heard: unknown[] = [];
    const stop = subscribe(site.id, (event, data) => event === 'setup' && heard.push(data));
    const now = Date.now();
    noteTestVisit({ t: 'pageview', s: site.domain, u: testVisitUrl(site, now) }, counted, now);
    await settle();
    stop();
    const v = (await lastTestVisit(site.id))!;
    expect(v.outcome).toBe('counted');
    expect(v.host).toBe(site.domain);
    expect(heard).toEqual([{ type: 'test', ...v }]);
    // Kept with the site's other setup things, so removing the site removes it.
    expect(await kvGet<TestVisit>(setupKeys(site.id).test)).toEqual(v);
  });

  test('turned away: says why, with the address the browser was really on', async () => {
    const site = await createSite({ domain: `tv${Date.now()}b.com` });
    const now = Date.now();
    const url = testVisitUrl(site, now).replace(`//${site.domain}/`, '//preview-abc.lovable.app/');
    noteTestVisit({ t: 'pageview', s: site.domain, u: url }, turnedAway('host'), now);
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({
      outcome: 'other_address',
      host: 'preview-abc.lovable.app',
      path: '/',
    });
  });

  test('a tag naming another website is caught, even when that website counted the visit', async () => {
    const site = await createSite({ domain: `tv${Date.now()}c.com` });
    const other = await createSite({ domain: `tv${Date.now()}d.com` });
    const now = Date.now();
    noteTestVisit({ t: 'pageview', s: other.domain, u: testVisitUrl(site, now) }, counted, now);
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({ outcome: 'wrong_site', named: other.domain });
    // The tag names a website nobody added: the same.
    noteTestVisit({ t: 'pageview', s: 'typo-site.com', u: testVisitUrl(site, now) }, turnedAway('unknown_site'), now);
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({ outcome: 'wrong_site', named: 'typo-site.com' });
  });

  test('an ordinary visit, a forged mark or an old link is ignored', async () => {
    const site = await createSite({ domain: `tv${Date.now()}e.com` });
    const now = Date.now();
    noteTestVisit({ t: 'pageview', s: site.domain, u: `https://${site.domain}/pricing` }, counted, now);
    noteTestVisit(
      { t: 'pageview', s: site.domain, u: `https://${site.domain}/#rt-check=${site.id}.abc.0123456789abcdef` },
      counted,
      now,
    );
    noteTestVisit({ t: 'pageview', s: site.domain, u: testVisitUrl(site, now - TEST_TTL_MS - 120_000) }, counted, now);
    noteTestVisit(null, counted, now);
    noteTestVisit('junk', counted, now);
    await settle();
    expect(await lastTestVisit(site.id)).toBeNull();
  });
});

describe('through the real door, the way a browser sends it', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const hit = (domain: string, u: string, ua = UA, ip = '203.0.113.40') =>
    app.request('/api/event', {
      method: 'POST',
      body: JSON.stringify({ t: 'pageview', s: domain, u, r: '' }),
      headers: { 'content-type': 'text/plain', origin: new URL(u).origin, 'x-forwarded-for': ip, 'user-agent': ua },
    });

  test('the owner opens the link: counted, and the visit itself is an ordinary one', async () => {
    const site = await createSite({ domain: `door${Date.now()}a.com` });
    expect((await hit(site.domain, testVisitUrl(site))).status).toBe(202);
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({ outcome: 'counted', host: site.domain, path: '/' });
  });

  test('opened on a preview address: turned away, and the screen knows which address', async () => {
    const site = await createSite({ domain: `door${Date.now()}b.com` });
    // A .test address: never held as a "copy of the site" (copies/copies.ts maybeCopy), so nothing is left in
    // memory for other test files. A real preview (my-app.lovable.app) is covered above, without the door.
    expect(
      (
        await hit(
          site.domain,
          testVisitUrl(site).replace(`//${site.domain}/`, '//preview.door.test/'),
          UA,
          '203.0.113.41',
        )
      ).status,
    ).toBe(202);
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({ outcome: 'other_address', host: 'preview.door.test' });
  });

  test('opened by a robot: turned away as one', async () => {
    const site = await createSite({ domain: `door${Date.now()}c.com` });
    await hit(
      site.domain,
      testVisitUrl(site),
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      '203.0.113.42',
    );
    await settle();
    expect(await lastTestVisit(site.id)).toMatchObject({ outcome: 'robot' });
  });
});
