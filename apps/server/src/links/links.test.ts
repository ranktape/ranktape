import { beforeAll, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSite, type Site } from '../db/app';
import { linkClickBuffer } from '../db/clickhouse';
import { cleanWidgetSettings } from '../widget/widget';
import { suggestLink } from './intent';
import { chooseDestination, decorate } from './redirect';
import { createLink, type Link } from './store';

const ctx = {
  domain: 'acme.com',
  base: 'https://acme.com',
  pages: ['/', '/pricing', '/features', '/blog/gst-invoice-format-india'],
  now: new Date(Date.UTC(2026, 10, 2)),
};
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe('link generator: describe where you will share it', () => {
  test('Reddit: the subreddit becomes the content tag, "pricing" picks the page', () => {
    const s = suggestLink('i want to post on reddit in r/SaaS about our pricing', ctx);
    expect(s.platform?.id).toBe('reddit');
    expect(s.destination).toBe('https://acme.com/pricing');
    expect(params(s.fullUrl)).toEqual({
      utm_source: 'reddit',
      utm_medium: 'social',
      utm_campaign: 'nov-2026',
      utm_content: 'r-saas-post',
    });
  });

  test('a topic finds the matching page; X links stay short', () => {
    const s = suggestLink('x thread about gst invoices', ctx);
    expect(s.destination).toBe('https://acme.com/blog/gst-invoice-format-india');
    expect(s.style).toBe('short');
  });

  test('a newsletter name becomes the campaign', () => {
    const s = suggestLink('newsletter "Freelancer Weekly" issue 12, link to pricing', ctx);
    expect(params(s.fullUrl)).toMatchObject({
      utm_source: 'newsletter',
      utm_medium: 'email',
      utm_campaign: 'freelancer-weekly',
    });
  });

  test('Product Hunt uses ?ref= (it strips UTM tags)', () => {
    expect(suggestLink('product hunt launch', ctx).fullUrl).toBe(
      'https://acme.com/?ref=producthunt&utm_content=launch',
    );
  });

  test('a pasted URL of the site is the destination', () => {
    expect(suggestLink('linkedin post https://acme.com/features', ctx).destination).toBe('https://acme.com/features');
  });

  test('YouTube: placement and quoted video title, never repeated', () => {
    expect(params(suggestLink('youtube video description', ctx).fullUrl).utm_content).toBe('description');
    expect(params(suggestLink('youtube video "GST in 5 minutes" description', ctx).fullUrl).utm_content).toBe(
      'description-gst-in-5-minutes',
    );
  });
});

describe('short-link routing', () => {
  const link = {
    id: 'lnk1',
    url: 'https://acme.com/pricing?utm_source=reddit&utm_medium=social',
    rules: [
      { country: ['IN'], url: 'https://acme.com/in/pricing' },
      { device: ['ios'], url: 'https://apps.apple.com/app/acme/id1' },
    ],
    variants: [],
  } as unknown as Link;
  const who = (over: Partial<{ country: string; os: string; device: string; visitorHash: string }> = {}) => ({
    country: 'US',
    os: 'Windows',
    device: 'desktop',
    visitorHash: 'v1',
    ...over,
  });

  test('country and device rules, in order', () => {
    expect(chooseDestination(link, who({ country: 'IN' })).url).toBe('https://acme.com/in/pricing');
    expect(chooseDestination(link, who({ os: 'iOS', device: 'mobile' })).url).toBe(
      'https://apps.apple.com/app/acme/id1',
    );
    expect(chooseDestination(link, who())).toEqual({ url: link.url, variant: '' });
  });

  test('A/B split is sticky per visitor and follows the weights', () => {
    const ab = {
      ...link,
      rules: [],
      variants: [
        { id: 'a', url: 'https://acme.com/a', weight: 3 },
        { id: 'b', url: 'https://acme.com/b', weight: 1 },
      ],
    } as unknown as Link;
    expect(chooseDestination(ab, who({ visitorHash: 'same' }))).toEqual(
      chooseDestination(ab, who({ visitorHash: 'same' })),
    );
    let a = 0;
    for (let i = 0; i < 4000; i++) if (chooseDestination(ab, who({ visitorHash: 'v' + i })).variant === 'a') a++;
    expect(a / 4000).toBeGreaterThan(0.7);
    expect(a / 4000).toBeLessThan(0.8);
  });

  test('click ids are added on our own site only; variant pages inherit the tags', () => {
    const own = (h: string) => h === 'acme.com';
    expect(params(decorate('https://acme.com/in/pricing', link, 'lnk1.abc', own))).toEqual({
      utm_source: 'reddit',
      utm_medium: 'social',
      omh_c: 'lnk1.abc',
    });
    expect(decorate('https://apps.apple.com/app/acme/id1', link, 'lnk1.abc', own)).toBe(
      'https://apps.apple.com/app/acme/id1',
    );
    expect(decorate('not a url', link, 'x', own)).toBe(link.url);
  });
});

describe('short links end to end', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
  let site: Site;
  let code: string;
  const open = (path: string, ua = UA, method = 'GET') =>
    app.fetch(
      new Request('http://localhost:3300' + path, {
        method,
        headers: { 'user-agent': ua, 'x-forwarded-for': '203.0.113.50', referer: 'https://www.reddit.com/' },
      }),
    );

  beforeAll(async () => {
    site = await createSite({ domain: 'links.example' });
    code = (
      await createLink(
        site,
        { url: 'https://links.example/pricing?utm_source=reddit&utm_medium=social', platform: 'reddit' },
        null,
      )
    ).code;
  });

  test('a person is sent on with a click id, and the click is counted', async () => {
    const before = linkClickBuffer.size;
    const res = await open(`/l/${code}`);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(to.pathname).toBe('/pricing');
    expect(to.searchParams.get('omh_c')).toMatch(/\.[a-z0-9]+$/i);
    expect(linkClickBuffer.size).toBe(before + 1);
  });

  test('chat-app previews and HEAD checks are not counted as people', async () => {
    for (const r of [
      await open(`/l/${code}`, 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'),
      await open(`/l/${code}`, UA, 'HEAD'),
    ]) {
      expect(r.status).toBe(302);
      expect(new URL(r.headers.get('location')!).searchParams.has('omh_c')).toBe(false);
    }
  });

  test('unknown links say so', async () => {
    expect((await open('/l/nope123')).status).toBe(404);
  });
});

describe('live widget', () => {
  test('custom texts must show the real number', () => {
    expect(() => cleanWidgetSettings({ textSite: '500+ people love us' })).toThrow('{n}');
    expect(cleanWidgetSettings({ textSite: '{n} people here now' }).textSite).toBe('{n} people here now');
  });
});
