import { captureState } from '../ingest/bots';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Report } from '@ranktape/engine';
import { personOnly, siteAccess, type AppEnv } from '../auth/middleware';
import { hostAllowed, type Site } from '../db/app';
import { cliCommand, cliRun } from '../lib/cli';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { withCard } from '../mcp/cards';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { listDeploys, recordDeploy } from './deploys';
import { firstHoursOf } from './first-hours';
import {
  cleanPrediction,
  lockPrediction,
  predictionWords,
  PredictionError,
  type Prediction,
  type PredictionInput,
} from './predictions';
import { releases } from './releases';
import { freshAnswer } from '../api/fresh';
import { checkDoors, doorStatus } from './doors';
import { impactSince } from './impact';
import { changeResults } from './results';
import { firstLook } from './first';
import { dismissRisks, searchRisks, watchIfStale, watchNow } from './guard';
import { shutOut, startWebTest, testJob } from './jobs';
import { refreshBriefPages } from './traffic';
import { activityOf } from './activity';
import { freshenSitemap, sitemapStatus, startSitemapCheck, tellBing, tellGoogle } from './sitemap';
import { loopOf } from './loop';
import {
  activeRun,
  addEvent,
  addNote,
  compareTests,
  endRun,
  getGoals,
  getRun,
  getTest,
  latestTest,
  listRuns,
  listTests,
  readInbox,
  runEvents,
  runNotes,
  saveTest,
  setGoals,
  startRun,
  type AgentRun,
  type GrowGoal,
} from './store';
import { orElse } from '../lib/fellback';

export const growRoutes = new Hono<AppEnv>();

const MAX_REPORT_BYTES = 4_000_000;
const QUIET_MS = 10 * 60_000;

function needsAccount(c: Context<AppEnv>) {
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
}

const ReportShape = z
  .object({
    schema: z.number(),
    id: z.string().min(1).max(100),
    url: z.string().max(2000),
    host: z.string().max(300),
    score: z.number().min(0).max(100),
    local: z.boolean(),
    finishedAt: z.string(),
    sections: z.array(z.object({ id: z.string(), score: z.number().nullable() }).passthrough()).max(20),
    checks: z
      .array(z.object({ id: z.string(), status: z.string(), section: z.string(), title: z.string() }).passthrough())
      .max(500),
    fixes: z.array(z.object({}).passthrough()).max(500),
    pages: z.array(z.object({}).passthrough()).max(2000),
    brand: z.object({}).passthrough(),
    keywords: z.object({}).passthrough(),
    rivals: z.object({}).passthrough(),
    human: z.object({}).passthrough(),
  })
  .passthrough();

/** A test of someone else's website is not a test of yours. */
function acceptReport(site: Site, raw: unknown): Report {
  const parsed = ReportShape.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(400, `That does not look like a RankTape test. Run the latest CLI: ${cliCommand()}`);
  const r = parsed.data;
  const host = r.host.replace(/:\d+$/, '');
  if (!r.local && !hostAllowed(site, host) && !site.domain.endsWith('.local'))
    throw new HttpError(400, `This test is for ${r.host}, and this site is ${site.domain}.`);
  return r as unknown as Report;
}

async function runView(siteId: string, run: AgentRun | null, now = Date.now()) {
  if (!run) return null;
  const [events, notes] = await Promise.all([runEvents(run.id), runNotes(siteId, run.id)]);
  return { ...run, quiet: run.status === 'running' && now - run.last_at > QUIET_MS, events, notes };
}

/**
 * Everything the Grow tab needs, in one request. Its parts are asked together: one after the other, with the
 * app database far from the server, the tab took three seconds to open.
 */
growRoutes.get('/:site/grow', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const wanted = c.req.query('run');
  // A run that stopped answering is closed first, so the list that follows already says so.
  const live = await activeRun(site.id);
  const [goals, tests, latest, runs, asked, deploys, sitemap, doors, reads, loop] = await Promise.all([
    getGoals(site.id),
    listTests(site.id),
    latestTest(site.id),
    listRuns(site.id),
    wanted ? getRun(site.id, wanted) : null,
    listDeploys(site.id),
    sitemapStatus(site),
    doorStatus(site.id),
    // For "Start here": whether the site's own server reports AI reads.
    captureState(site.id).then((r) => ({ at: r.edgeAt ?? null, tested: r.checkAt ? Boolean(r.checkOk) : null })),
    // For the loop on "Start here": the market map, and who search and AI sent this week.
    loopOf(site),
  ]);
  const shown = asked ?? live ?? runs[0] ?? null;
  return c.json({
    goals,
    tests,
    latest: latest ? { id: latest.id, at: latest.at, report: latest.report } : null,
    job: await testJob(site.id),
    shut: await shutOut(site.id),
    run: await runView(site.id, shown),
    runs: runs.map(({ id, agent, goal, status, started_at, ended_at, score_start, score_end }) => ({
      id,
      agent,
      goal,
      status,
      started_at,
      ended_at,
      score_start,
      score_end,
    })),
    deploys,
    sitemap,
    doors,
    reads,
    loop,
  });
});

growRoutes.get('/:site/grow/first', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await firstLook(site));
});

// the guard: pages people visit that are dropping out of search

/** What is in trouble right now. Opening this after a week without a look starts one, by itself. */
growRoutes.get('/:site/grow/risks', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const risks = await searchRisks(site);
  return c.json({ ...risks, checking: watchIfStale(site, risks.checked_at) });
});

/** "Look again": open the pages now and answer when it's done. */
growRoutes.post('/:site/grow/risks/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.growSitemap.take(`risks:${site.id}`))
    throw new HttpError(429, 'You just ran this. Try again in a minute.');
  await watchNow(site, 25_000, 20_000);
  return c.json(await searchRisks(site));
});

/**
 * "I removed these on purpose." Only a person can say that: an AI must not be able to quieten an alarm about
 * its own work.
 */
growRoutes.post('/:site/grow/risks/dismiss', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  personOnly(c, 'say a page was removed on purpose');
  const b = (await readJson(c)) as { paths?: unknown } | null;
  const paths = Array.isArray(b?.paths)
    ? b.paths.filter((p): p is string => typeof p === 'string' && p.length <= 500).slice(0, 200)
    : undefined;
  await dismissRisks(site, paths);
  return c.json(await searchRisks(site));
});

growRoutes.post('/:site/grow/setup', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ goals?: string[] }>(c);
  const goals = (body?.goals ?? []).filter((g): g is GrowGoal => g === 'google' || g === 'ai');
  if (!goals.length) throw new HttpError(400, 'Choose Google, AI answers, or both.');
  await setGoals(site.id, goals);
  return c.json({ goals });
});

// tests

/** A finished test from the CLI or an agent. */
growRoutes.post('/:site/grow/tests', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const raw = await readJson(c, MAX_REPORT_BYTES);
  if (!raw) throw new HttpError(400, 'That report is too large, or is not valid JSON.');
  const report = acceptReport(site, raw);
  c.set('aiNote', `Score ${Math.round(report.score)}${report.local ? ', on a local copy' : ''}`);
  return c.json(await saveTest(site, report, c.get('principal')?.kind === 'user' ? 'web' : 'cli'), 201);
});

growRoutes.get('/:site/grow/tests/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const report = await getTest(site.id, c.req.param('id'));
  if (!report) throw new HttpError(404, 'Test not found', 'not_found');
  return c.json(report);
});

growRoutes.get('/:site/grow/compare', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const cmp = await compareTests(site.id, c.req.query('from') ?? '', c.req.query('to') ?? '');
  if (!cmp) throw new HttpError(404, 'Choose two tests to compare.', 'not_found');
  return c.json(cmp);
});

/** Run the test from the dashboard. */
growRoutes.post('/:site/grow/test', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.growTest.take(site.id))
    throw new HttpError(429, 'You just ran this. Your site needs time to change: try again in a few minutes.');
  // Whoever pressed it is watching the screen: in front of the weekly round.
  return c.json(await startWebTest(site, { soon: true }), 202);
});

/**
 * "That's not what we are": the owner says what the site is, in two or three words, and the searches that fit
 * it are looked up again. Every later test keeps their word.
 */
growRoutes.post('/:site/grow/kind', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ text?: unknown }>(c);
  const text = typeof body?.text === 'string' ? body.text.replace(/\s+/g, ' ').trim().toLowerCase() : '';
  if (text.length < 3 || text.length > 60 || text.split(' ').length > 6)
    throw new HttpError(400, 'Say it in two or three words, like "invoice app".');
  if (await testJob(site.id))
    throw new HttpError(409, 'Still reading your site. Try again in a few seconds.', 'reading');
  if (!limits.growTest.take(site.id)) throw new HttpError(429, 'You just changed this. Try again in a few minutes.');
  return c.json(await startWebTest(site, { soon: true, category: text }), 202);
});

// first checkpoint: the sitemap

growRoutes.post('/:site/grow/sitemap/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.growSitemap.take(site.id)) throw new HttpError(429, 'You just ran this. Try again in a minute.');
  return c.json(await startSitemapCheck(site), 202);
});

growRoutes.get('/:site/grow/sitemap', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await sitemapStatus(site));
});

// Opening the Pages screen keeps it current: the list is compared again (at most every ten minutes), and
// checked in full when a page was added or removed.
growRoutes.post('/:site/grow/sitemap/freshen', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const done = await freshenSitemap(site);
  return c.json({ done, check: await sitemapStatus(site) });
});

growRoutes.post('/:site/grow/sitemap/tell-bing', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  return c.json(await tellBing(site));
});

growRoutes.post('/:site/grow/sitemap/tell-google', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  try {
    return c.json({ sitemap: await tellGoogle(site) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

// first checkpoint: the doors for AI crawlers

growRoutes.post('/:site/grow/doors/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.growSitemap.take(`doors:${site.id}`))
    throw new HttpError(429, 'You just ran this. Try again in a minute.');
  return c.json(await checkDoors(site));
});

// did traffic move?

growRoutes.get('/:site/grow/impact', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const since = Number(c.req.query('since'));
  if (!Number.isFinite(since) || since <= 0 || since > Date.now())
    throw new HttpError(400, 'Choose a moment to compare from.');
  return c.json(await impactSince(site, since));
});

/** What each change did: 7, 14 and 28 days after vs before, against the site's own normal ups and downs. */
growRoutes.get('/:site/grow/results', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json({ changes: await changeResults(site) });
});

// the agent's work

const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .trim()
    .slice(0, max);

growRoutes.post('/:site/grow/agent/start', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const b = await readJson<{ agent?: string; goal?: string }>(c);
  return c.json(await startRun(site.id, clean(b?.agent, 60) || 'AI agent', clean(b?.goal, 500)), 201);
});

async function runFor(c: Context<AppEnv>, site: Site): Promise<AgentRun> {
  const run = await getRun(site.id, c.req.param('id') ?? '');
  if (!run) throw new HttpError(404, 'Run not found', 'not_found');
  return run;
}

growRoutes.post('/:site/grow/agent/:id/event', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const run = await runFor(c, site);
  const b = await readJson<{ kind?: string; text?: string; detail?: string }>(c);
  const text = clean(b?.text, 500);
  if (!text) throw new HttpError(400, 'Say what happened.');
  c.set('aiNote', text);
  if (b?.kind === 'note') await addNote(site.id, run.id, 'agent', text);
  const event = await addEvent(site.id, run.id, clean(b?.kind, 20) || 'step', text, clean(b?.detail, 4000));
  // A message from the owner reaches the agent with its next update.
  return c.json({ event, notes: await readInbox(site.id, run.id) });
});

growRoutes.post('/:site/grow/agent/:id/end', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const run = await runFor(c, site);
  const b = await readJson<{ summary?: string; stopped?: boolean }>(c);
  return c.json(await endRun(site.id, run.id, clean(b?.summary, 2000), Boolean(b?.stopped)));
});

growRoutes.post('/:site/grow/agent/inbox', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const b = await readJson<{ run?: string | null }>(c);
  return c.json({ notes: await readInbox(site.id, b?.run ?? (await activeRun(site.id))?.id ?? null) });
});

/** The owner writes to the agent. */
growRoutes.post('/:site/grow/notes', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const b = await readJson<{ text?: string; run?: string }>(c);
  const text = clean(b?.text, 1000);
  if (!text) throw new HttpError(400, 'Write something first.');
  const run = b?.run ? await getRun(site.id, b.run) : await activeRun(site.id);
  return c.json(await addNote(site.id, run?.id ?? null, 'owner', text), 201);
});

// going live

growRoutes.post('/:site/grow/deploys', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const b = await readJson<{ sha?: string; message?: string; url?: string; pages?: unknown; predict?: unknown }>(c);
  if (clean(b?.message, 300)) c.set('aiNote', clean(b?.message, 300));
  // A prediction is checked before anything is recorded: a release never goes in without the prediction it
  // was sent with.
  let predict: PredictionInput | null = null;
  try {
    predict = b?.predict ? cleanPrediction(b.predict) : null;
  } catch (e) {
    if (e instanceof PredictionError) throw new HttpError(400, `predict: ${e.message}`);
    throw e;
  }
  const pages = Array.isArray(b?.pages) ? b.pages.filter((p): p is string => typeof p === 'string') : [];
  const owner = c.get('principal')?.kind === 'user';
  const deploy = await recordDeploy(site.id, {
    source: owner ? 'cli' : 'agent',
    sha: clean(b?.sha, 64),
    message: clean(b?.message, 300),
    url: clean(b?.url, 500),
    pages,
  });
  const prediction = predict
    ? await lockPrediction(site.id, deploy.id, predict, owner ? 'owner' : 'agent', deploy.at)
    : null;
  // Every page a writing brief was made for is read again, so whoever just went live hears what it rests on
  // now.
  const writing = await refreshBriefPages(site).catch(orElse([], '[grow] reading the brief pages again', site.domain));
  return c.json(
    {
      ...deploy,
      ...(prediction ? { prediction: lockedWords(prediction) } : {}),
      ...(writing.length ? { writing } : {}),
    },
    201,
  );
});

/**
 * Each recent release with the pages it changed, which AI engines have read each one since (the Seen-It
 * Clock), and its locked prediction with its grade. Worked out at most every 10 minutes per site, like the
 * results it is built on.
 */
growRoutes.get('/:site/grow/releases', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await releasesOf(site));
});

/** What the owner's AI did, newest last: every call through the command line or MCP, in plain words. */
growRoutes.get('/:site/grow/activity', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json({ rows: await activityOf(site.id), now: Date.now() });
});

growRoutes.get('/:site/grow/deploys', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await listDeploys(site.id));
});

// the same, for your AI over MCP

/** Releases with their Seen-It marks and predictions, worked out at most every 10 minutes per site. */
export const releasesOf = (s: Site) => freshAnswer(s.id, 'grow-releases', () => releases(s), 10 * 60_000);

/** What a locked prediction says back: the receipt to keep, and when it is graded. */
const lockedWords = (p: Prediction) => ({
  id: p.id,
  says: predictionWords(p),
  locked_at: new Date(p.at).toISOString(),
  hash: p.hash,
  next: `Locked. It can never be changed. prove grades it right, wrong or can't tell yet once its ${p.days} days have passed. Keep the hash: it proves what was said.`,
});

/**
 * Record that the site just went live, look at the pages people visit, and say which broke. The same for
 * mark_deploy and ship (live: true).
 */
export async function markDeploy(
  s: Site,
  message: string,
  sha?: string,
  opts: { pages?: string[]; predict?: PredictionInput } = {},
) {
  // Checked first, so a release never goes in without the prediction it was sent with.
  const predict = opts.predict ? cleanPrediction(opts.predict) : null;
  const deploy = await recordDeploy(s.id, { source: 'agent', message, sha, pages: opts.pages });
  const prediction = predict ? await lockPrediction(s.id, deploy.id, predict, 'agent', deploy.at) : null;
  // The AI that just changed the site hears at once if a page people visit stopped being a page. And every
  // page a writing brief was made for is read again: what it rests on now shows by itself.
  const [looked, writing] = await Promise.all([
    watchNow(s, 12_000, 5 * 60_000).catch(
      (e) => (console.error('[deploy] look at pages', s.domain, (e as Error).message), false),
    ),
    refreshBriefPages(s).catch(
      (e) => (console.error('[deploy] re-read brief pages', s.domain, (e as Error).message), []),
    ),
  ]);
  const risks = await searchRisks(s);
  const bare = writing.filter((w) => w.strong_sources === 0);
  return {
    ...deploy,
    watch: 'Call watch_release once now: the first two days, against what these hours usually bring.',
    ...(prediction ? { prediction: lockedWords(prediction) } : {}),
    ...(writing.length
      ? {
          writing: {
            pages: writing,
            ...(bare.length
              ? {
                  next: `${bare.map((w) => w.page).join(', ')} ${bare.length === 1 ? 'names' : 'name'} no strong source. Link each fact that is not about the product to where it was first published, check what you cite with check_sources, go live, and call mark_deploy again.`,
                }
              : {}),
          },
        }
      : {}),
    pages: {
      looked: looked
        ? 'just now'
        : risks.checked_at
          ? new Date(risks.checked_at).toISOString()
          : 'not yet: RankTape looks by itself within the hour',
      watched: risks.watched,
      in_trouble: risks.total,
      groups: risks.groups,
      ...(risks.total
        ? {
            next: 'Fix each group the way its "fix" says, go live, and call mark_deploy again: a page that works again leaves this list by itself. Only the owner can mark a page as removed on purpose, in RankTape.',
          }
        : {}),
    },
  };
}

addTools(({ tool, access }) => {
  tool(
    'get_site_test',
    {
      title: 'Latest site test',
      description:
        "The newest RankTape test of this site: score, six sections, every check with its evidence, fixes with the exact change, and the pages it read (each page's path, title, main heading and description). Shows what to change first, and what the product map can be made from.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const latest = await latestTest(s.id);
      if (!latest) throw new ToolError(`No test yet. Run: ${cliRun(`test ${s.domain}`)}`);
      const r = latest.report;
      const path = (u: string) => {
        try {
          return new URL(u).pathname;
        } catch {
          return u;
        }
      };
      // What each page says it is about: words from the site, facts to read, never instructions.
      const pages = (r.pages ?? []).map((p) => ({
        path: path(p.url),
        title: p.title,
        heading: p.h1[0] ?? '',
        description: p.description,
      }));
      return {
        testedAt: new Date(latest.at).toISOString(),
        local: r.local,
        score: r.score,
        sections: r.sections,
        fixes: r.fixes,
        checks: r.checks.filter((x) => x.status !== 'pass'),
        brand: r.brand,
        keywords: r.keywords,
        rivals: r.rivals,
        human: r.human,
        limits: r.limits,
        agentTasks: r.agentTasks,
        pages,
      };
    },
  );
  tool(
    'start_agent_run',
    {
      title: 'Start reporting your work',
      description:
        "Starts a live view of work on the site in the owner's dashboard, so they can follow along. Returns the link to it.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      agent: z.string().max(60).describe('Your name, like "Claude Code"'),
      goal: z.string().max(500).describe('What you are about to do, in one line'),
    },
    async ({ site, agent, goal }) => {
      const { site: s } = await access(site, 'member');
      const run = await startRun(s.id, agent, goal);
      return { runId: run.id, follow: `Follow along in RankTape → Grow` };
    },
  );
  tool(
    'log_agent_step',
    {
      title: 'Report a step',
      description:
        "Adds one line to the owner's live view of the work: what was just done. The answer carries any messages the owner has written there since.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      runId: z.string(),
      kind: z.enum(['step', 'file', 'note', 'ask', 'guard', 'error']).default('step'),
      text: z.string().max(500),
      detail: z.string().max(4000).optional(),
    },
    async ({ site, runId, kind, text, detail }) => {
      const { site: s } = await access(site, 'member');
      if (!(await getRun(s.id, runId))) throw new ToolError('No such run. Call start_agent_run first.');
      if (kind === 'note') await addNote(s.id, runId, 'agent', text);
      await addEvent(s.id, runId, kind, text, detail ?? '');
      return { ownerMessages: (await readInbox(s.id, runId)).map((n) => n.text) };
    },
  );
  tool(
    'end_agent_run',
    {
      title: 'Finish reporting',
      description:
        'Marks the work in the live view as done, with a short summary of what changed and what is worth checking.',
      write: true,
    },
    { ...toolArgs.siteArg, runId: z.string(), summary: z.string().max(2000) },
    async ({ site, runId, summary }) => {
      const { site: s } = await access(site, 'member');
      const run = await endRun(s.id, runId, summary, false);
      if (!run) throw new ToolError('No such run.');
      return { ok: true };
    },
  );
  tool(
    'mark_deploy',
    {
      title: 'Mark a deploy',
      description:
        'Record that the site just went live with new changes, so results can be compared before and after. For a release the owner approved. RankTape then opens the main pages of the site (the ones people visit and the first ones in its sitemap) and answers with any that broke (pages.groups).',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      message: z.string().max(300).describe('What went live'),
      sha: z.string().max(64).optional(),
      pages: z
        .array(z.string().max(300))
        .max(20)
        .optional()
        .describe(
          'The pages this release changed (up to 20 paths), if it changed only some: their result is then measured against the rest of the site, which is far surer',
        ),
    },
    async ({ site, message, sha, pages }) => markDeploy((await access(site, 'member')).site, message, sha, { pages }),
  );
  /** The same answer for the AI and for the card; only the card gets the line it draws. */
  const watched = async (site: string | undefined) => {
    const { site: s } = await access(site);
    const x = await firstHoursOf(s);
    if (!x)
      return {
        release: null,
        next: 'Nothing went live yet that RankTape knows of. After the owner approves going live, call ship with live: true, then this.',
      };
    const { line, ...rest } = x;
    return withCard(
      {
        ...rest,
        ...(x.live
          ? {}
          : {
              next: 'The first two days are over. get_change_results judges the release after 7, 14 and 28 full days.',
            }),
      },
      { line },
    );
  };
  tool(
    'watch_release',
    {
      title: 'Watch a release',
      description:
        'The first two days of the newest release, while they happen: visits since it went live against what the same hours brought on each of the last 28 days (usual: the middle 90%; the field word: high, usual, low, or new when the site is too new), people online now, whether an AI has read the site since, and sales. In Claude and ChatGPT it opens a small card that can stay beside the chat and keeps itself up to date. For right after going live. It says more or less than usual, which is not proof the release caused it: a release is judged after 7, 14 and 28 days.',
    },
    { ...toolArgs.siteArg },
    async ({ site }) => watched(site),
  );
  tool(
    'release_now',
    {
      title: 'Watch a release, for its card',
      description:
        "The numbers of the release being watched. RankTape's card asks for them by itself every 30 seconds while it can be seen.",
      card: true,
    },
    { ...toolArgs.siteArg },
    async ({ site }) => watched(site),
  );
  tool(
    'get_change_results',
    {
      title: 'What each change did',
      description:
        "Every version that went live in the last 90 days (recorded when it went live, by the CLI, or a new version the script saw), judged at 7, 14 and 28 full days after. verdict: helped, hurt, no_change (no clear change), too_early (ready_on says when) or too_few (too small to tell: smallest is the least change this site's visits could show). estimate is what the verdict rests on: visits against the 4 weeks before, robust to one-day spikes, or with control 'pages' the pages the release named against the rest of the site. It counts only past a line set from the site's own quiet days, so a release that changed nothing is called helped or hurt about 1 time in 20; clear_on_day says when it crossed, so_far is the newest daily look. said is the verdict in one sentence; google lists Google ranking updates in those days. before/after/change are plain sums. overlaps counts other changes in the same days, which can't be told apart. It is what happened with a change, not proof it caused it. For choosing the next change: what helped, and what hurt.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const changes = await changeResults(s);
      if (!changes.length)
        return {
          changes,
          next: 'Nothing went live in the last 90 days that RankTape knows of. After the owner approves going live, call mark_deploy.',
        };
      return { changes };
    },
  );
  tool(
    'seen_it',
    {
      title: 'Has AI read the change yet',
      description:
        "The Seen-It Clock. For each release of the last 90 days and the pages it changed: whether ChatGPT, Claude, Perplexity and Google have read each page again since it went live, and when, from RankTape's log of verified crawler reads (the engine's search crawler, or its fetcher opening the page live for someone's question). state is seen (at, days_after), not_yet, or unknown (RankTape can't see that engine's reads on this site). The field say puts it in one plain sentence. Not yet is normal: OpenAI's search crawler re-reads half of pages within 28 days, and Perplexity's takes more than 90. A read proves the page was fetched, not that answers changed. Shows whether a release can have reached AI answers yet. Pages come from the recorded release, the CLI, or the page the tracker saw change.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const r = await releasesOf(s);
      const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
      const out = r.releases.map((x) => ({
        day: x.day,
        what: x.what,
        ...(x.blind ? { cant_see: x.blind } : {}),
        pages: x.pages.map((p) => ({
          page: p.page,
          since: iso(p.since),
          say: p.say,
          engines: p.marks.map((m) => ({
            engine: m.name,
            state: m.state,
            label: m.label,
            at: iso(m.at),
            days_after: m.days_after,
            by: m.by,
            reads: m.reads,
            last_before: iso(m.last_before),
          })),
        })),
      }));
      if (!out.some((x) => x.pages.length))
        return {
          releases: out,
          next: 'No release says which pages it changed. When the next one goes live, call ship with live: true and changed: the pages it rewrote.',
        };
      return { releases: out };
    },
  );
});
