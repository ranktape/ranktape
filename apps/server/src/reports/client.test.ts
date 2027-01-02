import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { periodWords, reportStory, type ReportFacts } from '@ranktape/shared/src/clientReport';

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { sentForTests } = await import('../lib/email');
const r = await import('./client');
const { reportHead } = await import('./client-routes');

/** The client report. */

const facts = (over: Partial<ReportFacts> = {}): ReportFacts => ({
  v: 1,
  domain: 'acme.example',
  name: 'Acme',
  currency: 'INR',
  period: '2026-11',
  from: '2026-11-01',
  to: '2026-11-30',
  days: 30,
  google: {
    clicks: 1204,
    before: 1020,
    shown: 40000,
    shownBefore: 30000,
    to: '2026-11-30',
    daily: [],
    pageOne: 14,
    pageOneBefore: 9,
  },
  visits: { people: 3100, before: 2900, daily: [] },
  money: { made: 98000, before: 71000, orders: 31 },
  climb: [{ q: 'gst invoice', from: 12, to: 4.2, clicks: 80, volume: 33100 }],
  rivals: null,
  ai: { people: 60, before: 41, from: [], named: null },
  work: [],
  ...over,
});

const put = async (siteId: string, f = facts(), words: object = {}, over: { token?: string; period?: string } = {}) => {
  const token = over.token ?? `tok-${siteId}-${Math.random().toString(36).slice(2, 14)}`.replace(/[^\w-]/g, '');
  await db.run(
    'INSERT INTO client_reports (id, site_id, token, period, facts, words, replies, made_at, made_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    `r-${token.slice(-10)}`,
    siteId,
    token,
    over.period ?? f.period,
    JSON.stringify(f),
    JSON.stringify({
      note: 'A good month.',
      by: { name: 'North Studio', site: 'north.example' },
      next: [{ id: 's1', title: 'Make your page better', why: 'It is close.' }],
      hide: ['money'],
      ...words,
    }),
    JSON.stringify({ yes: {}, says: [] }),
    Date.now(),
    'you',
  );
  return (await r.reportByToken(token))!;
};

beforeEach(async () => {
  await db.run('DELETE FROM client_reports');
  await db.run("DELETE FROM sites WHERE domain LIKE '%.example'");
});

describe('what a month says', () => {
  test('up, down and steady are said as they are, and a tiny month gets no percentage', () => {
    expect(reportStory(facts())).toEqual({
      mood: 'up',
      title: 'More people found you on Google',
      line: '1,204 visits from Google, 18% more than the 30 days before.',
    });
    const g = facts().google!;
    expect(reportStory(facts({ google: { ...g, clicks: 700 } }))).toMatchObject({
      mood: 'down',
      title: 'Fewer people found you on Google',
      line: '700 visits from Google, 31% fewer than the 30 days before.',
    });
    expect(reportStory(facts({ google: { ...g, clicks: 1040 } }))).toMatchObject({ mood: 'steady' });
    expect(reportStory(facts({ google: { ...g, clicks: 4, before: 2 } })).line).toBe('4 visits from Google.');
    expect(reportStory(facts({ google: null })).line).toBe('3,100 people came, 7% more than the 30 days before.');
    expect(periodWords(facts())).toBe('November 2026');
    expect(periodWords({ period: '28d', to: '2026-12-21', days: 28 })).toBe('28 days to 21 December 2026');
  });

  test("the climb shows what rose most and what fell, never the site's own name or a search hardly seen", () => {
    const row = (w_query: string, p0: number, p1: number, i0 = 400, i1 = 400) => ({ w_query, c1: 10, i1, i0, p1, p0 });
    const got = r.climbOf(
      [
        row('gst invoice', 12, 4.2),
        row('acme login', 3, 1),
        row('late fee', 8, 14),
        row('rare one', 20, 2, 5, 5),
        row('new one', 0, 7, 0, 200),
        row('same', 5, 5.2),
      ],
      ['Acme'],
      new Map([['gst invoice', { volume: 33100 }]]),
    );
    expect(got.climb.map((c) => [c.q, c.from, c.to])).toEqual([
      ['gst invoice', 12, 4.2],
      ['new one', null, 7],
      ['late fee', 8, 14],
    ]);
    expect(got.climb[0]!.volume).toBe(33100);
    expect([got.pageOne, got.pageOneBefore]).toEqual([3, 2]);
  });

  test('months on offer are over, newest first', () => {
    expect(r.reportPeriods({ timezone: 'Asia/Kolkata' }, Date.parse('2027-01-31T20:00:00Z')).slice(0, 2)).toEqual([
      '2027-01',
      '2026-12',
    ]);
    expect(r.reportPeriods({ timezone: 'UTC' }, Date.parse('2027-01-31T20:00:00Z')).slice(0, 2)).toEqual([
      '2026-12',
      '2026-11',
    ]);
  });

  test('next steps: what is in reach first, one per page, and a page that exists is made better', () => {
    const base = {
      you: null,
      cpc: null,
      wants: null,
      months: [],
      month: null,
      held: 4,
      reach: true,
      difficulty: 10,
      rivals: [{ host: 'rival.example', place: 2, page: '', from: 'seen', at: 1 }],
    };
    const steps = r.stepsFrom({
      racers: [
        { host: 'acme.example', name: 'Acme', you: true },
        { host: 'rival.example', name: 'Rival', you: false },
      ],
      rows: [
        { ...base, q: 'too hard', side: 'theirs', volume: 9000, reach: false, page: null },
        { ...base, q: 'gst bill', side: 'theirs', volume: 1200, page: null },
        { ...base, q: 'gst invoice', side: 'behind', volume: 900, page: '/gst', you: { place: 8.2 } },
        { ...base, q: 'gst invoice format', side: 'behind', volume: 800, page: '/gst', you: { place: 9 } },
        { ...base, q: 'mine', side: 'ahead', volume: 5000, page: '/' },
      ],
    } as never);
    expect(steps.map((s) => s.title)).toEqual([
      'Write the page people look for with “gst bill”',
      'Make your page better for “gst invoice”',
      'Write the page people look for with “too hard”',
    ]);
    expect(steps[1]!.why).toBe('900 searches a month. Rival is at 2, you at 8.');
  });
});

describe('who sees what', () => {
  test('a hidden part is not in the answer at all', async () => {
    const site = await createSite({ domain: 'acme.example' });
    const row = await put(site.id);
    const shown = r.forClient(row)!;
    expect(JSON.stringify(shown)).not.toContain('98000');
    expect(shown.words).not.toHaveProperty('hide');
    const open = r.forClient(await r.writeOn(row, { hide: ['climb', 'ai'] }))!;
    expect(open.facts.money?.made).toBe(98000);
    expect(open.facts.climb).toEqual([]);
    expect(open.facts.ai.people).toBe(0);
  });

  test('what a person writes is kept short and plain, and what they leave out stays', async () => {
    const had = { note: 'old', by: { name: 'A', site: 'a.example' }, next: [], hide: ['money' as const] };
    expect(r.cleanWords({ note: 'x'.repeat(3000) }, had).note).toHaveLength(1200);
    const w = r.cleanWords(
      {
        by: { name: 'North', site: 'https://North.example/about' },
        next: [{ title: '' }, { title: 'Do it', why: 'So' }],
        hide: ['nonsense', 'work'],
      },
      had,
    );
    expect(w).toMatchObject({ note: 'old', by: { name: 'North', site: 'north.example' }, hide: ['work'] });
    expect(w.next).toHaveLength(1);
    expect(r.cleanWords({ by: { name: 'x', site: 'javascript:alert(1)' } }, had).by.site).toBe('');
  });
});

test('two answers at the same moment are both kept, and stay news until somebody of the team looks', async () => {
  const site = await createSite({ domain: 'both.example' });
  const row = await put(site.id, facts(), {
    next: [
      { id: 's1', title: 'One', why: '' },
      { id: 's2', title: 'Two', why: '' },
    ],
  });
  // Both start from the same page: before, the second was written over the first.
  await Promise.all([r.reply(row, { step: 's1' }), r.reply(row, { step: 's2' }), r.reply(row, { says: 'Go!' })]);
  const kept = (await r.reportOf(site.id, row.id))!;
  expect(Object.keys(r.repliesOf(kept).yes).sort()).toEqual(['s1', 's2']);
  expect(r.newReplies(kept)).toMatchObject({ yes: 2, says: [{ text: 'Go!' }] });
  await r.noteRead(kept);
  expect(r.newReplies((await r.reportOf(site.id, row.id))!)).toEqual({ yes: 0, says: [] });
});

test('our name comes off the report when the maker says so', async () => {
  const site = await createSite({ domain: 'own.example' });
  const row = await put(site.id);
  expect(r.forClient(row)!.made).toBe(true);
  expect(r.forClient(await r.writeOn(row, { hide: ['money', 'made'] }))!.made).toBe(false);
});

test('answers that no longer read back are not carried over to another report', async () => {
  const site = await createSite({ domain: 'torn.example' });
  const row = await put(site.id);
  await db.run("UPDATE client_reports SET replies = 'torn' WHERE id = ?", row.id);
  await r.reply((await r.reportOf(site.id, row.id))!, { says: 'Only for this one' });
  const other = await put(site.id, facts({ period: '2026-10' }));
  await db.run("UPDATE client_reports SET replies = 'torn' WHERE id = ?", other.id);
  expect(r.repliesOf((await r.reportOf(site.id, other.id))!).says).toEqual([]);
});

test('over the web: the client opens it, says go ahead once, and the maker hears of it', async () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const stamp = Date.now().toString(36);
  const owner = await createUser({
    email: `maker-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Studio', owner.id);
  const site = await createSite({ domain: 'acme.example', teamId: team.id });
  const cookie = `rt_s=${await createSession(owner.id)}`;
  const read = (await createApiKey(team.id, 'Reads only', 'read', owner.id)).key;
  const row = await put(site.id);
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost:3300${path}`, {
        method,
        headers: { ...headers, origin: 'http://localhost:3300', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  try {
    // Nobody but the team lists or changes them, and a wrong link says nothing.
    expect((await call('GET', `/api/sites/${site.id}/client-reports`)).status).toBe(401);
    expect(
      (
        await call(
          'PUT',
          `/api/sites/${site.id}/client-reports/${row.id}`,
          { authorization: `Bearer ${read}` },
          { words: { note: 'x' } },
        )
      ).status,
    ).toBe(403);
    expect((await call('GET', '/api/report/a-link-that-was-never-made')).status).toBe(404);

    // The maker's own look is not the client's.
    expect(
      ((await (await call('GET', `/api/report/${row.token}`, { cookie })).json()) as { maker: boolean }).maker,
    ).toBe(true);
    expect(Number((await r.reportOf(site.id, row.id))!.opens)).toBe(0);

    const seen = await call('GET', `/api/report/${row.token}`);
    expect(seen.status).toBe(200);
    expect(seen.headers.get('cache-control')).toContain('no-store');
    expect(((await seen.json()) as { maker: boolean }).maker).toBe(false);
    await call('GET', `/api/report/${row.token}`);
    expect(Number((await r.reportOf(site.id, row.id))!.opens)).toBe(1);

    sentForTests.length = 0;
    const yes = await call('POST', `/api/report/${row.token}/reply`, {}, { step: 's1' });
    expect(Object.keys(((await yes.json()) as { replies: { yes: object } }).replies.yes)).toEqual(['s1']);
    expect(sentForTests.map((m) => [m.title, m.text])).toEqual([['Acme says go ahead', 'Make your page better']]);
    await call('POST', `/api/report/${row.token}/reply`, {}, { step: 's1' });
    expect(sentForTests).toHaveLength(1);
    expect((await call('POST', `/api/report/${row.token}/reply`, {}, { step: 'not one of them' })).status).toBe(400);
    await call('POST', `/api/report/${row.token}/reply`, {}, { says: 'Can we do it before Diwali?' });

    // An AI reading it doesn't count as the team having seen the answer; a person opening it does.
    expect(
      (await call('GET', `/api/sites/${site.id}/client-reports/${row.id}`, { authorization: `Bearer ${read}` })).status,
    ).toBe(200);
    expect(r.newReplies((await r.reportOf(site.id, row.id))!).yes).toBe(1);
    await call('GET', `/api/sites/${site.id}/client-reports/${row.id}`, { cookie });
    expect(r.newReplies((await r.reportOf(site.id, row.id))!)).toEqual({ yes: 0, says: [] });

    const list = (await (await call('GET', `/api/sites/${site.id}/client-reports`, { cookie })).json()) as {
      reports: Array<Record<string, unknown>>;
    };
    expect(list.reports[0]).toMatchObject({
      title: 'November 2026',
      opens: 1,
      yes: 1,
      steps: 1,
      says: 1,
      sent_at: null,
    });

    // The preview in a chat: the month, in words, with nothing a name could break out of.
    expect(await reportHead(row.token)).toContain('content="Acme, November 2026"');
    await r.writeOn(row, { by: { name: '"><script>x</script>', site: '' } });
    expect(await reportHead(row.token)).not.toContain('<script>');

    // Closed: the link opens nothing from that moment.
    expect((await call('DELETE', `/api/sites/${site.id}/client-reports/${row.id}`, { cookie })).status).toBe(200);
    expect((await call('GET', `/api/report/${row.token}`)).status).toBe(404);
  } finally {
    await db.run('DELETE FROM teams WHERE id = ?', team.id);
    await db.run('DELETE FROM users WHERE id = ?', owner.id);
  }
});
afterAll(async () => void (await db.run('DELETE FROM client_reports')));
