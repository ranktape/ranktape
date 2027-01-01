import { describe, expect, test } from 'bun:test';
import { createSite, db } from '../db/app';
import { createTeam, createUser } from '../auth/accounts';
import { HOUSE_TABLES, SITE_TABLES } from '../sites/purge';
import { makeTicket, packed, readTicket, windows, type Line } from './pack';
import { broughtBefore, readLink, unpack, unpacked } from './unpack';
import { settingsFrom } from './settings';
import { HOUSE_GOES, HOUSE_STAYS, ROWS_GO, ROWS_STAY } from './what';

describe('taking a website along', () => {
  test('every table of a website either goes along or says why it stays', () => {
    const house = HOUSE_TABLES.map((t) => t.split('.').pop()!);
    expect([...HOUSE_GOES.map((t) => t.table), ...Object.keys(HOUSE_STAYS)].sort()).toEqual([...house].sort());
    expect([...ROWS_GO, ...Object.keys(ROWS_STAY)].sort()).toEqual([...SITE_TABLES].sort());
  });

  test('hours are put together until a piece is full, and none is lost', () => {
    const hours = [5, 5, 30, 1, 2, 3].map((n, i) => ({ at: `h${i}`, n }));
    expect(windows(hours, 10)).toEqual([
      { from: 'h0', to: 'h1', n: 10 },
      { from: 'h2', to: 'h2', n: 30 },
      { from: 'h3', to: 'h5', n: 6 },
    ]);
    expect(windows([], 10)).toEqual([]);
  });

  test('only a moving link is taken, whoever wrote it', () => {
    const t = 'a'.repeat(43);
    expect(readLink(` https://app.ranktape.com/api/move/${t}?x=1 `).href).toBe(
      `https://app.ranktape.com/api/move/${t}`,
    );
    for (const bad of [
      '',
      'hello',
      `ftp://x.com/api/move/${t}`,
      `https://a:b@x.com/api/move/${t}`,
      'https://x.com/api/move/short',
      `https://x.com/api/other/${t}`,
    ])
      expect(() => readLink(bad)).toThrow();
  });

  test('settings from elsewhere go through the same checks, and what only a server can say of itself stays out', async () => {
    const site = await createSite({ domain: 'along-settings.com' });
    const key = 'B'.repeat(87);
    const out = settingsFrom(
      {
        movedFrom: ['somebody-else.com'],
        public: true,
        share: { money: true },
        posthog: true,
        plan: 'scale',
        allowedHosts: [' App.Example.com ', ''],
        excludePaths: 'no list',
        excludeIps: ['10.0.0.1'],
        revenueSource: 'server',
        keyPages: '(((',
        privatePaths: ['/admin/', 7, '/admin'],
        rec: { on: true, key, keySince: 5, rate: 40, text: 'hide' },
        market: { country: 'IN' },
        look: { country: 'nowhere' },
        watch: { areas: [{ where: '/dashboard', role: 'Members', count: true, rec: true }], roles: [] },
        widget: 'x',
      },
      site,
    );
    expect(Object.keys(out).sort()).toEqual([
      'allowedHosts',
      'excludeIps',
      'market',
      'privatePaths',
      'revenueSource',
      'watch',
      'widget',
    ]);
    expect(out.allowedHosts).toEqual(['app.example.com']);
    expect(out.privatePaths).toEqual(['/admin']);
    expect(out.watch?.areas[0]).toEqual({ where: '/dashboard', role: 'Members', count: true, rec: true });
    expect(settingsFrom({}, site)).toEqual({});
  });

  test('a link is good for a day, and for its own website only', async () => {
    const site = await createSite({ domain: 'along-ticket.com' });
    const now = Date.now();
    const { link } = await makeTicket(site, 'u', now);
    const token = link.split('/').pop()!;
    expect((await readTicket(token, now + 1000))?.site.id).toBe(site.id);
    expect(await readTicket(token, now + 25 * 3_600_000)).toBeNull();
    expect(await readTicket('b'.repeat(43), now)).toBeNull();
    expect(JSON.stringify(await db.all('SELECT k, v FROM kv'))).not.toContain(token);
  });

  test('the bytes come back as the lines they were, wherever they are cut', async () => {
    const lines: Line[] = [
      { t: 'notes', rows: [{ text: 'ä 日本 \n “x” \u2028 \u2029' }, { text: 'b'.repeat(200_000) }] },
      { end: true, counts: { notes: 2 } },
    ];
    const back: Line[] = [];
    for await (const l of unpacked(
      packed(
        (async function* () {
          yield* lines;
        })(),
      ),
    ))
      back.push(l);
    expect(back).toEqual(lines);
  });

  const said = async (domain: string, ...rest: Line[]) => {
    const user = await createUser({ email: `${domain}@example.com`, password: 'correct horse battery', name: 'A' });
    const team = await createTeam('T', user.id);
    await db.run("UPDATE teams SET plan = 'scale', billing_status = 'active' WHERE id = ?", team.id);
    const site = await createSite({ domain, teamId: team.id });
    const head: Line = {
      ranktape: 1,
      id: 'm1',
      made: 1,
      site: {
        domain,
        name: 'The shop',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        created_at: 1_700_000_000_000,
        settings: {},
      },
      expect: {},
    };
    return {
      site,
      lines: async function* () {
        yield head;
        yield* rest;
      },
    };
  };

  test('a line that breaks before the end brings nothing and may be tried again', async () => {
    const { site, lines } = await said('along-broken.com', { t: 'events', rows: [] });
    await expect(unpack(site, 'x.com', lines())).rejects.toThrow();
    expect(await broughtBefore(site.id)).toBeNull();
  });

  test('another website, a newer RankTape and something else altogether are refused in words', async () => {
    const { site } = await said('along-other.com');
    const head = (over: object): Line =>
      ({
        ranktape: 1,
        id: 'm',
        made: 1,
        site: { domain: 'not-it.com', name: '', timezone: 'UTC', currency: 'USD', created_at: 1, settings: {} },
        expect: {},
        ...over,
      }) as Line;
    const only = (l: unknown) =>
      (async function* () {
        yield l as Line;
      })();
    await expect(unpack(site, 'x', only(head({})))).rejects.toThrow('That link is not-it.com');
    await expect(unpack(site, 'x', only(head({ ranktape: 99 })))).rejects.toThrow('newer');
    await expect(unpack(site, 'x', only({ hello: 1 }))).rejects.toThrow("isn't a website of RankTape");
  });
});
