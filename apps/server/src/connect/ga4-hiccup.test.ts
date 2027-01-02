import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createSite, db, type Site } from '../db/app';
import { integrationFor, saveIntegration, setIntegrationStatus } from '../revenue/integrations';
import { cacheAccessToken } from '../gsc/gsc';
import { WAITS } from '../gsc/patience';
import { chooseProperty, PLATFORMS, readAllDue } from './connect';

/**
 * The same promise as gsc/hiccup.test.ts, for Google Analytics: what passes never ends a connection, and no
 * day is skipped.
 */
const HOUR = 3_600_000;
const real = globalThis.fetch;
// Asked again just as often, without the wait.
const waits = [...WAITS];
beforeAll(() => void WAITS.fill(0));
afterAll(() => void WAITS.splice(0, WAITS.length, ...waits));
// A round reads every website there is: the ones other test files left are not part of this.
beforeAll(async () => void (await db.run("DELETE FROM integrations WHERE provider = 'ga4'")));
afterEach(() => void (globalThis.fetch = real));

const empty = () => Response.json({ reports: [] });
/** Google Analytics' answers for one property, and the days it was asked for. */
function analytics(id: string, answer: (from: string, n: number) => Response | Promise<Response>) {
  const asked: Array<{ from: string; to: string }> = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes(`/properties/${id}:batchRunReports`))
      return before === real ? new Response('{}', { status: 404 }) : before(input, init);
    const r = (
      JSON.parse(String(init?.body)) as {
        requests: Array<{ dateRanges: Array<{ startDate: string; endDate: string }> }>;
      }
    ).requests[0]!.dateRanges[0]!;
    asked.push({ from: r.startDate, to: r.endDate });
    return answer(r.startDate, asked.length);
  }) as unknown as typeof fetch;
  return asked;
}

async function connected(domain: string, property: string, config: Record<string, unknown> = {}): Promise<Site> {
  const site = await createSite({ domain, teamId: null });
  const i = await saveIntegration(site.id, 'ga4', {
    secret: 'refresh',
    config: {
      via: 'google',
      property,
      initialSyncDone: true,
      backTo: '2025-10',
      lastSyncAt: Date.now() - 21 * HOUR,
      ...config,
    },
  });
  await setIntegrationStatus(i.id, 'ok');
  cacheAccessToken(i.id, 'token', 90 * 24 * 3600);
  return site;
}
const now = async (site: Site) => (await integrationFor(site.id, 'ga4'))!;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('Google Analytics keeps its connection through a bad moment', () => {
  test('two bad answers, then a good one: read, and nobody hears of it', async () => {
    const site = await connected('ga-busy.example', '901');
    const asked = analytics('901', (_, n) => (n < 3 ? new Response('{}', { status: 503 }) : empty()));
    await readAllDue();
    expect(asked).toHaveLength(3);
    expect(await now(site)).toMatchObject({ status: 'ok', last_error: null });
    expect(Number((await now(site)).config.lastSyncAt)).toBeGreaterThan(Date.now() - HOUR);
  }, 30_000);

  test('a no is said at once, asked again once a day, and heals by itself', async () => {
    const site = await connected('ga-no.example', '902');
    let allowed = false;
    const asked = analytics('902', () => (allowed ? empty() : new Response('{}', { status: 403 })));
    await readAllDue();
    expect(await now(site)).toMatchObject({ status: 'error' });
    expect(asked).toHaveLength(1);
    allowed = true;
    await readAllDue(Date.now() + HOUR);
    expect(asked).toHaveLength(1);
    await readAllDue(Date.now() + 21 * HOUR);
    expect(await now(site)).toMatchObject({ status: 'ok', last_error: null });
  });

  test('days nobody could read are read later', async () => {
    await connected('ga-gap.example', '903', { lastSyncAt: Date.now() - 50 * 24 * HOUR });
    const asked = analytics('903', empty);
    await readAllDue();
    expect(asked[0]!.from <= dayOf(Date.now() - 51 * 24 * HOUR)).toBe(true);
    expect(asked.at(-1)!.to).toBe(dayOf(Date.now()));
    // No day falls between two questions.
    for (let i = 1; i < asked.length; i++)
      expect(Date.parse(asked[i]!.from) - Date.parse(asked[i - 1]!.to)).toBe(24 * HOUR);
  });

  test('"enough for today" in the middle of the first read: the next round goes on from there', async () => {
    const site = await connected('ga-long.example', '904', { initialSyncDone: false, lastSyncAt: 0, backTo: null });
    let full = true;
    const asked = analytics('904', (_, n) => (full && n > 2 ? new Response('{}', { status: 429 }) : empty()));
    await readAllDue();
    const month = dayOf(Date.now()).slice(0, 7);
    expect((await now(site)).config.backTo).toBe(month);
    expect((await now(site)).status).toBe('ok');
    full = false;
    asked.length = 0;
    await readAllDue();
    // The newest days, then the months before this one: this month was already read.
    expect(asked.slice(1).some((a) => a.from === `${month}-01`)).toBe(false);
    expect((await now(site)).config.initialSyncDone).toBe(true);
  }, 40_000);

  test('another property picked in the middle of a read: the new one is read from the start', async () => {
    const site = await connected('ga-switch.example', '905', {
      initialSyncDone: false,
      lastSyncAt: 0,
      backTo: null,
      choices: [
        { id: '905', name: 'Old' },
        { id: '906', name: 'New' },
      ],
    });
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    const old = analytics('905', async (_, n) => (n === 2 ? (await held, empty()) : empty()));
    const next = analytics('906', empty);
    const reading = readAllDue();
    while (old.length < 2) await Bun.sleep(5);
    // The rows of the old one can't be removed here (no ClickHouse behind these tests), so only the choice is
    // made.
    await chooseProperty(site, PLATFORMS.find((p) => p.id === 'ga4')!, '906').catch(() =>
      saveIntegration(site.id, 'ga4', {
        config: { property: '906', initialSyncDone: false, lastSyncAt: 0, backTo: null },
      }),
    );
    go();
    await reading;
    for (let n = 0; n < 200 && !(await now(site)).config.initialSyncDone; n++) await Bun.sleep(20);
    expect(next.length).toBeGreaterThan(2);
    expect((await now(site)).config).toMatchObject({ property: '906', initialSyncDone: true });
  }, 20_000);
});
