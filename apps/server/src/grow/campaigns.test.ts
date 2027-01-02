import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db } from '../db/app';
import { purgeSiteData } from '../sites/purge';
import { HttpError } from '../lib/http';
import {
  assemble,
  brickLabel,
  brickSql,
  campaignDays,
  checkCampaign,
  dayNumber,
  paceOf,
  type Campaign,
} from './campaigns';

const good = {
  goal: '  Get named by   ChatGPT ',
  measure: 'people',
  target: 300,
  starts: '2026-12-01',
  ends: '2026-12-31',
  bricks: [
    { kind: 'channel', value: 'ai_search' },
    { kind: 'entry_path', value: '/vs/notion' },
  ],
};
const why = (x: unknown) => {
  try {
    checkCampaign(x);
    return 'accepted';
  } catch (e) {
    expect(e).toBeInstanceOf(HttpError);
    return (e as Error).message;
  }
};

describe('a campaign: a goal, a few blocks, one result', () => {
  test('what is sent is tidied, and every mistake says what to fix', () => {
    expect(checkCampaign(good)).toEqual({
      goal: 'Get named by ChatGPT',
      measure: 'people',
      target: 300,
      starts: '2026-12-01',
      ends: '2026-12-31',
      bricks: [
        { kind: 'channel', value: 'ai_search' },
        { kind: 'entry_path', value: '/vs/notion' },
      ],
    });
    expect(checkCampaign({ ...good, measure: undefined }).measure).toBe('people');
    expect(why({ ...good, goal: '   ' })).toContain('what the campaign is for');
    expect(why({ ...good, goal: 'x'.repeat(141) })).toContain('140');
    expect(why({ ...good, measure: 'clicks' })).toContain('people');
    expect(why({ ...good, target: 0 })).toContain('whole number');
    expect(why({ ...good, target: 2.5 })).toContain('whole number');
    expect(why({ ...good, starts: '2026-02-30' })).toContain('days like');
    expect(why({ ...good, ends: '2026-11-30' })).toContain('after the first');
    expect(why({ ...good, ends: '2027-05-30' })).toContain('180');
    expect(why({ ...good, ends: '2027-05-29' })).toBe('accepted');
    expect(why({ ...good, bricks: [] })).toContain('at least one');
    expect(
      why({ ...good, bricks: Array.from({ length: 7 }, (_, i) => ({ kind: 'source', value: `S${i}` })) }),
    ).toContain('At most 6');
    expect(why({ ...good, bricks: [{ kind: 'country', value: 'IN' }] })).toContain('kind');
    expect(why({ ...good, bricks: [{ kind: 'channel', value: 'telepathy' }] })).toContain('telepathy');
    expect(
      why({
        ...good,
        bricks: [
          { kind: 'source', value: 'Reddit' },
          { kind: 'source', value: ' Reddit ' },
        ],
      }),
    ).toContain('twice');
    expect(why(null)).toContain('Send');
  });

  test('a block reads as a door: the channel by name, a source, a page, a tagged link', () => {
    expect(brickLabel({ kind: 'channel', value: 'ai_search' })).toBe('AI Search');
    expect(brickLabel({ kind: 'source', value: 'Reddit' })).toBe('From Reddit');
    expect(brickLabel({ kind: 'entry_path', value: '/pricing' })).toBe('Landed on /pricing');
    expect(brickLabel({ kind: 'utm_campaign', value: 'launch' })).toBe('Link tagged “launch”');
  });

  test('the first block a row fits wins; values only ever go in as parameters', () => {
    const { expr, params } = brickSql([
      { kind: 'source', value: "Reddit'); DROP TABLE events; --" },
      { kind: 'entry_path', value: '/vs/notion' },
    ]);
    expect(expr).toBe('multiIf(source = {cb0:String}, 0, entry_path = {cb1:String}, 1, 255)');
    expect(params).toEqual({ cb0: "Reddit'); DROP TABLE events; --", cb1: '/vs/notion' });
    expect(() => brickSql([{ kind: 'country' as never, value: 'IN' }])).toThrow();
  });

  test("a campaign's result is exactly the sum of its blocks', in the campaign and before it", () => {
    const c: Campaign = {
      ...checkCampaign({
        ...good,
        bricks: [
          { kind: 'channel', value: 'ai_search' },
          { kind: 'source', value: 'Reddit' },
          { kind: 'utm_campaign', value: 'launch' },
        ],
      }),
      id: 'c1',
      createdAt: 0,
    };
    const r = assemble(
      c,
      [
        { w: 1, b: 0, n: 120 },
        { w: 1, b: 1, n: 45 },
        { w: 0, b: 0, n: 80 },
        { w: 0, b: 2, n: 3 },
      ],
      [
        { w: 1, b: 0, sales: 4, money: 196.1 },
        { w: 1, b: 2, sales: 1, money: 49.05 },
        { w: 0, b: 1, sales: 2, money: -10 },
      ],
    );
    expect(r.bricks.map((b) => [b.label, b.people, b.sales, b.money])).toEqual([
      ['AI Search', 120, 4, 196.1],
      ['From Reddit', 45, 0, 0],
      ['Link tagged “launch”', 0, 1, 49.05],
    ]);
    const sum = (k: 'people' | 'sales' | 'money', before = false) =>
      r.bricks.reduce((s, b) => s + (before ? b.before : b)[k], 0);
    expect(r.total).toEqual({
      people: sum('people'),
      sales: sum('sales'),
      money: Math.round(sum('money') * 100) / 100,
    });
    expect(r.total).toEqual({ people: 165, sales: 5, money: 245.15 });
    expect(r.before).toEqual({ people: sum('people', true), sales: sum('sales', true), money: sum('money', true) });
    expect(r.before).toEqual({ people: 83, sales: 2, money: -10 });
  });

  test("its days follow the site's clock: waiting, day N of M, then over", () => {
    const c = { starts: '2026-12-01', ends: '2026-12-31' };
    // 30 Nov 19:00 UTC is already 1 Dec 00:30 in India, and still 30 Nov in Los Angeles.
    const t = Date.UTC(2026, 10, 30, 19, 0);
    expect(campaignDays(c, 'Asia/Kolkata', t)).toEqual({ state: 'running', day: 1, days: 31 });
    expect(campaignDays(c, 'America/Los_Angeles', t)).toEqual({ state: 'waiting', day: 0, days: 31 });
    expect(campaignDays(c, 'UTC', Date.UTC(2026, 11, 23, 12))).toEqual({ state: 'running', day: 23, days: 31 });
    expect(campaignDays(c, 'UTC', Date.UTC(2027, 0, 1, 0, 0, 1))).toEqual({ state: 'over', day: 31, days: 31 });
    expect(dayNumber('2026-12-01')! - dayNumber('2026-11-30')!).toBe(1);
  });

  test('at this rate: a straight line, and nothing before two days have passed', () => {
    const D = 86_400_000;
    expect(paceOf(50, D, 30 * D)).toBeNull();
    expect(paceOf(100, 10 * D, 30 * D)).toBe(300);
    expect(paceOf(100, 30 * D, 30 * D)).toBeNull();
  });
});

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
async function workspace(tag: string) {
  const owner = await createUser({ email: `${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const viewer = await createUser({ email: `${tag}-viewer-${stamp}@example.com`, password: 'a long test password' });
  await db.run(
    "INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    team.id,
    viewer.id,
    Date.now(),
  );
  return { site, owner: `rt_s=${await createSession(owner.id)}`, viewer: `rt_s=${await createSession(viewer.id)}` };
}
const ask = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
type Listed = {
  campaigns: Array<{
    id: string;
    goal: string;
    target: number;
    state?: string;
    day?: number;
    total?: { people: number };
    failed?: boolean;
    bricks: unknown[];
  }>;
};

describe('campaigns on the screen', () => {
  test('one is started, read back waiting for its first day, changed, and deleted', async () => {
    const w = await workspace('camp');
    const path = `/api/sites/${w.site.id}/campaigns`;
    const made = await ask(w.owner, 'POST', path, { ...good, starts: day(3), ends: day(30) });
    expect(made.status).toBe(200);
    const { id } = (await made.json()) as { id: string };
    let got = (await (await ask(w.owner, 'GET', path)).json()) as Listed;
    expect(got.campaigns).toHaveLength(1);
    expect(got.campaigns[0]).toMatchObject({
      id,
      goal: 'Get named by ChatGPT',
      state: 'waiting',
      day: 0,
      total: { people: 0 },
    });
    expect(got.campaigns[0]!.failed).toBeUndefined();
    expect(
      (await ask(w.owner, 'PUT', `${path}/${id}`, { ...good, target: 500, starts: day(3), ends: day(30) })).status,
    ).toBe(200);
    got = (await (await ask(w.owner, 'GET', path)).json()) as Listed;
    expect(got.campaigns[0]!.target).toBe(500);
    expect((await ask(w.owner, 'DELETE', `${path}/${id}`)).status).toBe(200);
    expect((await ask(w.owner, 'DELETE', `${path}/${id}`)).status).toBe(404);
    expect((await ask(w.owner, 'PUT', `${path}/${id}`, good)).status).toBe(404);
    got = (await (await ask(w.owner, 'GET', path)).json()) as Listed;
    expect(got.campaigns).toHaveLength(0);
  });

  test('a viewer can read campaigns but not start, change or delete one; a bad one is refused', async () => {
    const w = await workspace('campview');
    const path = `/api/sites/${w.site.id}/campaigns`;
    const { id } = (await (await ask(w.owner, 'POST', path, good)).json()) as { id: string };
    expect((await ask(w.viewer, 'GET', path)).status).toBe(200);
    expect((await ask(w.viewer, 'POST', path, good)).status).toBe(403);
    expect((await ask(w.viewer, 'PUT', `${path}/${id}`, good)).status).toBe(403);
    expect((await ask(w.viewer, 'DELETE', `${path}/${id}`)).status).toBe(403);
    expect((await ask(w.owner, 'POST', path, { ...good, bricks: [] })).status).toBe(400);
    expect((await ask(w.owner, 'POST', path, 'not json')).status).toBe(400);
  });

  test('twenty at most, and deleting the site deletes its campaigns', async () => {
    const w = await workspace('camppurge');
    const path = `/api/sites/${w.site.id}/campaigns`;
    for (let i = 0; i < 20; i++)
      expect((await ask(w.owner, 'POST', path, { ...good, goal: `Goal ${i}` })).status).toBe(200);
    const over = await ask(w.owner, 'POST', path, good);
    expect(over.status).toBe(400);
    expect(((await over.json()) as { error: string }).error).toContain('At most 20');
    await purgeSiteData(w.site.id).catch(() => undefined);
    expect(
      Number((await db.get<{ n: number }>('SELECT count(*) AS n FROM campaigns WHERE site_id = ?', w.site.id))?.n),
    ).toBe(0);
  });
});
