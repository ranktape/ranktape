import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-copies-'));

const { createSite, db, getSite, hostAllowed, moveSite } = await import('../db/app');
const { processHit } = await import('../ingest/collect');
const { carriesScript, copiesOf, copyNews, flushCopies, heldCopies, markMine, maybeCopy, noteCopy, whenProven } =
  await import('./copies');

type Site = Awaited<ReturnType<typeof createSite>>;
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NOW = Date.UTC(2026, 11, 21, 12);
const tag = (site: string) =>
  `<html><head><script defer src="https://ranktape.example/js/rt.js" data-site="${site}"></script></head><body>Shop</body></html>`;

describe('what can be a copy', () => {
  test('a real address can; translations, archives, caches, AMP viewers and local addresses cannot', () => {
    expect(maybeCopy('clipfen-clone.shop')).toBe(true);
    expect(maybeCopy('my-preview.vercel.app')).toBe(true);
    for (const h of [
      'clipfen-com.translate.goog',
      'web.archive.org',
      'archive.ph',
      'webcache.googleusercontent.com',
      'clipfen-com.cdn.ampproject.org',
      'localhost',
      '127.0.0.1',
      'shop.local',
      'intranet',
      '[::1]',
    ])
      expect([h, maybeCopy(h)]).toEqual([h, false]);
  });
  test("the page carries this site's script: by address or id, with or without www and quotes, never another site's", () => {
    expect(carriesScript(tag('clipfen.com'), { id: 's1', domain: 'clipfen.com' })).toBe(true);
    expect(carriesScript(tag('www.clipfen.com'), { id: 's1', domain: 'clipfen.com' })).toBe(true);
    expect(
      carriesScript('<script src="/js/rt.js" data-site=s1 defer></script>', { id: 's1', domain: 'clipfen.com' }),
    ).toBe(true);
    // A site that moved: its pages, and copies of them, still name the first address.
    expect(
      carriesScript(tag('clipfen.lovable.app'), {
        id: 's1',
        domain: 'clipfen.com',
        settings: { movedFrom: ['clipfen.lovable.app'] },
      }),
    ).toBe(true);
    expect(carriesScript(tag('notclipfen.com'), { id: 's1', domain: 'clipfen.com' })).toBe(false);
    expect(carriesScript(tag('clipfen.com.evil.net'), { id: 's1', domain: 'clipfen.com' })).toBe(false);
    expect(carriesScript('<p>data-site="clipfen.com" written in text</p>', { id: 's1', domain: 'clipfen.com' })).toBe(
      false,
    );
  });
});

describe('copies of a site', () => {
  let site: Awaited<ReturnType<typeof createSite>>;
  const proven: string[] = [];
  beforeAll(async () => {
    site = await createSite({ domain: 'copysite-test.com', timezone: 'UTC' });
    whenProven(async (id) => void proven.push(id));
  });

  test('a hit from another address is refused from the numbers and says which site and page it was', async () => {
    const r = await processHit(
      { s: site.domain, u: 'https://clone-shop.example.net/pricing?ref=1', t: 'pageview' },
      { ua: CHROME, ip: '203.0.113.9', now: NOW },
    );
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ reason: 'host', page: 'https://clone-shop.example.net/pricing?ref=1' });
  });

  test('only what a browser sent from that very page is counted, and never robots', () => {
    const page = 'https://clone-shop.example.net/pricing?ref=1';
    noteCopy(site, page, { origin: undefined, ua: CHROME, ip: '1.1.1.1', now: NOW });
    noteCopy(site, page, { origin: 'https://other.example.org', ua: CHROME, ip: '1.1.1.1', now: NOW });
    noteCopy(site, page, {
      origin: 'https://clone-shop.example.net',
      ua: 'Googlebot/2.1 (+http://www.google.com/bot.html)',
      ip: '1.1.1.1',
      now: NOW,
    });
    expect(heldCopies()).toBe(0);
    for (let i = 0; i < 4; i++)
      noteCopy(site, page, {
        origin: 'https://clone-shop.example.net',
        ua: CHROME,
        ip: `198.51.100.${i}`,
        now: NOW + i,
      });
    noteCopy(site, 'https://my-staging.example.dev/', {
      origin: 'https://my-staging.example.dev',
      ua: CHROME,
      ip: '1.1.1.1',
      now: NOW,
    });
    noteCopy(site, 'https://gone.example.io/', {
      origin: 'https://gone.example.io',
      ua: CHROME,
      ip: '1.1.1.1',
      now: NOW,
    });
    expect(heldCopies()).toBe(3);
  });

  test('we open each page: the one carrying the script is proven, one we cannot read is not, and the owner is told once', async () => {
    const opened: string[] = [];
    await flushCopies(NOW + 60_000, async (url) => {
      opened.push(url);
      if (url.startsWith('https://clone-shop.example.net/')) return { status: 200, text: tag('copysite-test.com') };
      if (url.startsWith('https://my-staging.example.dev/')) return { status: 200, text: tag('copysite-test.com') };
      return null;
    });
    // The page without its query: a copy's address may carry someone's token. (The site's own front page is
    // opened too, for each one that proved to carry the script: only the owner can make it lead there.)
    expect(opened.filter((u) => new URL(u).hostname !== site.domain).sort()).toEqual([
      'https://clone-shop.example.net/pricing',
      'https://gone.example.io/',
      'https://my-staging.example.dev/',
    ]);
    const all = await copiesOf(site.id);
    const clone = all.find((c) => c.host === 'clone-shop.example.net')!;
    expect(clone).toMatchObject({ status: 'copy', hits: 4, people: 4 });
    expect(all.find((c) => c.host === 'gone.example.io')!.status).toBe('unverified');
    expect(proven.filter((id) => id === site.id).length).toBeGreaterThanOrEqual(1);
    const news = await copyNews(site.id, NOW + 120_000);
    expect(news.map((c) => c.host).sort()).toEqual(['clone-shop.example.net', 'my-staging.example.dev']);
    expect(await copyNews(site.id, NOW + 180_000)).toEqual([]);
  });

  test('more hits add up; nothing is opened again before a day', async () => {
    noteCopy(site, 'https://clone-shop.example.net/', {
      origin: 'https://clone-shop.example.net',
      ua: CHROME,
      ip: '9.9.9.9',
      now: NOW + 200_000,
    });
    let opened = 0;
    await flushCopies(NOW + 260_000, async () => {
      opened++;
      return null;
    });
    expect(opened).toBe(0);
    expect((await copiesOf(site.id)).find((c) => c.host === 'clone-shop.example.net')!.hits).toBe(5);
  });

  test("the owner's own test address is marked as theirs, and can be undone", async () => {
    expect(await markMine(site.id, 'my-staging.example.dev', true)).toBe(true);
    expect((await copiesOf(site.id)).find((c) => c.host === 'my-staging.example.dev')!.status).toBe('mine');
    // A later check never turns the owner's own address back into a copy.
    await db.run(
      "UPDATE site_copies SET checked_at = 0, status = 'mine' WHERE site_id = ? AND host = 'my-staging.example.dev'",
      site.id,
    );
    await flushCopies(NOW + 3 * 86_400_000, async () => ({ status: 200, text: tag('copysite-test.com') }));
    expect((await copiesOf(site.id)).find((c) => c.host === 'my-staging.example.dev')!.status).toBe('mine');
    expect(await markMine(site.id, 'nowhere.example', true)).toBe(false);
  });

  test('a deleted site takes its copies with it', async () => {
    const { purgeAppData } = await import('../sites/purge');
    await purgeAppData(site.id);
    expect(await copiesOf(site.id)).toEqual([]);
  });
});

/** An app made with AI: it starts at the address its host gave it, and its owner buys a domain later. */
describe('the address changes', () => {
  const free = (n: string) => `${n}.lovable.app`;
  const at = (host: string, path = '/') => `https://${host}${path}`;
  const visit = (site: Site, page: string, more: Partial<Parameters<typeof noteCopy>[2]> = {}) =>
    noteCopy(site, page, {
      origin: new URL(page).origin,
      ua: CHROME,
      ip: '198.51.100.7',
      now: NOW,
      type: 'pageview',
      ...more,
    });
  /** Every page answers with this site's tag; `front` is what the site's own first address does. */
  const web =
    (site: Site, front: Partial<{ status: number; url: string; text: string }>, page = tag(site.domain)) =>
    async (url: string) =>
      new URL(url).hostname === site.domain
        ? { status: 200, url, text: tag(site.domain), ...front }
        : { status: 200, url, text: page };
  const row = async (site: Site, host: string) => (await copiesOf(site.id)).find((c) => c.host === host);
  const counts = async (site: Site, page: string) =>
    (await processHit({ s: site.domain, u: page, t: 'pageview' }, { ua: CHROME, ip: '203.0.113.9', now: NOW })).ok;

  test('the free address sends people to the new domain: visits there count by themselves, and nobody is called a thief', async () => {
    const site = await createSite({ domain: free('two-ovens'), timezone: 'UTC' });
    expect(await counts(site, at('twoovens-one.com', '/menu'))).toBe(false);
    visit(site, at('www.twoovens-one.com', '/menu'));
    // Lovable's own words: the free address redirects (301) to the domain its owner connected.
    await flushCopies(NOW, web(site, { url: at('twoovens-one.com') }));
    expect((await row(site, 'twoovens-one.com'))!.status).toBe('moved');
    expect(hostAllowed(getSite(site.id)!, 'www.twoovens-one.com')).toBe(true);
    expect(await counts(getSite(site.id)!, at('twoovens-one.com', '/menu'))).toBe(true);
    expect((await copyNews(site.id, NOW)).map((c) => [c.host, c.status])).toEqual([['twoovens-one.com', 'moved']]);
  });

  test('a free address that stays open and names the new domain says the same (Base44)', async () => {
    const site = await createSite({ domain: 'two-ovens.base44.app', timezone: 'UTC' });
    visit(site, at('twoovens-two.com'));
    await flushCopies(
      NOW,
      web(site, { text: `<link rel="canonical" href="https://www.twoovens-two.com/">${tag(site.domain)}` }),
    );
    expect((await row(site, 'twoovens-two.com'))!.status).toBe('moved');
  });

  test('that proof is enough when nobody can see the tag there (a tag manager put it, or the page keeps robots out)', async () => {
    const site = await createSite({ domain: free('six-ovens'), timezone: 'UTC' });
    visit(site, at('sixovens.com'));
    visit(site, at('sixovens.net'));
    let fronts = 0;
    await flushCopies(NOW, async (url) => {
      if (new URL(url).hostname !== site.domain)
        return url.includes('.net') ? null : { status: 200, url, text: '<html>no tag in here</html>' };
      fronts++;
      return { status: 200, url: at('sixovens.com'), text: '' };
    });
    expect([(await row(site, 'sixovens.com'))!.status, (await row(site, 'sixovens.net'))!.status]).toEqual([
      'moved',
      'unverified',
    ]);
    expect(hostAllowed(getSite(site.id)!, 'sixovens.com')).toBe(true);
    // The first address is asked once a round, however many others there are.
    expect(fronts).toBe(1);
  });

  test('without that proof we ask, count nothing, and accuse nobody', async () => {
    const site = await createSite({ domain: 'two-ovens.vercel.app', timezone: 'UTC' });
    visit(site, at('twoovens-three.com'));
    await flushCopies(NOW, web(site, {}));
    expect((await row(site, 'twoovens-three.com'))!.status).toBe('maybe');
    expect(hostAllowed(getSite(site.id)!, 'twoovens-three.com')).toBe(false);
    // "Yes, it's mine": its visits count from now on. "No": it is a copy, and stays one.
    expect(await markMine(site.id, 'twoovens-three.com', true)).toBe(true);
    expect(hostAllowed(getSite(site.id)!, 'twoovens-three.com')).toBe(true);
    expect(await markMine(site.id, 'twoovens-three.com', false)).toBe(true);
    expect(hostAllowed(getSite(site.id)!, 'twoovens-three.com')).toBe(false);
    await flushCopies(NOW + 3 * 86_400_000, web(site, {}));
    expect((await row(site, 'twoovens-three.com'))!.status).toBe('theirs');
  });

  test('the free address of a site with its own domain is a spare door, never a copy; we say if Google may list it', async () => {
    const site = await createSite({ domain: 'twoovens-four.com', timezone: 'UTC' });
    visit(site, at(free('four'), '/menu'), { referrer: 'https://www.google.com/' });
    visit(site, at(free('four')), { referrer: 'https://chatgpt.com/' });
    visit(site, at(free('four')), {});
    await flushCopies(NOW, web(site, {}));
    expect(await row(site, free('four'))).toMatchObject({ status: 'spare', tells: 'open', hits: 3, found: 2 });
    expect(await copyNews(site.id, NOW)).toEqual([]);
    for (const [head, tells] of [
      ['<link rel="canonical" href="https://twoovens-four.com/menu">', 'points'],
      ['<meta name="robots" content="noindex">', 'hidden'],
    ] as const) {
      await flushCopies(NOW + (tells === 'points' ? 2 : 4) * 86_400_000, web(site, {}, head + tag(site.domain)));
      expect((await row(site, free('four')))!.tells).toBe(tells);
    }
  });

  test('a clone on a domain of its own is still a copy, and only pages opened are counted', async () => {
    const site = await createSite({ domain: 'twoovens-five.com', timezone: 'UTC' });
    const clone = at('cheap-ovens.shop');
    visit(site, clone);
    for (const type of ['ping', 'engagement', 'clicks']) visit(site, clone, { type });
    await flushCopies(NOW, web(site, {}));
    expect(await row(site, 'cheap-ovens.shop')).toMatchObject({ status: 'copy', hits: 1 });
  });

  test('moving house: the new domain is the site, the old tag still counts, and nobody else can take the old name', async () => {
    const site = await createSite({ domain: free('six'), timezone: 'UTC', teamId: null });
    const moved = await moveSite(site.id, 'www.twoovens-six.com');
    expect([moved.id, moved.domain, moved.name]).toEqual([site.id, 'twoovens-six.com', 'twoovens-six.com']);
    expect(getSite(free('six'))!.id).toBe(site.id);
    for (const host of ['twoovens-six.com', free('six')])
      expect(
        (await processHit({ s: free('six'), u: at(host), t: 'pageview' }, { ua: CHROME, ip: '203.0.113.9', now: NOW }))
          .ok,
      ).toBe(true);
    await expect(createSite({ domain: free('six'), teamId: 'someone-else' })).rejects.toThrow('already added');
    await createSite({ domain: 'twoovens-taken.com', teamId: 'someone-else' });
    await expect(moveSite(site.id, 'twoovens-taken.com')).rejects.toThrow('already added');
    // Moving back gives the first name again, and leaves no trace of itself in the list.
    expect((await moveSite(site.id, free('six'))).settings.movedFrom).toEqual(['twoovens-six.com']);
  });
});
