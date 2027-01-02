import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SiftRow } from '@ranktape/shared/src/sift';
import { BOX, tinyMap } from '../../../../packages/engine/src/gapmap.testing';

const { createSite, updateSite } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { normalizeProfile } = await import('./profile');
const { library, ours } = await import('./traffic');
const { buyersOf, checkKeywords, outside, seenOf, spotsView, thingsOf } = await import('./spots');
type Site = import('../db/app').Site;

/** Open spots, on a web counted by hand. Google's box, Search Console and the visits are played. */
const dir = mkdtempSync(join(tmpdir(), 'spots-'));
writeFileSync(join(dir, 'tiny.map'), tinyMap());
const was = { map: process.env.RANKTAPE_MAP, outside: { ...outside }, signals: ours.signals };
process.env.RANKTAPE_MAP = join(dir, 'tiny.map');
afterAll(() => {
  if (was.map === undefined) delete process.env.RANKTAPE_MAP;
  else process.env.RANKTAPE_MAP = was.map;
  Object.assign(outside, was.outside);
  ours.signals = was.signals;
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
let asked: string[] = [];
let sales: Array<{ page: string; sales: number }> = [];
let searches: SiftRow[] | null = null;
const row = (q: string, shown: number, place: number, page = '/', more: Partial<SiftRow> = {}): SiftRow => ({
  q,
  page,
  pages: 1,
  place,
  shown,
  clicks: 0,
  before: null,
  ...more,
});
async function shop(sells: string | null): Promise<Site> {
  const owner = await createUser({
    email: `spots-${Date.now()}-${++n}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam(`Spots ${n}`, owner.id);
  const site = await createSite({ name: 'Snapbill', domain: `snapbill-${n}.example`, teamId: team.id });
  if (sells)
    await library.write(
      site.id,
      'profile',
      normalizeProfile(
        site,
        { oneLine: 'Invoices', areas: [{ name: sells }, { name: 'crm' }] },
        'ai',
        undefined,
        Date.now(),
      ),
    );
  const settings = { ...site.settings, market: { country: 'US', language: 'en' } };
  await updateSite(site.id, { settings });
  return { ...site, settings };
}
beforeEach(() => {
  asked = [];
  sales = [];
  searches = null;
  outside.map = was.outside.map;
  outside.suggest = () => async (q: string) => (asked.push(q), BOX[q] ?? []);
  outside.searches = async () => searches;
  ours.signals = async () =>
    sales.map((s) => ({ page: s.page, sales: s.sales, fromSearch: 9, fromAi: 1, leftFast: 0 }));
});
const names = (list: Array<{ search: string }>) => list.map((x) => x.search);

describe('open spots', () => {
  test('from what the owner’s AI wrote down to what people type and few have made, kept for the next time', async () => {
    const site = await shop('invoicing app');
    const v = await spotsView(site, { start: true, wait: true });
    expect(v).toMatchObject({ on: true, busy: false, why: '', things: ['invoicing app', 'crm'] });
    expect(v.spots!.open[0]).toEqual({ search: 'invoicing app for couples', often: 3, sites: 0 });
    expect(v.spots!.open).toContainEqual({ search: 'best invoice app for vets', often: 2, sites: 3 });
    expect(names(v.spots!.crowded)).toEqual(['invoicing app for freelancers', 'invoicing app for contractors']);
    expect(asked).toHaveLength(30);
    expect((await spotsView(site, { start: true, wait: true })).spots!.at).toBe(v.spots!.at);
    expect(asked).toHaveLength(30);
  });

  test('what Google shows them for already comes first: few have the page, and theirs is about something else', async () => {
    const site = await shop('invoicing app');
    searches = [
      row('snapbill invoicing', 900, 1, '/', { mine: true }),
      row('invoicing app for freelancers', 800, 30),
      row('invoice app for roofers', 60, 18, 'snapbill.example/pricing'),
      row('best invoicing software for a roofer', 20, 10, '/pricing'),
      row('invoicing app for couples', 40, 12, '/blog/invoicing-app-for-couples-guide'),
      row('invoicing app for teens', 30, 2),
      row('invoicing app for vets', 3, 40),
      row('invoicing zyxwans', 90, 9),
    ];
    const { spots } = await spotsView(site, { start: true, wait: true });
    expect(spots!.near).toEqual([
      { search: 'invoice app for roofers', often: null, sites: 0, shown: { times: 80, place: 16, page: '/pricing' } },
    ]);
    // What is typed and shown says so on its own line.
    expect(spots!.open.find((s) => /vets/.test(s.search))!.shown).toEqual({ times: 3, place: 40, page: '/' });
  });

  test('a customer with a page here isn’t named again; for another thing they sell, whoever paid comes first', async () => {
    const site = await shop('invoicing app');
    sales = [
      { page: '/for/vets', sales: 4 },
      { page: '/for/couples', sales: 0 },
      { page: '/pricing', sales: 9 },
    ];
    expect(await buyersOf(site)).toEqual({
      buyers: [
        { who: 'vets', sales: 4, visits: 10 },
        { who: 'couples', sales: 0, visits: 10 },
      ],
      has: ['vets', 'couples'],
      pages: ['/for/vets', '/for/couples', '/pricing'],
    });
    const { spots } = await spotsView(site, { start: true, wait: true });
    expect(names(spots!.open).join()).not.toMatch(/vets|couples/);
    outside.suggest = () => async (q) =>
      (BOX[q.replace(/^crm/, 'invoicing app')] ?? []).map((s) => s.replace(/invoic\w+ (app|software)/, 'crm'));
    const other = await spotsView(site, { thing: 'CRM', start: true, wait: true });
    expect(other.spots!.open[0]).toMatchObject({ search: 'best crm for vets', paid: true });
    expect(names(other.spots!.open)).toContain('crm for couples');
    // And it stays on that one when the screen is opened again.
    expect((await spotsView(site, { start: true, wait: true })).spots!.thing).toBe('crm');
  });

  test('only who may change things starts it, and two at once ask Google once', async () => {
    const site = await shop('invoicing app');
    expect(await spotsView(site)).toMatchObject({ busy: false, spots: null });
    expect(asked).toEqual([]);
    const [a, b] = await Promise.all([
      spotsView(site, { start: true, wait: true }),
      spotsView(site, { start: true, wait: true }),
    ]);
    expect(asked).toHaveLength(30);
    expect(a.spots!.at).toBe(b.spots!.at);
  });

  test('nothing known, nothing typed, a silent box, a broken map: each is said, never guessed', async () => {
    const site = await shop(null);
    expect(await thingsOf(site)).toEqual([]);
    expect(await spotsView(site, { start: true, wait: true })).toMatchObject({ busy: false, spots: null, things: [] });
    expect((await spotsView(site, { thing: 'quantum llama', start: true, wait: true })).why).toBe(
      'Google names nothing after “quantum llama”. Say it as a customer would type it.',
    );
    outside.suggest = () => async () => null;
    expect((await spotsView(site, { thing: 'crm', start: true, wait: true })).why).toBe(
      'Google’s box doesn’t answer right now. Try again in a few minutes.',
    );
    outside.map = async () => {
      throw new Error('the file server answered 503');
    };
    expect((await spotsView(site, { thing: 'invoicing app', start: true, wait: true })).why).toBe(
      'The map couldn’t be opened just now. Try again in a minute.',
    );
  });

  test('without the box, what Search Console knows still stands', async () => {
    const site = await shop('invoicing app');
    outside.suggest = () => async () => null;
    searches = [row('invoice app for roofers', 60, 18)];
    const { spots } = await spotsView(site, { start: true, wait: true });
    expect([names(spots!.near), spots!.open]).toEqual([['invoice app for roofers'], []]);
  });

  test('an AI’s own keywords: what nobody types is told apart', async () => {
    const site = await shop('invoicing app');
    const g = (await checkKeywords(site, [
      'invoicing app for vets',
      'invoicing app for freelancers',
      'invoicing app for teens',
    ]))!;
    expect([names(g.open), names(g.crowded), names(g.untyped)]).toEqual([
      ['invoicing app for vets'],
      ['invoicing app for freelancers'],
      ['invoicing app for teens'],
    ]);
  });

  test('a site’s searches are brought together by the page they would take', () => {
    const s = seenOf([
      row('crm dog groomer', 10, 20),
      row('best crm for dog groomers', 30, 40),
      row('crm', 99, 9),
      row('snapbill crm', 50, 1, '/', { mine: true }),
    ]);
    expect([...s.values()].map((x) => [x.search, x.shown.times, x.shown.place])).toEqual([['crm dog groomer', 40, 35]]);
  });
});
