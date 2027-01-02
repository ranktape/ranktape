import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import type { Fetcher } from '@ranktape/engine';
import { createTeam, createUser } from '../auth/accounts';
import { createSite, type Site } from '../db/app';
import { db } from '../db/sql';
import { claim, idle, tick } from '../ops/queue';
import { shutOut, startWebTest, testJob, testWeb } from './jobs';
import { latestTest, listTests } from './store';

const stamp = Date.now().toString(36);
const before = { ...testWeb };
afterAll(() => Object.assign(testWeb, before));
beforeEach(async () => {
  await db.run('DELETE FROM jobs');
});

async function site(tag: string): Promise<Site> {
  const user = await createUser({ email: `job-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  return createSite({ domain: `job-${tag}-${stamp}.example.com`, teamId: team.id });
}

/** A one-page site with this title, and search boxes that have nothing to say. */
const web =
  (title: string, slowMs = 0): Fetcher =>
  async (url) => {
    const u = new URL(url);
    const box = /suggestqueries|osjson|duckduckgo/.test(url);
    if (box && slowMs) await Bun.sleep(slowMs);
    const text = box
      ? '["",[]]'
      : u.pathname === '/' && u.host.startsWith('job-')
        ? `<html><head><title>${title}</title></head><body><h1>Hello there</h1></body></html>`
        : '';
    return {
      status: text ? 200 : 404,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text,
      ms: 5,
      redirected: false,
    };
  };
const run = async (s: Site, opts?: Parameters<typeof startWebTest>[1]) => {
  await startWebTest(s, opts);
  await tick();
  await idle();
  return (await latestTest(s.id))!.report;
};

describe('a test started from the dashboard', () => {
  test('hands over each finding while it still runs', async () => {
    const s = await site('live');
    Object.assign(testWeb, { fetcher: web('Xo: note app', 60), pauseMs: 0 });
    await startWebTest(s);
    await tick();
    let seen: string[] = [];
    for (let i = 0; i < 100 && !seen.includes('words'); i++) {
      seen = (await testJob(s.id))?.notes.map((n) => n.id) ?? seen;
      await Bun.sleep(5);
    }
    expect(seen.slice(0, 2)).toEqual(['home', 'words']);
    expect(await testJob(s.id)).not.toBeNull();
    await idle();
    expect(await testJob(s.id)).toBeNull();
    expect((await latestTest(s.id))!.report.notes!.length).toBeGreaterThan(seen.length);
  });

  test('a site that is down for a minute keeps its last reading, its fixes and its history', async () => {
    const s = await site('down');
    const down: Fetcher = async (url) => ({
      status: new URL(url).host.startsWith('job-') ? 503 : 404,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: '',
      ms: 5,
      redirected: false,
    });
    Object.assign(testWeb, { fetcher: web('Xo: note app'), pauseMs: 0 });
    const real = await run(s);
    expect(real.fixes.length).toBeGreaterThan(1);
    // The server answers 503 while it restarts. That says nothing about the pages.
    Object.assign(testWeb, { fetcher: down });
    await startWebTest(s);
    await tick();
    await idle();
    // Tried again by itself before anyone is told.
    expect((await testJob(s.id))?.step).toBe('Trying again');
    expect(await shutOut(s.id)).toBeNull();
    await db.run('UPDATE jobs SET run_at = 0');
    await tick();
    await idle();
    expect((await latestTest(s.id))!.report.id).toBe(real.id);
    expect((await listTests(s.id)).map((t) => t.score)).toEqual([real.score]);
    expect((await shutOut(s.id))?.why).toBe(`We couldn't open ${s.domain}`);
    // A plain "no" (403) is somebody at the door, and that has its own words.
    Object.assign(testWeb, { fetcher: (async (url) => ({ ...(await down(url)), status: 403 })) as Fetcher });
    await startWebTest(s);
    await tick();
    await idle();
    await db.run('UPDATE jobs SET run_at = 0');
    await tick();
    await idle();
    expect((await shutOut(s.id))?.why).toBe(`A firewall stopped us at ${s.domain}`);
    // Back up: nothing went from 0 to anything, because there never was a 0.
    Object.assign(testWeb, { fetcher: web('Xo: note app') });
    await run(s);
    expect((await listTests(s.id)).map((t) => t.score)).toEqual([real.score, real.score]);
    expect(await shutOut(s.id)).toBeNull();
  });

  test('a first reading that never got in makes way for the first one that does', async () => {
    const s = await site('early');
    Object.assign(testWeb, {
      fetcher: async (url: string) => ({
        status: 404,
        url,
        headers: new Headers(),
        text: '',
        ms: 5,
        redirected: false,
      }),
      pauseMs: 0,
    });
    const shut = await run(s);
    expect(shut.checks.find((c) => c.id === 'reachable')?.status).toBe('fail');
    Object.assign(testWeb, { fetcher: web('Xo: note app') });
    const real = await run(s);
    // The "before" is the first reading of real pages, so before / after never starts from an empty 0.
    expect((await listTests(s.id)).map((t) => t.id)).toEqual([(await latestTest(s.id))!.id]);
    expect(real.score).toBeGreaterThan(0);
  });

  test("a wrong guess about the site is not carried into the next test, and the owner's own word is", async () => {
    const s = await site('kind');
    Object.assign(testWeb, { fetcher: web('Xo: note app'), pauseMs: 0 });
    expect((await run(s)).kind).toMatchObject({ text: 'note app', from: 'site' });
    // The site changes its title: the next test reads it afresh.
    Object.assign(testWeb, { fetcher: web('Xo: website analytics') });
    expect((await run(s)).kind).toMatchObject({ text: 'website analytics', from: 'site' });
    // The owner says it themselves, once. It holds from then on.
    expect((await run(s, { category: 'form builder' })).kind).toMatchObject({ text: 'form builder', from: 'you' });
    expect((await run(s)).kind).toMatchObject({ text: 'form builder', from: 'you' });
  });

  test('one that somebody is watching goes first', async () => {
    const [a, b, c] = [await site('a'), await site('b'), await site('c')];
    await startWebTest(a);
    await startWebTest(b);
    await startWebTest(c, { soon: true });
    expect((await claim('site-test', 1)).map((j) => j.siteId)).toEqual([c.id]);
  });
});
