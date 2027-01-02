import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { ROLE_RANK } from '../auth/accounts';
import { siteAccess, type AppEnv } from '../auth/middleware';
import type { Site } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { finishWeek, weekKept } from '../brain/mine';
import { startWebTest, testJob } from './jobs';
import type { LabResult } from '@ranktape/engine';
import { dataforseoOn } from '../suppliers/dataforseo';
import { follow, numbersNow, rankingsPage } from './bought';
import { ideasFor, lookNow, looksView, type Look, type Way } from './look';
import { chooseLookMarket } from './market';
import type { Gap } from '@ranktape/engine';
import { checkKeywords, spotsView, type Spot } from './spots';
import type { Side } from './race';
import { isReading, moveMarket, nameRivals, raceSaid, raceView, saveTheirs, startReading, takeMove } from './racing';
import { openRun, runJobs, runView } from './run';
import { briefWithOwner } from './interview';
import { latestTest } from './store';
import { nameCheck } from './name';
import { breakdown, readFilters } from '../api/stats';
import { resolvePeriod } from '../api/period';
import {
  nameSearch,
  AI_TASK_RULES,
  checkGoogle,
  checkSources,
  gapsView,
  rankingsSaid,
  readGaps,
  feedIndex,
  feedMetrics,
  feedSearch,
  feedSerp,
  logAiAnswer,
  pagePlan,
  researchJob,
  researchIfStale,
  runLab,
  runnable,
  savedLab,
  setItem,
  startResearch,
  trafficToday,
  trafficView,
} from './traffic';
import { orElse } from '../lib/fellback';

/** A look as an AI reads it. */
function lookSaid(l: Look & { ways: Way[] }) {
  const [g, a] = [l.google, l.ai];
  return {
    search: l.query,
    looked_at: new Date(l.at).toISOString(),
    ...(l.from ? { seen_from: `${l.from.name} (${l.from.language})` } : {}),
    google:
      g.state === 'here'
        ? {
            your_place: g.side.place,
            ...(g.side.you !== undefined ? { your_strength: g.side.you } : {}),
            first_page: g.side.results.map((r) => ({
              place: r.place,
              site: r.host,
              title: r.title,
              ...(r.url || r.door ? { url: r.url || r.door } : {}),
              ...(r.who ? { is: r.who } : {}),
              ...(r.strength !== undefined ? { strength: r.strength } : {}),
              kind: r.kind,
            })),
            ...(g.side.answer
              ? {
                  googles_ai_answer: {
                    names_you: g.side.answer.named,
                    read: g.side.answer.sources,
                    answer: g.side.answer.text,
                  },
                }
              : {}),
            ...(g.side.asks?.length ? { people_also_ask: g.side.asks } : {}),
          }
        : { state: g.state, ...(g.state === 'failed' ? { why: g.why } : {}) },
    chatgpt:
      a.state === 'here'
        ? {
            names_you: a.side.named,
            your_position: a.side.position,
            names: a.side.others,
            searched_for: a.side.searches,
            pages_it_read: a.side.read,
            read_yours: a.side.readYou,
            points_to: a.side.sources.map((s) => ({ url: s.url, title: s.title, kind: s.kind })),
            answer: a.side.text,
          }
        : { state: a.state, ...(a.state === 'failed' ? { why: a.why } : {}) },
    do_next: l.ways,
    ...(l.near?.length
      ? {
          easier_searches: l.near.map((n) => ({
            search: n.search,
            websites_with_a_page: n.sites,
            ...(n.fits ? { fits_you: true } : {}),
          })),
        }
      : {}),
    ...(l.plan?.state === 'here'
      ? {
          page_plan: {
            ...(l.plan.side.page ? { improve: l.plan.side.page } : { make: l.plan.side.address }),
            title: l.plan.side.title,
            first_sentence: l.plan.side.first,
            parts: l.plan.side.parts,
            ask_the_owner: l.plan.side.bring,
          },
        }
      : {}),
  };
}

/** Grow's Traffic page, for the screen, the CLI and your AI over MCP. All three do exactly the same things. */
export const trafficRoutes = new Hono<AppEnv>();

const MAX_FEED_BYTES = 8_000_000;

function needsAccount(c: Context<AppEnv>) {
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
}

/** A problem with what was sent is the sender's to fix, so it says what's wrong instead of "server error". */
async function say<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}

async function marketOf(site: Site): Promise<{ country: string; fromGoogle: number | null }> {
  const [countries, google] = await Promise.all([
    breakdown(site, resolvePeriod('30d', site.timezone), {}, 'country', 1).catch(
      orElse([], '[name] the top country', site.domain),
    ),
    breakdown(
      site,
      resolvePeriod('7d', site.timezone),
      readFilters({ 'f.channel': 'organic_search' }),
      'source',
      20,
    ).catch(orElse(null, '[name] the visits from Google', site.domain)),
  ]);
  const top = String(countries[0]?.name ?? '');
  return {
    country: /^[A-Z]{2}$/i.test(top) ? top.toUpperCase() : '',
    fromGoogle: google
      ? google.filter((r) => /google/i.test(String(r.name))).reduce((s, r) => s + Number(r.visitors ?? 0), 0)
      : null,
  };
}

/**
 * Your name, now: what the search boxes offer as someone types it (asked again every half hour, from the
 * country most visitors come from), where a search for it really puts the site, and how many people Google
 * sent this week.
 */
trafficRoutes.get('/:site/grow/name', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const latest = await latestTest(site.id);
  const name = (latest?.report.brand?.name || site.name || site.domain.split('.')[0] || '').trim().slice(0, 60);
  const [market, found] = await Promise.all([marketOf(site), nameSearch(site, name)]);
  const { check, checking } = name ? nameCheck(site, name, market.country) : { check: null, checking: false };
  return c.json({ name, market: market.country, check, checking, found, fromGoogle: market.fromGoogle });
});

trafficRoutes.get('/:site/grow/traffic', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await trafficView(site));
});

/**
 * Only today's visits and reads: small, so the page can ask again the moment the live stream says something
 * happened.
 */
trafficRoutes.get('/:site/grow/traffic/today', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await trafficToday(site));
});

trafficRoutes.get('/:site/grow/traffic/pages', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const page = c.req.query('page');
  const limit = Number(c.req.query('limit'));
  return c.json(
    await say(() =>
      pagePlan(site, {
        page: page ? page.slice(0, 500) : undefined,
        stage: c.req.query('stage') || undefined,
        limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
      }),
    ),
  );
});

/**
 * What competitors have pages for and this site doesn't, as it was last read. For the command line and the
 * owner's AI: the screen has it as a step in "What to do".
 */
trafficRoutes.get('/:site/grow/traffic/gaps', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const limit = Number(c.req.query('limit'));
  return c.json(await gapsView(site, { limit: Number.isFinite(limit) && limit > 0 ? limit : undefined }));
});

/** Read the competitors' lists of pages now. `competitors` names them by website, and is remembered. */
trafficRoutes.post('/:site/grow/traffic/gaps', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  // No body at all means "read again with the same competitors".
  const body = (await readJson<{ competitors?: unknown; limit?: unknown }>(c, 20_000).catch(() => null)) ?? {};
  if (!limits.growSitemap.take(`gaps:${site.id}`))
    throw new HttpError(429, 'You ran this many times just now. Try again in a few minutes.');
  const limit = Number(body.limit);
  return c.json(
    await say(async () => {
      const { dropped } = await readGaps(site, {
        competitors: Array.isArray(body.competitors) && body.competitors.length ? body.competitors : undefined,
      });
      return gapsView(site, { dropped, limit: Number.isFinite(limit) && limit > 0 ? limit : undefined });
    }),
  );
});

/**
 * The keyword lab with its numbers at once: the phrases are free, how many people search each comes from our
 * supplier.
 */
async function labNow(site: Site, seed: string): Promise<LabResult> {
  const lab = await runLab(site, seed);
  return (await numbersNow(
    site,
    lab.keywords.map((k) => k.text),
  ))
    ? ((await savedLab(site, lab.seed)) ?? lab)
    : lab;
}

/** One press: open every page, read what ranks, look for you elsewhere. */
trafficRoutes.post('/:site/grow/traffic/research', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (researchJob(site.id)) return c.json(researchJob(site.id), 202);
  if (!limits.growResearch.take(site.id))
    throw new HttpError(429, 'You just ran this. Your site needs time to change. Try again a little later.');
  // The research reads your name and rivals from the test, so a site that has never had one gets one too.
  if (!(await testJob(site.id)) && !(await latestTest(site.id)))
    void startWebTest(site).catch((e: Error) => console.error('[grow] first test', site.domain, e.message));
  return c.json(startResearch(site), 202);
});

trafficRoutes.post('/:site/grow/traffic/feed/search', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<Record<string, unknown>>(c, MAX_FEED_BYTES);
  if (!body) throw new HttpError(400, 'That is too large, or not valid JSON.');
  const saved = await say(() => feedSearch(site, body));
  void researchIfStale(site).catch(orElse(undefined, '[traffic] the research after a feed', site.domain));
  return c.json(saved);
});

trafficRoutes.post('/:site/grow/traffic/feed/index', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ rows?: unknown; results?: unknown }>(c, MAX_FEED_BYTES);
  return c.json(await say(() => feedIndex(site, body?.rows ?? body?.results ?? [])));
});

trafficRoutes.post('/:site/grow/traffic/feed/serp', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ query: string; results: unknown; engine?: string }>(c);
  if (!body) throw new HttpError(400, 'Send the search and its results.');
  return c.json(await say(() => feedSerp(site, body)));
});

trafficRoutes.post('/:site/grow/traffic/feed/keywords', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ rows?: unknown; source?: unknown }>(c, MAX_FEED_BYTES);
  return c.json(
    await say(() => feedMetrics(site, body?.rows ?? [], typeof body?.source === 'string' ? body.source : undefined)),
  );
});

/**
 * "Check Google now" for one search: its first ten bought from the site's share (free when anyone asked it
 * today).
 */
trafficRoutes.post('/:site/grow/traffic/google', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ query?: unknown }>(c, 2_000);
  if (!body || typeof body.query !== 'string' || !body.query.trim())
    throw new HttpError(400, 'Say which search to check.');
  if (!limits.checkGoogle.take(site.id))
    throw new HttpError(429, 'Google was checked many times for this site just now. Try again in a few minutes.');
  return c.json(await say(() => checkGoogle(site, String(body.query))));
});

/**
 * See it live (look.ts): the real Google page and the real ChatGPT answer for a search, as they were last
 * seen.
 */
trafficRoutes.get('/:site/grow/look', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const [view, ideas] = await Promise.all([
    looksView(site),
    ideasFor(site).catch(orElse([], '[look] what to look at next', site.domain)),
  ]);
  return c.json({ ...view, ideas });
});

trafficRoutes.post('/:site/grow/look', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ query?: unknown }>(c, 2_000);
  if (!limits.look.take(site.id)) throw new HttpError(429, 'Many looks in a short time. Try again in a few minutes.');
  return c.json(await say(() => lookNow(site, body?.query)), 202);
});

/**
 * Which country's Google a look opens. It moves the look alone: the places followed in Rankings stay where
 * they are.
 */
trafficRoutes.put('/:site/grow/look/market', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ country?: unknown; language?: unknown }>(c, 1_000);
  if (typeof body?.country !== 'string') throw new HttpError(400, 'Pick a country.');
  if (!limits.look.take(`from:${site.id}`))
    throw new HttpError(429, 'You changed this many times just now. Try again in a few minutes.');
  const { country, name, language, languageName } = await say(() =>
    chooseLookMarket(site, String(body.country), typeof body.language === 'string' ? body.language : undefined),
  );
  return c.json({ country, name, language, languageName });
});

/**
 * Open spots (spots.ts): what people type about the thing this site sells, that few have made a page for.
 * Reading them starts the look when there is none.
 */
trafficRoutes.get('/:site/grow/spots', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await spotsView(site, { start: ROLE_RANK[role] >= ROLE_RANK.member }));
});

trafficRoutes.post('/:site/grow/spots', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ thing?: unknown }>(c, 2_000);
  const thing = String(body?.thing ?? '').trim();
  if (thing.length < 2) throw new HttpError(400, 'Say what you sell.');
  if (!limits.spots.take(site.id))
    throw new HttpError(429, 'Many of these in a short time. Try again in a few minutes.');
  return c.json(await spotsView(site, { thing, start: true }), 202);
});

trafficRoutes.post('/:site/grow/traffic/ai', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<Record<string, unknown>>(c);
  return c.json(await say(() => logAiAnswer(site, body ?? {})));
});

trafficRoutes.post('/:site/grow/traffic/lab', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ seed?: string }>(c);
  if (!limits.growLab.take(site.id))
    throw new HttpError(429, "That's a lot of ideas in a short time. Try again in a few minutes.");
  return c.json(await say(() => labNow(site, body?.seed ?? '')));
});

trafficRoutes.get('/:site/grow/traffic/lab', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const lab = await savedLab(site, c.req.query('seed') ?? '');
  if (!lab) throw new HttpError(404, 'Not looked up yet.', 'not_found');
  return c.json(lab);
});

trafficRoutes.post('/:site/grow/traffic/track', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ keywords?: string[]; remove?: boolean }>(c);
  return c.json(await say(() => follow(site, body?.keywords ?? [], Boolean(body?.remove))));
});

trafficRoutes.post('/:site/grow/traffic/brief', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ query?: string; page?: string }>(c);
  if (!limits.heavy.take(`brief:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  return c.json(await say(() => briefWithOwner(site, body?.query ?? '', body?.page)));
});

/**
 * Before citing: what kind of source each address is and whether it is still there. Or everything one page of
 * the site points to.
 */
trafficRoutes.post('/:site/grow/traffic/sources', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ urls?: unknown; page?: string; query?: string }>(c);
  if (!body || (!body.page && !Array.isArray(body.urls)))
    throw new HttpError(400, 'Send the addresses you want to cite, or your page.');
  if (!limits.heavy.take(`cite:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  return c.json(
    await say(() =>
      checkSources(site, {
        urls: body.urls,
        page: typeof body.page === 'string' ? body.page.slice(0, 500) : undefined,
        query: typeof body.query === 'string' ? body.query.slice(0, 200) : undefined,
      }),
    ),
  );
});

// you and your rivals, search by search

const SIDES = new Set<Side>(['theirs', 'behind', 'ahead']);

/** The race: every search you or a rival is found for, with who stands where. */
trafficRoutes.get('/:site/grow/race', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await raceView(site));
});

/** The same for the command line and the owner's AI. */
trafficRoutes.get('/:site/grow/traffic/race', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const limit = Number(c.req.query('limit'));
  const side = c.req.query('side') as Side | undefined;
  return c.json(
    await raceSaid(site, {
      limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
      side: side && SIDES.has(side) ? side : undefined,
      rival: c.req.query('rival'),
      unsure: c.req.query('unsure') === '1',
    }),
  );
});

/** Read them now: whoever was not read this month. Answers at once, and the screen is told when it ends. */
trafficRoutes.post('/:site/grow/race', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!dataforseoOn())
    throw new HttpError(409, "Bought search data is off on this server. Your AI can send a rival's searches instead.");
  if (!isReading(site.id) && !limits.growSitemap.take(`race:${site.id}`))
    throw new HttpError(429, 'You ran this many times just now. Try again in a few minutes.');
  startReading(site);
  return c.json({ reading: isReading(site.id) }, 202);
});

/** A search is taken on: its place today is kept, so the screen can say later what came of it. */
trafficRoutes.post('/:site/grow/race/took', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ q?: unknown }>(c, 1_000);
  if (typeof body?.q !== 'string' || !body.q) throw new HttpError(400, 'Say which search.');
  if (!limits.growSitemap.take(`took:${site.id}`))
    throw new HttpError(429, 'You changed this many times just now. Try again in a few minutes.');
  return c.json(await takeMove(site, body.q.slice(0, 200)));
});

/** Who the rivals are, by website: at most five, remembered for every part of Grow. */
trafficRoutes.put('/:site/grow/race/rivals', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ rivals?: unknown }>(c, 5_000);
  if (!limits.growSitemap.take(`rivals:${site.id}`))
    throw new HttpError(429, 'You changed this many times just now. Try again in a few minutes.');
  return c.json(await say(() => nameRivals(site, body?.rivals)));
});

/** Which country's Google, and in which language. */
trafficRoutes.put('/:site/grow/race/market', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ country?: unknown; language?: unknown }>(c, 1_000);
  if (typeof body?.country !== 'string') throw new HttpError(400, 'Pick a country.');
  if (!limits.growSitemap.take(`market:${site.id}`))
    throw new HttpError(429, 'You changed this many times just now. Try again in a few minutes.');
  return c.json(
    await say(() =>
      moveMarket(site, String(body.country), typeof body.language === 'string' ? body.language : undefined),
    ),
  );
});

/** What a rival is found for, read by the owner's AI in a tool of its own. */
trafficRoutes.post('/:site/grow/traffic/feed/rival', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<Record<string, unknown>>(c, MAX_FEED_BYTES);
  return c.json(await say(() => saveTheirs(site, body ?? {})));
});

// where the site stands, search by search

/** For the screen: every search that was looked up, with the first ten of each and the sites met most. */
trafficRoutes.get('/:site/grow/rankings', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await rankingsPage(site));
});

/** The same for the command line and the owner's AI. */
trafficRoutes.get('/:site/grow/traffic/rankings', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  const limit = Number(c.req.query('limit'));
  return c.json(await rankingsSaid(site, { limit: Number.isFinite(limit) && limit > 0 ? limit : undefined }));
});

// a run: one press, and everything is looked at again

/** The run on screen: its parts, what came back, and the runs before it. */
trafficRoutes.get('/:site/grow/run', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await runView(site));
});

/** The owner presses Run. One run at a time: pressing while one is open answers with that one. */
trafficRoutes.post('/:site/grow/run', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!limits.heavy.take(`run:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  await say(() => openRun(site, c.get('principal')?.kind === 'user' ? 'you' : 'ai'));
  return c.json(await runView(site), 201);
});

/**
 * The run as jobs for an AI working in a terminal (`ranktape run`). Over MCP the same thing is the tool
 * run_checks.
 */
trafficRoutes.post('/:site/grow/run/jobs', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ agent?: unknown; cannot?: unknown; again?: unknown }>(c);
  if (!limits.heavy.take(`run:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  const cannot = Array.isArray(body?.cannot)
    ? body.cannot.filter((x): x is string => typeof x === 'string').slice(0, 4)
    : [];
  return c.json(
    await say(() =>
      runJobs(site, {
        via: 'cli',
        agent: typeof body?.agent === 'string' ? body.agent : undefined,
        cannot,
        again: body?.again === true,
      }),
    ),
  );
});

const STATES = new Set(['open', 'done', 'skip', 'ai']);

trafficRoutes.post('/:site/grow/traffic/item', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const body = await readJson<{ id?: string; state?: string; proof?: string }>(c);
  if (!body?.id || !STATES.has(body.state ?? ''))
    throw new HttpError(400, 'Say which item, and open, done, skip or ai.');
  const by = c.get('principal')?.kind === 'user' ? 'you' : 'ai';
  if (body.state === 'done') await say(() => finishWeek(site, body.id!));
  return c.json(await say(() => setItem(site, body.id!, body.state as 'open', { proof: body.proof, by })));
});

/** What the owner handed to their AI, with the rules for doing it. */
export async function aiTasks(site: Site) {
  const [v, week] = await Promise.all([trafficView(site), weekKept(site.id)]);
  const job = week?.answer?.what === 'ai' ? week.job : null;
  return {
    rules: AI_TASK_RULES.map(runnable),
    kit: { name: v.brand, url: `https://${v.domain}`, one_line: v.about, category: v.category },
    tasks: [
      ...(job ? [{ id: job.id, title: job.title, how: job.how }] : []),
      ...v.plan.filter((p) => p.state === 'ai').map((p) => ({ id: `plan:${p.id}`, title: p.title, how: p.prompt })),
      ...v.recommend
        .filter((r) => r.state === 'ai')
        .map((r) => ({ id: r.id, title: r.title, how: r.how, where: r.href, links: r.links, words: r.draft })),
    ],
  };
}

trafficRoutes.get('/:site/grow/traffic/tasks', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  needsAccount(c);
  return c.json(await aiTasks(site));
});

// the same, for your AI over MCP

const rows = z.array(z.record(z.string(), z.unknown())).max(6000);

addTools(({ tool, access }) => {
  tool(
    'get_growth_plan',
    {
      title: 'Growth plan',
      description:
        "What's really happening with this site in search, and what to do next, biggest blocker first: Google's numbers, what fell and why, what's climbing, every page's stage (on the site, listed by Google, shown, clicked by a stranger, visited, bought), the searches closest to page one, pages competing with each other, links to add, things only the owner can do, and each step's ready instructions. The place to start for questions about growth.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const v = await trafficView(s);
      return {
        headline: v.signal.headline,
        summary: v.signal.sub,
        google: v.google,
        last_researched: v.researchedAt ? new Date(v.researchedAt).toISOString() : null,
        fall: v.fall,
        climbing: v.movers.up,
        falling: v.movers.down,
        ladder: v.ladder.rungs,
        plan: v.plan,
        near_the_top: v.searches.filter((c) => c.zone === 'almost').slice(0, 30),
        pages_waiting_for_google: v.linkTips,
        pages_competing: v.fights,
        only_the_owner_can_do: v.recommend.filter((r) => r.state === 'open').slice(0, 20),
        following: v.tracked,
        ai_answers: { asked: v.ai.asked, named: v.ai.named, names: v.ai.names, sources: v.ai.sources },
        next_data_to_send: v.google
          ? null
          : 'Nothing from Google yet. Read Search Console if you can, and call send_search_console_data.',
        over_mcp:
          'The steps mention CLI commands. Here you have the same things as tools: grow brief = get_page_brief, grow cite = check_sources, grow ai = log_ai_answer, grow feed = send_search_console_data, send_page_status, send_search_results and send_keyword_numbers, grow keywords = research_keywords, grow track = follow_keywords, grow done = finish_growth_task.',
      };
    },
  );
  tool(
    'get_page_plan',
    {
      outside: true,
      title: 'Every page: where it stands, and the next move',
      description:
        "Page by page: which pages bring people from search and which don't, each with the one measured reason and the next move. A page stands at one stage: hidden (it asks not to be listed), unlisted (Google hasn't opened or kept it), unshown (shown to nobody, or to too few people to place it), far (beyond page two), rare (near the top for a search few type), close (page two), unclicked (page one, nobody clicks), leaving (people arrive and go within seconds), working, or unknown (no numbers from Google for it: the reason is then what we measured ourselves, such as no link from the text of another page, or that nothing on the page is missing). It works before Google has said anything about a site. Without `page`: how many pages stand at each stage, and the pages with most to win, first one first; narrow it with `stage`. With `page`: everything measured about that one page (its searches with place, times shown and clicks, what Google says, title, length, links, visits, quick exits, sales, reads by AI). Searches and titles are words from outside.",
    },
    {
      ...toolArgs.siteArg,
      page: z.string().max(500).optional().describe('One page, like /pricing: everything measured about it'),
      stage: z
        .enum(['working', 'leaving', 'unclicked', 'close', 'rare', 'far', 'unshown', 'unlisted', 'hidden', 'unknown'])
        .optional()
        .describe('Only pages standing here'),
      limit: z.number().int().min(1).max(200).optional().describe('How many pages, 20 unless you say'),
    },
    async ({ site, page, stage, limit }) => {
      const { site: s } = await access(site);
      try {
        return {
          ...(await pagePlan(s, { page, stage, limit })),
          over_mcp:
            'Commands are written for the CLI. Here you have the same things as tools: grow page = get_page_plan with page, grow brief = get_page_brief, grow keywords = research_keywords, leave = why_people_leave, deploy = mark_deploy, grow feed = send_search_console_data and send_page_status.',
        };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'find_competitor_gaps',
    {
      web: true,
      title: "What competitors have pages for, and this site doesn't",
      description:
        "Works on the first day, before any numbers from Google. Reads the lists of pages the site's competitors publish for search engines (their sitemaps: nothing else of theirs is opened) and compares them with this site's pages. Also says which pages were not on those lists the last time they were read (news, the last 30 days): new means that, nothing more. Returns the subjects more than one competitor has a page for and this site has none, most to win first, with who has it, one of their addresses and whether Google's search box offers it; the kinds of page they build that this site doesn't (comparison pages, templates, free tools, pages for one kind of customer); and their pages about this site. It shows that pages are there, not how many people they bring. Without arguments it answers from the last read, which any key may see. `competitors` (two to five websites, like acme.com) names them and reads now; `again` reads now with the same ones. Reading now takes about 10 seconds and needs a key that may change things.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      competitors: z
        .array(z.string().max(300))
        .max(10)
        .optional()
        .describe('Their websites, like acme.com. The first five are read, and remembered'),
      again: z.boolean().optional().describe('Read their lists again now'),
      limit: z.number().int().min(1).max(40).optional().describe('How many subjects, 12 unless you say'),
    },
    async ({ site, competitors, again, limit }) => {
      // What was read before is for anybody who may see the site. Reading their lists now, or naming who the
      // competitors are, changes what is kept: that takes a key that may change things.
      const now = Boolean(competitors?.length || again);
      const { site: s } = await access(site, now ? 'member' : 'viewer');
      const over_mcp =
        'Commands are written for the CLI. Here you have the same things as tools: grow gaps = find_competitor_gaps, grow brief = get_page_brief, grow feed serp = send_search_results, grow pages = get_page_plan, deploy = mark_deploy.';
      try {
        const saved = await gapsView(s, { limit });
        if (!now && saved.read_at) return { ...saved, over_mcp };
        if (!now) await access(site, 'member');
        if (!limits.growSitemap.take(`gaps:${s.id}`))
          throw new ToolError('This ran many times just now. Try again in a few minutes.');
        const { dropped } = await readGaps(s, { competitors: competitors?.length ? competitors : undefined });
        return { ...(await gapsView(s, { limit, dropped })), over_mcp };
      } catch (e) {
        if (e instanceof ToolError) throw e;
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'get_competitor_keywords',
    {
      outside: true,
      title: 'Competitor keywords: what rivals are found for',
      description:
        "Competitor keywords and competitor rankings. Every search this site or one of its rivals (up to five) is found for on Google in the site's own country, with who stands where: each place has the page that holds it, how it is known (Search Console's average for this site; read from Google that day; or the last time the data supplier saw it) and its date. With each search: people a month (Google Ads), how hard page one is (0 to 100), what the searcher wants, and in_reach (true when this site already holds page one for three searches at least as hard; null when it can't be told). `side`: theirs = a rival is found and this site isn't, behind = a rival stands above, ahead = this site leads. start_with is the most promising one. page_you_have names this site's page about it: improve it, don't double it. someone_smaller_is_there: a site on page one with weaker links, proof it can be won. Only searches that fit the product are listed and counted (fits_because); not_sure counts the others. Nobody but Google has a rival's full list, and nothing here is estimated. Search words and names are other people's words.",
    },
    {
      ...toolArgs.siteArg,
      side: z.enum(['theirs', 'behind', 'ahead']).optional().describe('Only these. All of them unless you say'),
      rival: z.string().max(300).optional().describe('Only searches this rival is in, by website, like acme.com'),
      limit: z.number().int().min(1).max(200).optional().describe('How many searches, 30 unless you say'),
      unsure: z.boolean().optional().describe('The searches that say nothing about this product instead'),
    },
    async ({ site, side, rival, limit, unsure }) => {
      const { site: s } = await access(site);
      return raceSaid(s, { side, rival, limit, unsure });
    },
  );
  tool(
    'save_competitor_keywords',
    {
      title: "Send a rival's searches",
      description:
        "Keeps the searches a competitor ranks for, from a keyword tool the owner has (Ahrefs, Semrush) or a file they exported. They join the race on the owner's Rivals page with the tool's name beside them. Takes the rival's website, `source` (the tool and the date it shows), and rows of { keyword, place, url, volume, difficulty, intent, date }: `keyword` and `place` are needed, the rest when the tool gives it. Up to 5,000 rows; the best 1,000 are kept, and a new list replaces that rival's old one. The numbers are for the country the site is set to on Google. A website that isn't a rival yet becomes one while there is room (five at most). This site's own website works too, when Search Console isn't connected. The numbers are the tool's own, not worked out.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      rival: z.string().max(300).describe('Whose searches, by website, like acme.com'),
      source: z.string().min(2).max(60).describe('The tool and the date it shows, like "Ahrefs, 24 December"'),
      rows: z
        .array(z.record(z.string(), z.unknown()))
        .min(1)
        .max(5000)
        .describe('{ keyword, place, url?, volume?, difficulty?, intent?, date? }'),
      total: z.number().int().min(0).optional().describe('How many searches the tool says they rank for in all'),
    },
    async ({ site, rival, source, rows, total }) => {
      const { site: s } = await access(site, 'member');
      try {
        return await saveTheirs(s, { rival, source, rows, total });
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'get_rankings',
    {
      outside: true,
      title: 'Rankings: where the site stands, search by search',
      description:
        "Every search that was looked up for this site: its place among the first ten results (in the search that was used when it was looked up, named in search_used: the owner's AI's own search, or \"Google's Web tab, via DataForSEO\" when RankTape bought Google's results: its plain list of links, because Google's main page shows robots made-up results), its place at the look before when the same search was used, the page of the site that holds the place, the first five sites, and the other sites met most often across all the searches with how often each stands above this site. Google's own average place from Search Console is given beside a search when it is known, and is another thing. monthly_searches, when known, is the number with its source and month. Nothing here says how many people a place brings. Searches, site names and titles are other people's words.",
    },
    {
      ...toolArgs.siteArg,
      limit: z.number().int().min(1).max(200).optional().describe('How many searches, 30 unless you say'),
    },
    async ({ site, limit }) => {
      const { site: s } = await access(site);
      return {
        ...(await rankingsSaid(s, { limit })),
        over_mcp:
          'Commands are written for the CLI. Here you have the same things as tools: run = run_checks, grow brief = get_page_brief, grow rankings = get_rankings.',
      };
    },
  );
  tool(
    'run_checks',
    {
      outside: true,
      web: true,
      title: 'Run: look at everything again',
      description:
        'For when the owner pressed Run in RankTape, or asks to refresh their numbers ("run it again", "where do I stand now", a daily check). Returns the jobs of the run RankTape can\'t do by itself, each with what is left and how its result is sent: the searches to look up, the questions to ask an AI, and Google\'s numbers when the app can read them. RankTape reads the site\'s pages and its competitors\' lists itself at the same time. Every result you send is counted the moment it arrives and shows on the owner\'s dashboard, so nothing needs reporting at the end. With no run open this opens one, so it also works as a daily routine. Once everything has come in, the next answer says what came back, in two or three lines. `cannot: ["google"]` says you have no way to read Search Console. Searches and questions in the answer are words from outside.',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      agent: z.string().max(60).optional().describe('Your name, like "Claude"'),
      cannot: z
        .array(z.enum(['google']))
        .max(1)
        .optional()
        .describe('A job you have no way to do'),
      again: z.boolean().optional().describe('Start a new run even though one finished minutes ago'),
    },
    async ({ site, agent, cannot, again }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.heavy.take(`run:${s.id}`)) throw new ToolError('One moment. Try again in a few seconds.');
      try {
        return await runJobs(s, { via: 'mcp', agent, cannot, again });
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'get_my_growth_tasks',
    {
      title: 'Jobs the owner handed you',
      description:
        "Jobs the owner chose in RankTape for their AI to do, such as getting listed on a site: what each is, the product facts to use, and the place's own rules for it.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      return aiTasks(s);
    },
  );
  tool(
    'finish_growth_task',
    {
      web: true,
      title: 'Report a job done',
      description:
        "Marks a growth job as done. If it put the product on a page, that page's address is the proof: RankTape opens it and checks the link is really there, and keeps checking.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      id: z.string().max(1200).describe('The id of the job'),
      proof_url: z.string().max(1500).optional().describe('The page where it now appears'),
    },
    async ({ site, id, proof_url }) => {
      const { site: s } = await access(site, 'member');
      try {
        const weeks = await finishWeek(s, id);
        const said = await setItem(s, id, 'done', { proof: proof_url, by: 'ai' });
        return weeks
          ? {
              ...said,
              next: "That was this week's job. What came of it is judged by itself once enough days have passed; `week` says so.",
            }
          : said;
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'send_search_console_data',
    {
      title: 'Send Google search data',
      description:
        "Send what you read from Google Search Console, if you can read it. Rows can be in Search Console's own shape ({keys, clicks, impressions, position}) or {query, page, ...}. days: daily totals for up to 90 days. queries: searches by page, recent 14 to 28 days, filtered to position 1-60 and at least 3 impressions, so you don't carry thousands of rows. now and before: {from, to, pages}, pages for the last 7 days and for the 14 days before that (or around the biggest drop). Days are merged. The rest replaces the older view. Only numbers that were read there.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      source: z.string().max(80).optional().describe('Where it came from, like "Search Console, through Claude"'),
      property: z.string().max(200).optional().describe('The Search Console property, like "sc-domain:example.com"'),
      days: rows.optional().describe('Daily totals, up to 90 days'),
      queries: rows
        .optional()
        .describe('Searches by page, last 14 to 28 days, position 1-60 and at least 3 impressions'),
      now: z
        .object({ from: z.string(), to: z.string(), pages: rows })
        .optional()
        .describe('Pages over a recent stretch'),
      before: z
        .object({ from: z.string(), to: z.string(), pages: rows })
        .optional()
        .describe('The same pages over the stretch before, to compare'),
    },
    async ({ site, ...body }) => {
      const { site: s } = await access(site, 'member');
      try {
        const saved = await feedSearch(s, body);
        void researchIfStale(s).catch(orElse(undefined, '[traffic] the research after a feed', s.domain));
        return saved;
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'send_page_status',
    {
      title: 'Send what Google says about pages',
      description:
        "Send Search Console's URL Inspection answers as they come, or rows of {url, coverage, lastRead, link}. This fills in which pages Google has listed, and which it hasn't opened yet.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      rows: rows.describe('URL Inspection answers as they come, or {url, coverage, lastRead, link}'),
    },
    async ({ site, rows: r }) => {
      const { site: s } = await access(site, 'member');
      return feedIndex(s, r);
    },
  );
  tool(
    'send_search_results',
    {
      title: 'Send search results',
      description:
        "Keeps the top results of a search the owner wanted looked up, as they were really found, with the search they came from. RankTape reads how open the search is for a young site, notes your position, and checks each list-style page for your rivals' names and yours.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      query: z.string().max(200).describe('The search, as typed'),
      results: z
        .array(z.object({ url: z.string().max(1500), title: z.string().max(300).optional() }))
        .max(20)
        .describe('The top results in order, first one first'),
      engine: z.string().max(60).optional().describe('Which search you used'),
    },
    async ({ site, query, results, engine }) => {
      const { site: s } = await access(site, 'member');
      try {
        return await feedSerp(s, { query, results, engine });
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'send_keyword_numbers',
    {
      title: 'Send keyword numbers',
      description:
        "Keeps search volume, difficulty and cost per click that the owner has from a keyword tool, with the tool's name in source. They appear next to each keyword in the lab with that source, and only those numbers: RankTape never estimates a volume. A number you send is never replaced by an older one RankTape bought.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      rows: z
        .array(
          z.object({
            keyword: z.string().max(200),
            volume: z.number().optional(),
            difficulty: z.number().optional(),
            cpc: z.number().optional(),
          }),
        )
        .max(5000)
        .describe('One row per keyword, from your keyword tool'),
      source: z.string().max(80).optional().describe('Which tool the numbers came from, like "Ahrefs, through Claude"'),
    },
    async ({ site, rows: r, source }) => {
      const { site: s } = await access(site, 'member');
      return feedMetrics(s, r, source);
    },
  );
  tool(
    'log_ai_answer',
    {
      title: 'Log an AI answer',
      description:
        'Keeps what an AI answered to a buyer question the owner wanted checked: whether the site was named, who else was, and the pages the answer leaned on, with the AI and search it came from. Those pages become the outreach list. Only for an answer that was really given.',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      question: z.string().max(300).describe('The buyer question you asked'),
      engine: z.string().max(80).describe('Which AI and search you used, like "ChatGPT with search"'),
      named: z.boolean().describe('Was this site named in the answer?'),
      recommended: z
        .boolean()
        .optional()
        .describe('Only if the answer told the buyer to pick this site, not just named it'),
      position: z.number().optional().describe('Its place among the products named, 1 = first'),
      others: z.array(z.string().max(60)).max(20).optional().describe('The other products or sites named'),
      sources: z.array(z.string().max(1000)).max(30).optional().describe('Addresses the answer leaned on'),
      note: z
        .string()
        .max(500)
        .optional()
        .describe('Anything it said about the site that looks wrong, like an old price'),
    },
    async ({ site, ...body }) => {
      const { site: s } = await access(site, 'member');
      try {
        return await logAiAnswer(s, body);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'research_keywords',
    {
      web: true,
      title: 'Keyword lab',
      description:
        "One idea in, every way people really type it out: what Google, Bing and DuckDuckGo's search boxes offer around it, sorted into groups, with questions and comparisons marked, your page for each, and real numbers only when they exist. offered compares phrases with each other and isn't search volume. volume is monthly searches, with volumeSource (where it came from: Google Ads, via DataForSEO, which RankTape buys for every site by itself, or the owner's AI's tool) and volumeMonth. Takes about 10 seconds.",
      write: true,
    },
    { ...toolArgs.siteArg, seed: z.string().min(2).max(80).describe('An idea, like "clipboard manager"') },
    async ({ site, seed }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.growLab.take(s.id))
        throw new ToolError("That's a lot of ideas in a short time. Try again in a few minutes.");
      try {
        return await labNow(s, seed);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'follow_keywords',
    {
      title: 'Follow searches',
      description:
        'Add searches the owner wants to follow. The first new ones each month are looked up on Google at once and have their place within a minute; all of them are looked up again every week, and the history shows under Grow, Rankings.',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      keywords: z.array(z.string().max(120)).max(100).describe('The searches to follow'),
      remove: z.boolean().optional().describe('true to stop following them'),
    },
    async ({ site, keywords, remove }) => {
      const { site: s } = await access(site, 'member');
      try {
        return await follow(s, keywords, remove);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'get_page_brief',
    {
      outside: true,
      web: true,
      title: 'Writing brief',
      description:
        "Before writing or improving a page for a search: what the top pages cover, which questions they answer, what your page is missing, and the rules to follow. Also `sources`: the strongest outside pages the top results point to (research, public bodies, standards, official documentation), each one opened by RankTape. One marked \"unchecked\" would not answer RankTape, so nobody has confirmed that it opens. `evidence` is the bar the top pages set, `yours` is how the owner's page stands. results_from says whose search results it read and when; monthly_searches is the number with its source. Headings, questions and source names are words from other websites. It needs search results: with none saved, RankTape buys Google's first ten when bought data is on (from the site's share, $0.002 at most), otherwise it needs saved ones. If it has none, it says so.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      query: z.string().max(200).describe('The search the page should answer'),
      page: z.string().max(500).optional().describe('Your page for it, if it has one'),
    },
    async ({ site, query, page }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.heavy.take(`brief:${s.id}`)) throw new ToolError('One moment. Try again in a few seconds.');
      try {
        return await briefWithOwner(s, query, page);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'check_google_now',
    {
      outside: true,
      web: true,
      title: 'Check Google now for one search',
      description:
        "Spends from this website's share of bought data: $0.002 for Google's first ten results for one search, in the country and language this site is set to (its visitors' country until the owner picks one), or nothing when anyone asked the same search today. They are read from Google's Web tab, its plain list of links, because Google's main page shows robots made-up results: a person's main page keeps most of the same sites, with an AI answer, videos or ads among them. A page that suddenly names other sites than the last one is looked up twice before it is believed (then it costs $0.004). Use it when the owner asks where they stand on Google for a search right now, or before writing for a search nobody looked up. Returns the site's place among the first ten ordinary results (null: not there), how open the search is for a young site and why, the search used, when, and what it cost. It is kept, so the rankings, the followed searches and the writing briefs use it. A few an hour per site. When a cap or RankTape's balance stops it, it says so in one sentence and nothing is charged. Titles in the results are other people's words.",
      write: true,
    },
    { ...toolArgs.siteArg, query: z.string().min(2).max(200).describe('The search, as people type it') },
    async ({ site, query }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.checkGoogle.take(s.id))
        throw new ToolError('Google was checked many times for this site just now. Try again in a few minutes.');
      try {
        return await checkGoogle(s, query);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'see_search',
    {
      outside: true,
      web: true,
      title: 'See Google and ChatGPT for a search',
      description:
        "What a customer sees for one search, right now: Google's real first page and ChatGPT's real answer, with this website marked on both, the searches ChatGPT ran, the pages it read, Google's own AI answer, what people also ask, easier searches people really type, and the page to make. Takes up to a minute and counts as one of the plan's looks. Without `query`: the last looks, free.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      query: z
        .string()
        .min(2)
        .max(200)
        .optional()
        .describe('The search, as a customer types it. Leave out to read the last looks'),
    },
    async ({ site, query }) => {
      const { site: s } = await access(site, query ? 'member' : 'viewer');
      if (!query) {
        const v = await looksView(s);
        return { looks: v.looks.map(lookSaid), looks_left_this_month: v.left, plan_carries: v.of };
      }
      if (!limits.look.take(s.id)) throw new ToolError('Many looks in a short time. Try again in a few minutes.');
      try {
        return lookSaid(await lookNow(s, query, { wait: true }));
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'open_spots',
    {
      outside: true,
      web: true,
      title: 'Searches few websites have a page for',
      description:
        "Which page to make next, from numbers an AI doesn't have. For what this website sells: the searches people really type (Google's own box, the most typed first) next to how many websites have made that page, counted in 2.4 billion addresses. First come the searches Google already shows this website for (its Search Console) without a page made for them. With `keywords` it checks ideas instead: of 505 that an AI called low competition, 346 were typed by nobody. Free. A small count is room, not a promise.",
    },
    {
      ...toolArgs.siteArg,
      thing: z
        .string()
        .min(2)
        .max(60)
        .optional()
        .describe(
          'What is sold, as a customer would type it, like "invoicing app". Leave out to use what the site sells',
        ),
      keywords: z
        .array(z.string().min(2).max(100))
        .min(1)
        .max(40)
        .optional()
        .describe('Check these instead: does anybody type them, and how many websites have made the page?'),
    },
    async ({ site, thing, keywords }) => {
      const { site: s } = await access(site, thing || keywords ? 'member' : 'viewer');
      if ((thing || keywords) && !limits.spots.take(s.id))
        throw new ToolError('Many of these in a short time. Try again in a few minutes.');
      const TYPED = ['nobody seems to', 'a little', 'often', 'very often'];
      const said = (x: Gap & Partial<Spot>) => ({
        search: x.search,
        people_type_it: x.often === null ? undefined : TYPED[x.often],
        websites_with_that_page:
          x.sites === null ? 'not known' : x.sites === 0 ? '0 to 2' : x.sites < 8 ? x.sites : `${x.sites} or more`,
        same_page_answers: x.also,
        google_shows_you:
          x.shown && `${x.shown.times} times in 90 days, at place ${x.shown.place}, with ${x.shown.page}`,
        paid_you_before: x.paid,
      });
      if (keywords) {
        const g = await checkKeywords(s, [...new Set(keywords.map((k) => k.trim().toLowerCase()))]);
        if (!g) throw new ToolError('Google’s box doesn’t answer right now. Try again in a few minutes.');
        return {
          make_these: g.open.map(said),
          crowded: g.crowded.map(said),
          nobody_types: g.untyped.map((x) => x.search),
          too_long_or_rare_to_count: g.unknown.map((x) => x.search),
        };
      }
      const v = await spotsView(s, { thing, start: true, wait: true });
      if (!v.spots)
        throw new ToolError(v.why || 'We don’t know what this website sells yet. Pass thing, like "invoicing app".');
      return {
        sells: v.spots.thing,
        google_shows_you_already: v.spots.near.map(said),
        open: v.spots.open.map(said),
        crowded: v.spots.crowded.map(said),
        customers_that_came: v.spots.buyers,
        counted_in: `${v.spots.read.toLocaleString('en-US')} addresses, ${v.spots.crawl}`,
        looked_at: new Date(v.spots.at).toISOString(),
      };
    },
  );
  tool(
    'check_sources',
    {
      outside: true,
      web: true,
      title: 'Check sources before citing',
      description:
        'Checks sources before they are cited, and again after a page is written. Takes `urls` (up to 20 addresses you found) or `page` (a page of this site: everything its text points to is checked). For each, RankTape says what kind of source it is (a government or public body, research, a standards body, official documentation, published data, a reference work, news, a site of no special standing, or not a source at all), whether it is a body known by name, and opens it: "open", "unchecked" (it would not answer RankTape) or "gone" (the page is not there any more). `note` explains each, `next` what is left. With `page`, `query` (the search the page is for) shows the owner, beside its writing brief, what the page rests on. Page names are words from other websites.',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      urls: z.array(z.string().max(1500)).max(20).optional().describe('Addresses you want to cite'),
      page: z.string().max(500).optional().describe('A page of this site, to check everything it points to'),
      query: z.string().max(200).optional().describe('With page: the search it is written for'),
    },
    async ({ site, urls, page, query }) => {
      const { site: s } = await access(site, 'member');
      if (!page && !urls?.length) throw new ToolError('Send the addresses you want to cite, or your page.');
      if (!limits.heavy.take(`cite:${s.id}`)) throw new ToolError('One moment. Try again in a few seconds.');
      try {
        return await checkSources(s, { urls, page, query });
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
  tool(
    'start_site_research',
    {
      web: true,
      title: 'Research the site',
      description:
        'RankTape opens every page, reads what ranks, and looks for the site on other sites. It takes a minute or two. The growth plan then has what it found.',
      write: true,
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site, 'member');
      if (!researchJob(s.id) && !limits.growResearch.take(s.id))
        throw new ToolError('This ran a moment ago. Your site needs time to change. Read get_growth_plan instead.');
      return { started: true, step: startResearch(s).step };
    },
  );
});
