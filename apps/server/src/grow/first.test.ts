import { beforeAll, describe, expect, test } from 'bun:test';
import { createSite, db } from '../db/app';
import { createTeam, createUser } from '../auth/accounts';
import { runTest, type Note } from '@ranktape/engine';
import { dueSites, firstLook, lookAt, lookingAt, useSteps } from './first';

const stamp = Date.now().toString(36);
async function site(tag: string) {
  const user = await createUser({ email: `look-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  return createSite({ domain: `look-${tag}-${stamp}.example.com`, teamId: team.id });
}

describe('reading a website by ourselves', () => {
  beforeAll(() => useSteps({ quiet: async () => undefined }));

  test('a busy server holds the weekly round back, and never the person who is watching', async () => {
    const old = await site('patient');
    const fresh = await site('watching');
    const did: string[] = [];
    let calm = () => {};
    useSteps({
      quiet: () => new Promise<void>((done) => (calm = done)),
      sitemap: async () => null as never,
      doors: async () => null as never,
      guard: async () => null,
      test: async (s) => (did.push(s.domain.split('-')[1]!), null as never),
      job: async () => null,
    });
    lookAt(old);
    lookAt(fresh, { now: true });
    for (let i = 0; i < 50 && lookingAt(fresh.id); i++) await Bun.sleep(10);
    expect(did).toEqual(['watching']);
    expect(lookingAt(old.id)).toBe(true);
    useSteps({ quiet: async () => undefined });
    calm();
    for (let i = 0; i < 50 && lookingAt(old.id); i++) await Bun.sleep(10);
    expect(did).toEqual(['watching', 'patient']);
  });

  test('a new site is read once, in order, however many times it is asked for', async () => {
    const s = await site('once');
    const did: string[] = [];
    useSteps({
      sitemap: async () => (did.push('sitemap'), null as never),
      doors: async () => (did.push('doors'), null as never),
      test: async () => (did.push('test'), null as never),
      job: async () => null,
    });
    lookAt(s);
    lookAt(s);
    expect(lookingAt(s.id)).toBe(true);
    for (let i = 0; i < 50 && lookingAt(s.id); i++) await Bun.sleep(10);
    // The test first and alone: it is what the owner watches, and it asks the site as each AI reader too.
    expect(did).toEqual(['test', 'sitemap', 'doors']);
    expect(lookingAt(s.id)).toBe(false);
  });

  test('somebody who just added a site never waits behind the weekly round', async () => {
    const old = await site('weekly');
    const next = await site('weekly2');
    const fresh = await site('fresh-one');
    const did: string[] = [];
    let slow = true;
    useSteps({
      sitemap: async () => null as never,
      doors: async () => null as never,
      guard: async () => null,
      test: async (s, o) => (did.push(`${s.domain.split('-')[1]}${o?.soon ? ' soon' : ''}`), null as never),
      job: async (id) => (id === old.id && slow ? ({} as never) : null),
    });
    lookAt(old);
    lookAt(next);
    await Bun.sleep(20);
    lookAt(fresh, { now: true });
    for (let i = 0; i < 50 && lookingAt(fresh.id); i++) await Bun.sleep(10);
    expect(did).toEqual(['weekly', 'fresh soon']);
    expect(lookingAt(fresh.id)).toBe(false);
    expect(lookingAt(old.id)).toBe(true);
    // The one still waiting its week's turn, opened by its owner: it moves to the front too, and is read
    // once.
    lookAt(next, { now: true });
    for (let i = 0; i < 50 && lookingAt(next.id); i++) await Bun.sleep(10);
    expect(did).toEqual(['weekly', 'fresh soon', 'weekly2 soon']);
    slow = false;
    for (let i = 0; i < 200 && lookingAt(old.id); i++) await Bun.sleep(10);
    expect(did).toHaveLength(3);
  });

  test('a part that fails does not stop the rest', async () => {
    const s = await site('fail');
    const did: string[] = [];
    useSteps({
      sitemap: async () => {
        throw new Error('site is down');
      },
      doors: async () => (did.push('doors'), null as never),
      test: async () => (did.push('test'), null as never),
      job: async () => null,
    });
    lookAt(s);
    for (let i = 0; i < 50 && lookingAt(s.id); i++) await Bun.sleep(10);
    expect(did).toEqual(['test', 'doors']);
  });

  test('before anything is read there is nothing to show, and nothing made up', async () => {
    const s = await site('none');
    useSteps({
      test: async () => null as never,
      sitemap: async () => null as never,
      doors: async () => null as never,
      job: async () => null,
    });
    expect(await firstLook(s)).toEqual({
      live: null,
      notes: [],
      kind: null,
      state: 'none',
      score: null,
      at: null,
      fixes: 0,
      first: null,
      pages: null,
      sitemap: null,
      doors: null,
      unreachable: false,
      unread: false,
      risks: null,
    });
  });

  test('what the test found comes back small', async () => {
    const s = await site('found');
    const report = {
      score: 62,
      fixes: [{ what: 'Add a sitemap', who: 'agent', effort: 'minutes' }, { what: 'Second' }],
      checks: [{ id: 'reachable', status: 'pass' }],
    };
    await db.run(
      'INSERT INTO grow_tests (id, site_id, report_id, score, local, source, run_id, report, created_at) VALUES (?, ?, ?, ?, 0, ?, NULL, ?, ?)',
      `t-${stamp}`,
      s.id,
      `r-${stamp}`,
      62,
      'web',
      JSON.stringify(report),
      1000,
    );
    const look = await firstLook(s);
    expect(look).toMatchObject({
      state: 'ready',
      score: 62,
      fixes: 2,
      first: { what: 'Add a sitemap', who: 'agent', effort: 'minutes' },
      unreachable: false,
    });
  });

  test('an owner looking at an empty screen starts a look, once, not on every glance', async () => {
    const s = await site('empty');
    let tests = 0;
    useSteps({
      test: async () => (tests++, null as never),
      sitemap: async () => null as never,
      doors: async () => null as never,
      job: async () => null,
    });
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      await firstLook(s, now + i * 4000);
      await Bun.sleep(20);
    }
    expect(tests).toBe(1);
    await firstLook(s, now + 11 * 60_000);
    await Bun.sleep(20);
    expect(tests).toBe(2);
  });

  test('while the test runs, each finding is there as soon as it is known', async () => {
    const s = await site('live');
    const found: Note[] = [
      { id: 'home', tone: 'good', says: 'Your home page opened in 0.4 seconds. Your headline:', seen: ['Get paid'] },
    ];
    useSteps({
      job: async () => ({
        siteId: s.id,
        startedAt: 1,
        step: 'Reading your pages',
        detail: '/pricing',
        done: 3,
        of: 30,
        notes: found,
      }),
    });
    expect(await firstLook(s)).toMatchObject({
      state: 'reading',
      score: null,
      live: { step: 'Reading your pages', detail: '/pricing', done: 3, of: 30 },
      notes: found,
    });
    useSteps({ job: async () => null });
  });

  test('when it is over, every gap comes with its fix, and good news with none', async () => {
    const s = await site('fixes');
    const web = async (url: string) => {
      const u = new URL(url);
      const html =
        u.pathname === '/'
          ? '<html><head><title>Acme</title></head><body><h1>Hello there</h1><a href="/gone">Old</a></body></html>'
          : '';
      const robots = u.pathname === '/robots.txt' ? 'User-agent: OAI-SearchBot\nDisallow: /' : '';
      return {
        status: html || robots ? 200 : 404,
        url,
        headers: new Headers({ 'content-type': robots ? 'text/plain' : 'text/html' }),
        text: html || robots,
        ms: 5,
        redirected: false,
      };
    };
    const report = await runTest({ url: 'https://acme.test', fetcher: web, noSearch: true, pauseMs: 0 });
    await db.run(
      'INSERT INTO grow_tests (id, site_id, report_id, score, local, source, run_id, report, created_at) VALUES (?, ?, ?, ?, 0, ?, NULL, ?, ?)',
      `x-${stamp}`,
      s.id,
      `xr-${stamp}`,
      report.score,
      'web',
      JSON.stringify(report),
      Date.now(),
    );
    const look = await firstLook(s);
    const by = Object.fromEntries(look.notes.map((n) => [n.id, n]));
    expect(by.home).toMatchObject({ tone: 'good' });
    expect(by.home!.fix).toBeUndefined();
    expect(by.words).toMatchObject({ tone: 'gap', fix: { what: expect.any(String) } });
    expect(by.pages).toMatchObject({ tone: 'gap', seen: ['/gone'], fix: { who: 'agent' } });
    expect(by.doors).toMatchObject({ tone: 'gap', fix: { code: { text: expect.stringContaining('OAI-SearchBot') } } });
    expect(look.kind).toMatchObject({ text: '', from: 'site' });
    expect(look.live).toBeNull();
  });

  test('a site read this week is left alone; one never read is due', async () => {
    const fresh = await site('fresh');
    const never = await site('never');
    await db.run(
      'INSERT INTO grow_tests (id, site_id, report_id, score, local, source, run_id, report, created_at) VALUES (?, ?, ?, ?, 0, ?, NULL, ?, ?)',
      `f-${stamp}`,
      fresh.id,
      `fr-${stamp}`,
      50,
      'web',
      '{}',
      Date.now(),
    );
    const due = (await dueSites(Date.now(), 10_000)).map((x) => x.id);
    expect(due).toContain(never.id);
    expect(due).not.toContain(fresh.id);
  });
});
