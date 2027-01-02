import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher, Run, RunSheet } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-run-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { createApiKey, createSession, createTeam, createUser } = await import('../auth/accounts');
const { cliCommand } = await import('../lib/cli');
const { setupStatus } = await import('../setup/routes');
const t = await import('./traffic');
const r = await import('./run');

/**
 * A run: one press, everything is looked at again. We read the site ourselves; the owner's AI looks up the
 * searches and asks the questions. What the screen counts is only what arrived.
 */

type FakePage = { status?: number; text?: string };
function web(pages: Record<string, FakePage>) {
  const fetcher: Fetcher = async (url) => {
    const p = pages[url];
    return {
      status: p ? (p.status ?? 200) : 404,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: p?.text ?? '',
      ms: 1,
      redirected: false,
    };
  };
  return fetcher;
}
const html = (title: string) => ({
  text: `<html><head><title>${title}</title><meta name="description" content="About ${title}"></head><body><main><h1>${title}</h1><p>${'words '.repeat(260)}</p></main></body></html>`,
});
const shop = (origin: string, paths: string[]) =>
  web({
    [`${origin}/robots.txt`]: { text: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml` },
    [`${origin}/sitemap.xml`]: {
      text: `<urlset>${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`,
    },
    ...Object.fromEntries(
      paths.map((p) => [`${origin}${p}`, html(p === '/' ? 'Billo' : p.slice(1).replace(/-/g, ' '))]),
    ),
  });

async function read(siteId: string) {
  for (let i = 0; i < 600 && t.researchJob(siteId); i++) await Bun.sleep(10);
  expect(t.researchJob(siteId)).toBeNull();
}
const runDoc = async (siteId: string) =>
  JSON.parse(
    (await db.get<{ value: string }>("SELECT value FROM grow_library WHERE site_id = ? AND doc = 'run'", siteId))!
      .value,
  ) as Run;
const part = (v: Awaited<ReturnType<typeof r.runView>>, id: string) => v.run!.parts.find((p) => p.id === id)!;
const results = (own?: { domain: string; at: number }) =>
  Array.from({ length: 10 }, (_, i) =>
    own && own.at === i + 1
      ? { url: `https://${own.domain}/x`, title: 'Ours' }
      : { url: `https://other-${i}.example/page`, title: `Other ${i}` },
  );

/** There is no visits database beside the tests. */
const real = { ...t.ours };
t.ours.signals = async () => [];
t.ours.reads = async () => [];

const made = { users: [] as string[], teams: [] as string[] };
afterAll(async () => {
  Object.assign(t.ours, real);
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) {
    await db.run('DELETE FROM auth_sessions WHERE user_id = ?', id);
    await db.run('DELETE FROM users WHERE id = ?', id);
  }
});

describe('a run on a site', () => {
  test('a press starts our reading, and what the reading finds adds the searches', async () => {
    const site = await createSite({ domain: 'billo-run.example' });
    const fetcher = shop('https://billo-run.example', [
      '/',
      '/free-invoice-template',
      '/late-fee-calculator',
      '/pricing',
      '/privacy',
    ]);
    await t.trackKeywords(site, ['invoice app for freelancers']);

    const run = await r.openRun(site, 'you', { fetcher });
    expect(run).toMatchObject({ by: 'you', research: 'started', early: true, cannot: [] });
    // Nothing is known of the pages yet: the run starts with what the owner follows.
    expect(run.jobs.searches).toEqual(['invoice app for freelancers']);
    expect(run.jobs.google).toBe(true);
    // Pressing again while it is open answers with the same run.
    expect((await r.openRun(site, 'you', { fetcher })).id).toBe(run.id);

    await read(site.id);
    const v = await r.runView(site);
    expect(v.run).toMatchObject({ id: run.id, endedAt: null, needsAi: true, aiStarted: false });
    expect(part(v, 'pages')).toMatchObject({ state: 'done', line: '5 opened' });
    expect(part(v, 'competitors')).toMatchObject({ state: 'skipped', line: 'None named yet' });
    // What each page is about was added after the owner's own search: never a one-word page, never one for
    // people who already know the site.
    const after = await runDoc(site.id);
    expect(after.early).toBe(false);
    expect(after.jobs.searches).toEqual([
      'invoice app for freelancers',
      'free invoice template',
      'late fee calculator',
    ]);
    expect(part(v, 'searches')).toMatchObject({ state: 'waiting', line: '0 of 3 searches' });
    expect(v.ask.mcp).toBe(
      'Run RankTape for billo-run.example: call the RankTape tool run_checks and do every job it lists, sending each result as you get it. I am watching it fill in.',
    );
    expect(v.ask.cli).toContain(`run \`${cliCommand()} run\``);
  });

  test('each result the AI sends is counted as it arrives, and the run closes itself when all are in', async () => {
    const site = await createSite({ domain: 'billo-count.example' });
    const fetcher = shop('https://billo-count.example', ['/', '/free-invoice-template', '/late-fee-calculator']);
    const run = await r.openRun(site, 'you', { fetcher });
    await read(site.id);

    const first = await r.runJobs(site, { via: 'mcp', agent: 'Claude' });
    // Nobody has mapped what the site offers yet: that comes first, since every area gets its own searches
    // and rivals.
    expect(first.jobs.map((j) => [j.job, j.left.length, j.of])).toEqual([
      ['profile', 1, 1],
      ['google', 0, 1],
      ['searches', 2, 2],
      ['questions', first.jobs[3]!.left.length, first.jobs[3]!.of],
    ]);
    expect(first.jobs[0]!.how).toContain('save_product_profile');
    expect(first.jobs[2]!.left).toEqual(['free invoice template', 'late fee calculator']);
    expect(first.jobs[3]!.left.length).toBeGreaterThan(0);
    expect((await r.runView(site)).run).toMatchObject({ aiStarted: true, agent: 'Claude' });

    await t.feedSerp(site, {
      query: 'Free  Invoice Template',
      results: results({ domain: 'billo-count.example', at: 3 }),
      engine: 'Claude web search',
    });
    let v = await r.runView(site);
    expect(part(v, 'searches')).toMatchObject({ state: 'working', line: '1 of 2 searches' });
    expect(v.run!.came).toEqual([
      'In the first ten for 1 of 1 search in Claude web search.',
      'Best: place 3 for “free invoice template”.',
    ]);

    await t.feedSerp(site, { query: 'late fee calculator', results: results(), engine: 'Claude web search' });
    for (const q of first.jobs[3]!.left)
      await t.logAiAnswer(site, {
        question: q,
        engine: 'Claude with web search',
        named: q.includes('cost'),
        others: ['Acme'],
      });
    v = await r.runView(site);
    // Everything countable is in. Google's numbers are the one thing open: the AI says it has no way to read
    // them.
    expect(v.run).toMatchObject({ endedAt: null, needsAi: true });
    const last = await r.runJobs(site, { via: 'mcp', cannot: ['google'] });
    expect(last.jobs.every((j) => j.left.length === 0)).toBe(true);
    expect(last.jobs.some((j) => j.job === 'google')).toBe(false);
    expect(last.then).toBe(
      'This run is over. Tell the owner what came back in two or three lines, in plain words. For a new run now, call run_checks with again: true.',
    );
    expect(last.came_back![0]).toBe('In the first ten for 1 of 2 searches in Claude web search.');
    v = await r.runView(site);
    expect(v.run).toMatchObject({ id: run.id, stopped: false, needsAi: false });
    expect(v.run!.endedAt).toBeGreaterThan(0);
    expect(part(v, 'google')).toMatchObject({ state: 'skipped', line: 'Your AI has no way to read Search Console' });
    // Asked again minutes later, the AI hears what came back: no new run starts by itself.
    expect((await r.runJobs(site, { via: 'mcp' })).run).toBe(run.id);
    // The owner presses Run again: a new run, read moments ago so not read twice, and each search knows where
    // it stood.
    const next = await r.openRun(site, 'you', { fetcher });
    expect(next.id).not.toBe(run.id);
    expect(next.research).toBe('recent');
    expect(next.before['free invoice template']).toEqual({ place: 3, engine: 'Claude web search' });
    expect(next.before['late fee calculator']).toEqual({ place: null, engine: 'Claude web search' });
    const again = await r.runView(site);
    expect(again.earlier.map((e) => e.id)).toEqual([run.id]);
    expect(again.earlier[0]!.came[0]).toBe('In the first ten for 1 of 2 searches in Claude web search.');
    await t.feedSerp(site, {
      query: 'free invoice template',
      results: results({ domain: 'billo-count.example', at: 1 }),
      engine: 'Claude web search',
    });
    expect((await r.runView(site)).run!.came).toContain('“free invoice template”: place 1, was place 3.');
    // What came in for the new run changes nothing in the note of the one before it.
    expect((await r.runView(site)).earlier[0]!.came).toEqual(again.earlier[0]!.came);
  });

  test('a run that is over shows what was true when it closed, and says when it really ended', async () => {
    const site = await createSite({ domain: 'billo-frozen.example' });
    const fetcher = shop('https://billo-frozen.example', ['/', '/free-invoice-template']);
    const run = await r.openRun(site, 'you', { fetcher });
    await read(site.id);
    const sheet = await r.runJobs(site, { via: 'mcp', agent: 'Claude' });
    for (const q of sheet.jobs.find((j) => j.job === 'searches')!.left)
      await t.feedSerp(site, {
        query: q,
        results: results({ domain: 'billo-frozen.example', at: 5 }),
        engine: 'Claude web search',
      });
    for (const q of sheet.jobs.find((j) => j.job === 'questions')!.left)
      await t.logAiAnswer(site, { question: q, engine: 'Claude with web search', named: false });
    const sent = Date.now();
    // Nobody looks for two hours. Google's numbers never came and the AI never said it can't: they are not
    // waited for.
    const later = await r.runView(site, sent + 2 * 3_600_000);
    expect(later.run).toMatchObject({ id: run.id, stopped: false, needsAi: false });
    expect(later.run!.endedAt).toBeLessThanOrEqual(sent);
    expect(part(later, 'google')).toMatchObject({ state: 'skipped', line: 'Your AI did not bring them' });
    expect(later.run!.came).toEqual([
      'In the first ten for 1 of 1 search in Claude web search.',
      'Best: place 5 for “free invoice template”.',
      `Named in 0 of ${sheet.jobs.find((j) => j.job === 'questions')!.of} AI answers.`,
    ]);
    // A result that comes in after the end belongs to no run that already ended.
    await t.feedSerp(site, { query: 'free invoice template', results: results(), engine: 'Bing' });
    const still = await r.runView(site, sent + 3 * 3_600_000);
    expect(still.run!.came).toEqual(later.run!.came);
    expect(part(still, 'searches')).toMatchObject({ state: 'done', line: '1 of 1 search' });
    // Hours later an AI that asks starts a new run instead of hearing about the old one.
    const fresh = await r.runJobs(site, { via: 'mcp', now: sent + 3 * 3_600_000, fetcher });
    expect(fresh.run).not.toBe(run.id);
  });

  test('a reading of the site that never finished says so, and nobody is told to wait for it', async () => {
    const site = await createSite({ domain: 'billo-lost.example' });
    const broken: Fetcher = async () => {
      throw new Error('the network is gone');
    };
    const run = await r.openRun(site, 'you', { fetcher: broken });
    expect(run).toMatchObject({ research: 'started', early: true });
    await read(site.id);
    const v = await r.runView(site);
    expect(part(v, 'pages')).toMatchObject({ state: 'skipped', line: 'It did not finish. Run again.' });
    expect(v.run).toMatchObject({ endedAt: null, needsAi: true });
    const sheet = await r.runJobs(site, { via: 'mcp' });
    expect(sheet.then).not.toContain('still reading');
    expect(sheet.jobs.find((j) => j.job === 'questions')!.left.length).toBeGreaterThan(0);
  });

  test('the press leaves the job on the list of an AI connected over MCP, and closing the run takes it off', async () => {
    const site = await createSite({ domain: 'billo-list.example' });
    const fetcher = shop('https://billo-list.example', ['/', '/free-invoice-template']);
    await r.openRun(site, 'you', { fetcher });
    await read(site.id);
    const todo = (await setupStatus(site)).todo.find((x) => x.key === 'run');
    expect(todo).toMatchObject({
      who: 'ai',
      ai: 'Run RankTape for billo-list.example: call the RankTape tool run_checks and do every job it lists, sending each result as you get it. I am watching it fill in.',
    });
    const sheet = await r.runJobs(site, { via: 'cli', cannot: ['google'] });
    // In a terminal every line starts with the real command, ready to paste.
    expect(sheet.jobs.find((j) => j.job === 'searches')!.how).toContain(`\`${cliCommand()} grow feed serp`);
    for (const q of sheet.jobs.find((j) => j.job === 'searches')!.left)
      await t.feedSerp(site, { query: q, results: results(), engine: 'Bing' });
    for (const q of sheet.jobs.find((j) => j.job === 'questions')?.left ?? [])
      await t.logAiAnswer(site, { question: q, engine: 'Codex', named: false });
    expect((await r.runView(site)).run!.endedAt).toBeGreaterThan(0);
    expect((await setupStatus(site)).todo.some((x) => x.key === 'run')).toBe(false);
  });

  test('an AI that asks with no run open starts one itself', async () => {
    const site = await createSite({ domain: 'billo-daily.example' });
    const sheet = await r.runJobs(site, {
      via: 'mcp',
      agent: 'Claude"; rm -rf',
      fetcher: shop('https://billo-daily.example', ['/', '/free-invoice-template']),
    });
    const run = await runDoc(site.id);
    expect(sheet.run).toBe(run.id);
    expect(run).toMatchObject({ by: 'ai', agent: 'Claude rm -rf' });
    expect(run.aiAt).toBe(run.at);
    // Our reading is still going: with nothing to do yet the AI is told to come back, not that the run is
    // over.
    if (run.early && !sheet.jobs.some((j) => j.left.length))
      expect(sheet.then).toContain('Wait a minute, then call run_checks again.');
    await read(site.id);
    const later = await r.runJobs(site, { via: 'mcp' });
    expect(later.jobs.find((j) => j.job === 'searches')!.left).toEqual(['free invoice template']);
  });
});

describe('over HTTP and for an AI', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));
  let id = 1;
  const tool = async (key: string, name: string, args: object) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const data = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
    return {
      error: Boolean(data.result?.isError || data.error),
      text: (data.result?.content?.[0]?.text ?? JSON.stringify(data.error ?? {})) as string,
    };
  };

  test('the owner sees the run, a key that can only read cannot start one, and the tool hands an AI its jobs', async () => {
    const stamp = Date.now().toString(36);
    const user = await createUser({
      email: `run-owner-${stamp}@example.com`,
      password: 'a long enough password',
      verified: true,
    });
    made.users.push(user.id);
    const team = await createTeam('Run team', user.id);
    made.teams.push(team.id);
    const site = await createSite({ domain: 'billo-http.example', teamId: team.id });
    const cookie = `rt_s=${await createSession(user.id)}`;
    // As if the site had been read a moment ago, so nothing here opens the real web.
    await t.library.write(site.id, 'researched', Date.now() - 60_000);
    await t.trackKeywords(site, ['invoice app for freelancers']);

    expect((await call(`/api/sites/${site.id}/grow/run`)).status).toBeGreaterThanOrEqual(401);
    const none = (await (await call(`/api/sites/${site.id}/grow/run`, { headers: { cookie } })).json()) as {
      run: unknown;
      earlier: unknown[];
      ask: { mcp: string };
    };
    expect(none.run).toBeNull();
    expect(none.earlier).toEqual([]);
    expect(none.ask.mcp).toContain('run_checks');

    const read = (await createApiKey(team.id, 'Reads only', 'read', user.id)).key;
    const write = (await createApiKey(team.id, 'My AI', 'write', user.id)).key;
    const refused = await tool(read, 'run_checks', { site: 'billo-http.example' });
    expect(refused.error).toBe(true);
    expect(refused.text).toBe(
      'This needs "member" access. Reconnect RankTape with "View and create" access, or use a write API key.',
    );

    const pressed = await call(`/api/sites/${site.id}/grow/run`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:3300' },
      body: '{}',
    });
    expect(pressed.status).toBe(201);
    const view = (await pressed.json()) as {
      run: { id: string; by: string; needsAi: boolean; parts: Array<{ id: string; state: string; line: string }> };
    };
    expect(view.run).toMatchObject({ by: 'you', needsAi: true });
    expect(view.run.parts.find((p) => p.id === 'pages')).toMatchObject({
      state: 'done',
      line: '0 opened just before this run',
    });
    expect(view.run.parts.find((p) => p.id === 'searches')).toMatchObject({ state: 'waiting', line: '0 of 1 search' });

    const got = await tool(write, 'run_checks', { site: 'billo-http.example', agent: 'Claude' });
    expect(got.error).toBe(false);
    const sheet = JSON.parse(got.text) as RunSheet;
    expect(sheet.run).toBe(view.run.id);
    expect(sheet.jobs.find((j) => j.job === 'searches')).toMatchObject({
      left: ['invoice app for freelancers'],
      done: 0,
      of: 1,
    });
    expect(got.text).not.toContain('ranktape grow');
    const sent = await tool(write, 'send_search_results', {
      site: 'billo-http.example',
      query: 'invoice app for freelancers',
      results: results({ domain: 'billo-http.example', at: 7 }),
      engine: 'Claude web search',
    });
    expect(sent.error).toBe(false);
    const now = (await (await call(`/api/sites/${site.id}/grow/run`, { headers: { cookie } })).json()) as {
      run: {
        aiStarted: boolean;
        agent: string;
        parts: Array<{ id: string; state: string; line: string }>;
        came: string[];
      };
    };
    expect(now.run).toMatchObject({ aiStarted: true, agent: 'Claude' });
    expect(now.run.parts.find((p) => p.id === 'searches')).toMatchObject({ state: 'done', line: '1 of 1 search' });
    expect(now.run.came).toEqual([
      'In the first ten for 1 of 1 search in Claude web search.',
      'Best: place 7 for “invoice app for freelancers”.',
    ]);

    // The same thing for an AI in a terminal: `ranktape run` asks here.
    const cli = await call(`/api/sites/${site.id}/grow/run/jobs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${write}`, 'content-type': 'application/json' },
      body: JSON.stringify({ cannot: ['google', 'nonsense'] }),
    });
    expect(cli.status).toBe(200);
    const asCli = (await cli.json()) as RunSheet;
    expect(asCli.run).toBe(view.run.id);
    expect(asCli.jobs.some((j) => j.job === 'google')).toBe(false);
    const readOnly = await call(`/api/sites/${site.id}/grow/run/jobs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${read}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(readOnly.status).toBe(403);
  });
});
