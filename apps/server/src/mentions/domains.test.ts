import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-domains-'));

const { createSite, db } = await import('../db/app');
const { changeNames } = await import('./mentions');
const d = await import('./domains');

/** A pretend internet: name servers, registry records and homepages per domain. */
interface Fake {
  ns?: string[] | null;
  rdap?: Record<string, unknown> | 'free' | null;
  page?: { status: number; url?: string; text: string } | null;
}
const asked = { ns: [] as string[], rdap: [] as string[], page: [] as string[] };
function internet(world: Record<string, Fake>, registryDelay = 0) {
  for (const k of Object.keys(asked) as Array<keyof typeof asked>) asked[k] = [];
  let inRegistry = 0;
  let mostAtOnce = 0;
  d.setDomainNet({
    async ns(domain) {
      asked.ns.push(domain);
      return world[domain]?.ns === undefined ? [] : world[domain]!.ns!;
    },
    async rdap(url) {
      asked.rdap.push(url);
      inRegistry++;
      mostAtOnce = Math.max(mostAtOnce, inRegistry);
      await Bun.sleep(registryDelay);
      inRegistry--;
      const domain = url.slice(url.lastIndexOf('/') + 1);
      return world[domain]?.rdap ?? 'free';
    },
    async bootstrap() {
      return { services: [[['com', 'net', 'app'], ['https://rdap.example-registry.test/v1/']]] };
    },
    async page(url) {
      asked.page.push(url);
      const host = new URL(url).hostname;
      const p = world[host]?.page;
      return p ? { status: p.status, url: p.url ?? url, text: p.text } : null;
    },
  });
  return { mostAtOnce: () => mostAtOnce };
}
const record = (date: string, registrar: string) => ({
  objectClassName: 'domain',
  events: [
    { eventAction: 'registration', eventDate: date },
    { eventAction: 'expiration', eventDate: '2030-01-01T00:00:00Z' },
  ],
  entities: [
    {
      roles: ['registrar'],
      vcardArray: [
        'vcard',
        [
          ['version', {}, 'text', '4.0'],
          ['fn', {}, 'text', registrar],
        ],
      ],
    },
  ],
});

afterEach(() => d.setDomainNet(null));

describe('a name as domains', () => {
  test('a name becomes the label people would register, or nothing', () => {
    expect(d.labelsOf('Clip Fen')).toEqual(['clipfen', 'clip-fen']);
    expect(d.labelsOf('Café Box')).toEqual(['cafebox', 'cafe-box']);
    expect(d.labelsOf('RankTape')).toEqual(['ranktape']);
    expect(d.labelsOf('日本')).toEqual([]);
    expect(d.labelsOf('ab')).toEqual([]);
  });

  test('every ending for the name, a hyphenated form on .com only, and the usual look-alikes on .com', () => {
    const list = d.candidates(['Clip Fen']);
    const domains = list.map((c) => c.domain);
    expect(domains).toContain('clipfen.com');
    expect(domains).toContain('clipfen.io');
    expect(domains).toContain('clipfen.co.uk');
    expect(domains).toContain('clip-fen.com');
    expect(domains).not.toContain('clip-fen.io');
    for (const look of ['getclipfen.com', 'tryclipfen.com', 'clipfenapp.com', 'clipfen-app.com', 'clipfenhq.com'])
      expect(domains).toContain(look);
    expect(list.length).toBe(d.ENDINGS.length + 1 + 10);
    expect(list.find((c) => c.domain === 'getclipfen.com')?.around).toBe(true);
  });
});

describe('what a domain is', () => {
  test('name servers and the registry record: registered, when, and by whom; its homepage says what it is', async () => {
    internet({
      'clipfen.com': {
        ns: ['ns1.host.test'],
        rdap: record('2021-03-04T05:06:07Z', 'Example Registrar, Inc.'),
        page: {
          status: 200,
          text: '<html><head><title>Clipfen &amp; Co — video tools</title></head><body>Hi</body></html>',
        },
      },
    });
    const c = await d.checkDomain('clipfen.com', 1);
    expect(c).toMatchObject({
      registered: 'yes',
      record: true,
      created_at: Date.parse('2021-03-04T05:06:07Z'),
      registrar: 'Example Registrar, Inc.',
      http: 200,
      title: 'Clipfen & Co — video tools',
      sale: false,
    });
  });

  test('a name DNS says does not exist is free, and nobody else is asked', async () => {
    internet({});
    const c = await d.checkDomain('clipfen.net', 1);
    expect(c.registered).toBe('no');
    expect(asked.rdap).toEqual([]);
    expect(asked.page).toEqual([]);
  });

  test('when DNS gives no clear answer, the registry settles it; where there is no registry server, we say we could not tell', async () => {
    internet({ 'clipfen.com': { ns: null, rdap: 'free' }, 'clipfen.io': { ns: null } });
    expect((await d.checkDomain('clipfen.com', 1)).registered).toBe('no');
    expect((await d.checkDomain('clipfen.io', 1)).registered).toBe('unknown');
  });

  test('name servers prove it is taken, even when the registry says it cannot find it', async () => {
    internet({ 'clipfen.app': { ns: ['ns1.host.test'], rdap: 'free', page: null } });
    expect((await d.checkDomain('clipfen.app', 1)).registered).toBe('yes');
  });

  test('an ending without a registry server: DNS alone says it is taken, with no date', async () => {
    internet({ 'clipfen.io': { ns: ['ns1.host.test'], page: { status: 200, text: '<title>Clipfen</title>' } } });
    const c = await d.checkDomain('clipfen.io', 1);
    expect(c).toMatchObject({ registered: 'yes', record: false, created_at: null, title: 'Clipfen' });
  });

  test('parked or for sale: by its name servers, its words, or the market it sends people to', async () => {
    internet({
      'clipfen.net': { ns: ['ns1.sedoparking.com'], page: { status: 200, text: '<title>clipfen.net</title>' } },
      'clipfen.app': {
        ns: ['ns1.host.test'],
        page: { status: 200, text: '<title>clipfen.app</title><p>This domain is for sale! Make an offer.</p>' },
      },
      'getclipfen.com': {
        ns: ['ns1.host.test'],
        page: { status: 200, url: 'https://dan.com/buy-domain/getclipfen.com', text: '<title>Buy</title>' },
      },
      'clipfenhq.com': {
        ns: ['ns1.host.test'],
        page: { status: 200, text: '<title>Clipfen HQ</title><p>We list houses for sale in your city.</p>' },
      },
    });
    expect((await d.checkDomain('clipfen.net', 1)).sale).toBe(true);
    expect((await d.checkDomain('clipfen.app', 1)).sale).toBe(true);
    expect((await d.checkDomain('getclipfen.com', 1)).sale).toBe(true);
    expect((await d.checkDomain('clipfenhq.com', 1)).sale).toBe(false);
  });

  test('each registry is asked one question at a time', async () => {
    const net = internet({ 'a-one.com': { ns: null }, 'a-two.com': { ns: null }, 'a-three.com': { ns: null } }, 20);
    await Promise.all(['a-one.com', 'a-two.com', 'a-three.com'].map((x) => d.checkDomain(x, 1)));
    expect(asked.rdap.length).toBe(3);
    expect(net.mostAtOnce()).toBe(1);
  });
});

describe('the card', () => {
  test('a site on a private address is not looked up', async () => {
    const site = await createSite({ domain: 'clipfen.local', timezone: 'UTC' });
    internet({});
    expect((await d.domainsView(site)).status).toBe('private');
    expect(asked.ns).toEqual([]);
  });

  test('first look starts the checks; the answers say yours, a copy with your script, for sale, live, free', async () => {
    const site = await createSite({ domain: 'clipfen.com', timezone: 'UTC', name: 'Clipfen' });
    await changeNames(site.id, ['Clipfen']);
    internet({
      'clipfen.com': {
        ns: ['ns1.host.test'],
        rdap: record('2020-01-01T00:00:00Z', 'R'),
        page: { status: 200, text: '<title>Clipfen</title>' },
      },
      'clipfen.io': {
        ns: ['ns1.host.test'],
        page: { status: 200, url: 'https://clipfen.com/', text: '<title>Clipfen</title>' },
      },
      'clipfen.app': {
        ns: ['ns1.host.test'],
        page: {
          status: 200,
          text: `<title>Clipfen</title><script defer data-site="clipfen.com" src="https://x/js/rt.js"></script>`,
        },
      },
      'clipfen.net': { ns: ['ns1.parkingcrew.net'], page: { status: 200, text: '<title>clipfen.net</title>' } },
      'clipfen.ai': {
        ns: ['ns1.host.test'],
        page: { status: 200, text: '<title>Clipfen AI — a different company</title>' },
      },
      'clipfen.dev': { ns: ['ns1.host.test'] },
    });
    const first = await d.domainsView(site, Date.now());
    expect(first.status).toBe('checking');
    expect(first.label).toBe('clipfen');
    await d.drainDomains();
    const v = await d.domainsView(site);
    const kind = (x: string) => v.rows.find((r) => r.domain === x)?.kind;
    expect(v.status).toBe('done');
    expect(kind('clipfen.com')).toBe('yours');
    expect(kind('clipfen.io')).toBe('yours');
    expect(kind('clipfen.app')).toBe('script');
    expect(kind('clipfen.net')).toBe('sale');
    expect(kind('clipfen.ai')).toBe('live');
    expect(kind('clipfen.dev')).toBe('empty');
    expect(kind('clipfen.xyz')).toBe('free');
    expect(v.rows.find((r) => r.domain === 'clipfen.ai')?.title).toBe('Clipfen AI — a different company');
    expect(v.taken).toBe(6);
    expect(v.sale).toBe(1);
    expect(v.checked).toBe(v.total);

    // A fresh answer is not asked again.
    internet({});
    await d.domainsView(site);
    await d.drainDomains();
    expect(asked.ns).toEqual([]);

    // The owner: the .ai one is theirs after all; the .dev one is not related.
    await d.markDomain(site.id, 'clipfen.ai', 'mine');
    await d.markDomain(site.id, 'clipfen.dev', 'hide');
    const after = await d.domainsView(site);
    expect(after.rows.find((r) => r.domain === 'clipfen.ai')?.kind).toBe('yours');
    expect(after.rows.some((r) => r.domain === 'clipfen.dev')).toBe(false);
    expect(after.hidden).toBe(1);
    await d.markDomain(site.id, 'clipfen.dev', null);
    expect((await d.domainsView(site)).hidden).toBe(0);

    // A deleted site takes what its owner said with it; what a domain is stays for everyone.
    const { purgeAppData } = await import('../sites/purge');
    await purgeAppData(site.id);
    expect(await db.get('SELECT 1 AS x FROM site_domains WHERE site_id = ?', site.id)).toBeNull();
    expect(await db.get("SELECT 1 AS x FROM domain_checks WHERE domain = 'clipfen.ai'")).not.toBeNull();
  });

  test('an answer we could not read is tried again after a day, a clear one after a week', async () => {
    const site = await createSite({ domain: 'retry-name.com', timezone: 'UTC' });
    await changeNames(site.id, ['Retryname']);
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    await db.run(
      "INSERT INTO domain_checks (domain, registered, checked_at) VALUES ('retryname.io', 'unknown', ?), ('retryname.de', 'yes', ?)",
      t0,
      t0,
    );
    internet({});
    await d.domainsView(site, t0 + 2 * 86_400_000);
    await d.drainDomains();
    expect(asked.ns).toContain('retryname.io');
    expect(asked.ns).not.toContain('retryname.de');
  });
});

describe('a name somebody just took', () => {
  const DAY = 86_400_000;
  const T0 = Date.parse('2026-12-01T03:00:00Z');
  /** The small line stamps its answers with the real clock; these were learned at T0. */
  const learned = async (name: string) => {
    await d.drainDomains();
    await db.run(
      "UPDATE domain_checks SET checked_at = ?, free_at = CASE WHEN registered = 'no' THEN ?::bigint END WHERE domain LIKE ?",
      T0,
      T0,
      `%${name}%`,
    );
  };
  const site = async (name: string) => {
    const s = await createSite({ domain: `${name.toLowerCase()}-app.com`, timezone: 'UTC' });
    await changeNames(s.id, [name]);
    return s;
  };

  test("the first night only learns what is there; a registration after it is news, with the registry's date", async () => {
    const s = await site('Paperkite');
    internet({ 'paperkite.net': { ns: ['ns1.host.test'], rdap: record('2019-05-01T00:00:00Z', 'Old') } });
    expect(await d.newNames(s, T0)).toEqual([]);
    await learned('paperkite');
    expect(await d.newNames(s, T0 + DAY)).toEqual([]);

    internet({
      'paperkite.net': { ns: ['ns1.host.test'], rdap: record('2019-05-01T00:00:00Z', 'Old') },
      'getpaperkite.com': {
        ns: ['ns1.host.test'],
        rdap: record('2026-12-02T10:00:00Z', 'New'),
        page: { status: 200, text: '<title>Paperkite sign in</title>' },
      },
      // This ending has no public record: that it was free yesterday is what we know.
      'paperkite.io': { ns: ['ns1.host.test'] },
      // No clear answer from DNS is not a registration.
      'paperkite.dev': { ns: null },
    });
    const now = T0 + 2 * DAY;
    expect(await d.newNames(s, now)).toEqual([
      {
        domain: 'getpaperkite.com',
        created_at: Date.parse('2026-12-02T10:00:00Z'),
        free_at: expect.any(Number),
        kind: 'live',
      },
      { domain: 'paperkite.io', created_at: null, free_at: expect.any(Number), kind: 'empty' },
    ]);
    // Only the names taken now are opened; the registry is asked about the one it knows.
    expect(asked.page.every((u) => /getpaperkite\.com|paperkite\.io/.test(u))).toBe(true);
    expect(asked.rdap).toEqual(['https://rdap.example-registry.test/v1/domain/getpaperkite.com']);
    expect(
      (await d.domainsView(s, now)).rows
        .filter((r) => r.fresh)
        .map((r) => r.domain)
        .sort(),
    ).toEqual(['getpaperkite.com', 'paperkite.io']);

    // "Not related" and "That's mine" end it, and after two weeks it is no news anyway.
    await d.markDomain(s.id, 'paperkite.io', 'hide');
    expect((await d.newNames(s, now + 1000)).map((n) => n.domain)).toEqual(['getpaperkite.com']);
    expect(await d.newNames(s, now + 15 * DAY)).toEqual([]);
  });

  test('two customers with the same name both hear of it', async () => {
    const [a, b] = [await site('Tidepool'), await createSite({ domain: 'tidepool-two.com', timezone: 'UTC' })];
    await changeNames(b.id, ['Tidepool']);
    internet({});
    await d.newNames(a, T0);
    await learned('tidepool');
    await d.newNames(a, T0 + DAY);
    internet({ 'tidepoolhq.com': { ns: ['ns1.host.test'], rdap: record('2026-12-02T10:00:00Z', 'New') } });
    expect((await d.newNames(a, T0 + 2 * DAY)).map((n) => n.domain)).toEqual(['tidepoolhq.com']);
    const before = asked.ns.length;
    expect((await d.newNames(b, T0 + 2 * DAY + 3_600_000)).map((n) => n.domain)).toEqual(['tidepoolhq.com']);
    // The second one costs no question at all.
    expect(asked.ns.length).toBe(before);
  });

  test("the owner's own new address is not news", async () => {
    const s = await site('Lanternly');
    internet({});
    await d.newNames(s, T0);
    await learned('lanternly');
    internet({
      'lanternly.app': {
        ns: ['ns1.host.test'],
        rdap: record('2026-12-02T10:00:00Z', 'New'),
        page: { status: 200, url: 'https://lanternly-app.com/', text: '<title>Lanternly</title>' },
      },
    });
    expect(await d.newNames(s, T0 + 2 * DAY)).toEqual([]);
  });
});
