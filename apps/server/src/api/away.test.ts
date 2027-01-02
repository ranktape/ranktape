import { beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { config } from '../config';
import { createSite, db, type Site } from '../db/app';
import { createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { purgeAppData } from '../sites/purge';
import {
  AWAY_MS,
  AWAY_SQL,
  LONGEST_MS,
  SHOWN_MS,
  awayFor,
  forgetAway,
  nextLook,
  noteLook,
  windowOf,
  type Look,
} from './away';
import { OPENED_PAGE } from '../analytics/counted';

/**
 * "Since you last looked": said once, when someone comes back after an hour or more, about the time they were
 * away.
 */

const HOUR = 3_600_000;
const t0 = Date.UTC(2026, 10, 13, 12, 30);
const site = { id: 'away-site', timezone: 'Asia/Kolkata' } as Site;
const counted =
  (a_visitors: number, a_sales = 0, a_revenue = 0, a_ai = 0) =>
  async () => [{ a_visitors, a_sales, a_revenue, a_ai }];

beforeEach(forgetAway);

describe('coming back', () => {
  test('the first look ever has nothing to compare with', () => {
    const look = nextLook(null, t0);
    expect(look).toEqual({ active_at: t0, since_at: null, back_at: null });
    expect(windowOf(look, t0)).toBeNull();
  });

  test('looks less than an hour apart are one sitting; after an hour away the window is the time away', () => {
    let look = nextLook(null, t0);
    look = nextLook(look, t0 + 20 * 60_000);
    look = nextLook(look, t0 + 70 * 60_000);
    expect(look).toEqual({ active_at: t0 + 70 * 60_000, since_at: null, back_at: null });
    const back = t0 + 70 * 60_000 + 3 * HOUR;
    look = nextLook(look, back);
    expect(look).toEqual({ active_at: back, since_at: t0 + 70 * 60_000, back_at: back });
    expect(windowOf(look, back)).toEqual({ from: t0 + 70 * 60_000, to: back, long: false });
    // exactly an hour counts
    expect(nextLook({ active_at: t0, since_at: null, back_at: null }, t0 + AWAY_MS).back_at).toBe(t0 + AWAY_MS);
    expect(nextLook({ active_at: t0, since_at: null, back_at: null }, t0 + AWAY_MS - 1).back_at).toBeNull();
  });

  test('a reload says the same thing, for half an hour; then the line is gone until they are away again', () => {
    const back = t0 + 5 * HOUR;
    let look = nextLook({ active_at: t0, since_at: null, back_at: null }, back);
    look = nextLook(look, back + 2 * 60_000);
    look = nextLook(look, back + 25 * 60_000);
    // the window did not move with the reloads
    expect(windowOf(look, back + 25 * 60_000)).toEqual({ from: t0, to: back, long: false });
    expect(windowOf(look, back + SHOWN_MS)).toBeNull();
    // still working an hour and a half later, never away for an hour: nothing new is said
    look = nextLook(look, back + 55 * 60_000);
    look = nextLook(look, back + 100 * 60_000);
    expect(look.back_at).toBe(back);
    expect(windowOf(look, back + 100 * 60_000)).toBeNull();
    // away again: a new window, from the last look
    const again = back + 100 * 60_000 + 9 * HOUR;
    look = nextLook(look, again);
    expect(windowOf(look, again)).toEqual({ from: back + 100 * 60_000, to: again, long: false });
  });

  test('away for months: told about the last 30 days, and told so', () => {
    const back = t0 + 200 * 86_400_000;
    const look = nextLook({ active_at: t0, since_at: null, back_at: null }, back);
    expect(windowOf(look, back)).toEqual({ from: back - LONGEST_MS, to: back, long: true });
  });
});

describe('what they are told', () => {
  const look: Look = { active_at: t0 + 5 * HOUR, since_at: t0, back_at: t0 + 5 * HOUR };

  test("the numbers of the time away, with the days to open in the site's own time zone", async () => {
    const asked: Array<Record<string, unknown>> = [];
    const run = async (sql: string, params: Record<string, unknown>) => {
      asked.push(params);
      expect(sql).toBe(AWAY_SQL);
      return [{ a_visitors: '42', a_sales: 1, a_revenue: 29, a_ai: 3 }];
    };
    const a = await awayFor(site, look, t0 + 5 * HOUR + 1000, run);
    // 12:30 UTC is 18:00 in India, and five hours later it is 23:00 the same day
    expect(a).toEqual({
      since: t0,
      back: t0 + 5 * HOUR,
      from_day: '2026-11-13',
      to_day: '2026-11-13',
      visitors: 42,
      sales: 1,
      revenue: 29,
      ai: 3,
      long: false,
    });
    expect(asked[0]).toEqual({ site: 'away-site', from: '2026-11-13 12:30:00.000', to: '2026-11-13 17:30:00.000' });
    // a window that is over can't change: a reload doesn't count it again
    await awayFor(site, { ...look, active_at: look.active_at + 60_000 }, t0 + 5 * HOUR + 61_000, run);
    expect(asked).toHaveLength(1);
    // across midnight in India the two days differ
    const late = await awayFor(
      site,
      { active_at: t0 + 8 * HOUR, since_at: t0, back_at: t0 + 8 * HOUR },
      t0 + 8 * HOUR,
      counted(5),
    );
    expect(late).toMatchObject({ from_day: '2026-11-13', to_day: '2026-11-14' });
  });

  test('nothing happened, or nothing to compare with: nothing is said', async () => {
    expect(await awayFor(site, look, t0 + 5 * HOUR, counted(0))).toBeNull();
    expect(await awayFor(site, { active_at: t0, since_at: null, back_at: null }, t0, counted(9))).toBeNull();
    expect(await awayFor(site, look, t0 + 5 * HOUR + SHOWN_MS, counted(9))).toBeNull();
    // a sale with no visit (a renewal) is still worth saying
    forgetAway();
    expect(await awayFor(site, look, t0 + 5 * HOUR, counted(0, 2, 58))).toMatchObject({
      visitors: 0,
      sales: 2,
      revenue: 58,
    });
  });

  test('a site too large to count in time, or a fault, never breaks the dashboard, and the next look asks again', async () => {
    let asked = 0;
    const slow = async () => {
      asked++;
      throw Object.assign(new Error('Timeout exceeded'), { code: '159' });
    };
    expect(await awayFor(site, look, t0 + 5 * HOUR, slow)).toBeNull();
    expect(await awayFor(site, look, t0 + 5 * HOUR, slow)).toBeNull();
    expect(asked).toBe(2);
    expect(await awayFor(site, look, t0 + 5 * HOUR, counted(7))).toMatchObject({ visitors: 7 });
  });

  test('the question never names a result after a real column, counts like the dashboard, and gives up by itself', () => {
    const columns = [
      'site_id',
      'ts',
      'type',
      'visitor_id',
      'session_id',
      'revenue',
      'channel',
      'source',
      'visitors',
      'sales',
    ];
    const aliases = [...AWAY_SQL.matchAll(/\bAS\s+([a-z_]+)\b/gi)].map((m) => m[1]!.toLowerCase());
    expect(aliases).toEqual(['a_visitors', 'a_sales', 'a_revenue', 'a_ai']);
    for (const a of aliases) expect(columns).not.toContain(a);
    expect(AWAY_SQL).toContain(`uniqIf(visitor_id, ${OPENED_PAGE})`);
    expect(AWAY_SQL).toContain("countIf(type = 'revenue' AND revenue > 0)");
    expect(AWAY_SQL).toContain('max_execution_time');
    expect(AWAY_SQL).toContain('site_id = {site:String}');
  });
});

describe('who has a "last time"', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const stamp = Date.now().toString(36);
  const looks = (siteId: string) =>
    db.all<{ user_id: string; active_at: number; since_at: number | null; back_at: number | null }>(
      'SELECT user_id, active_at, since_at, back_at FROM site_looks WHERE site_id = ?',
      siteId,
    );

  test('a signed-in person does; a key, a stranger and a share link do not', async () => {
    const user = await createUser({ email: `away-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', user.id);
    const s = await createSite({ domain: `away-${stamp}.example.com`, teamId: team.id });
    const { key } = await createApiKey(team.id, 'My AI', 'read', user.id);
    const cookie = `rt_s=${await createSession(user.id)}`;
    const ask = async (headers: Record<string, string>, path = `/api/sites/${s.id}/away`) => {
      const res = await app.request(path, { headers });
      return { status: res.status, json: (await res.json().catch(() => undefined)) as unknown };
    };

    // An AI or a computer asking is not the owner looking.
    expect(await ask({ Authorization: `Bearer ${key}` })).toEqual({ status: 200, json: null });
    expect((await ask({})).status).toBe(401);
    expect(await looks(s.id)).toEqual([]);

    // The owner's first look: nothing to say yet, and the look is written down.
    expect(await ask({ Cookie: cookie, Origin: config.appOrigin })).toEqual({ status: 200, json: null });
    const first = await looks(s.id);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ user_id: user.id, since_at: null, back_at: null });

    // Looking again a moment later is the same look.
    await ask({ Cookie: cookie, Origin: config.appOrigin });
    expect((await looks(s.id))[0]!.active_at).toBe(first[0]!.active_at);

    // Three hours later (the record is moved back, as if): this look is "coming back".
    const before = Date.now() - 3 * HOUR;
    await db.run('UPDATE site_looks SET active_at = ? WHERE site_id = ?', before, s.id);
    const back = await noteLook(user.id, s.id);
    expect(back.since_at).toBe(before);
    expect(Number((await looks(s.id))[0]!.since_at)).toBe(before);
    expect(windowOf(back, Date.now())).toMatchObject({ from: before, long: false });
  });

  test('the record goes with the website, and with the person', async () => {
    const user = await createUser({ email: `away-gone-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', user.id);
    const a = await createSite({ domain: `away-a-${stamp}.example.com`, teamId: team.id });
    const b = await createSite({ domain: `away-b-${stamp}.example.com`, teamId: team.id });
    await noteLook(user.id, a.id);
    await noteLook(user.id, b.id);
    await purgeAppData(a.id);
    expect(await looks(a.id)).toEqual([]);
    expect(await looks(b.id)).toHaveLength(1);
    await deleteAccount(user);
    expect(await db.all('SELECT 1 AS n FROM site_looks WHERE user_id = ?', user.id)).toEqual([]);
  });
});
