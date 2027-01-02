import { watchedAnswers } from '../aiwatch/answers';
import {
  planRun,
  readSerp,
  RUN_QUESTIONS,
  RUN_QUIET_MS,
  RUN_WAIT_MS,
  runAsk,
  runProgress,
  runQuestionKey,
  runSearchKey,
  runSheet,
  sayable,
  topic,
  type AiAnswer,
  type Fetcher,
  type Run,
  type RunFacts,
  type RunJobs,
  type RunPart,
  type RunProgress,
  type RunSheet,
} from '@ranktape/engine';
import { db, type Site } from '../db/app';
import { gscState } from '../gsc/gsc';
import { cliCommand } from '../lib/cli';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';
import { setTodos } from '../setup/routes';
import { engineFetcher } from './fetcher';
import type { SavedGaps } from './gaps';
import { startWebTest, testJob } from './jobs';
import { getProfile, onProfileSaved, PROFILE_STALE_MS, profileHow, type ProductProfile } from './profile';
import { latestTest } from './store';
import {
  COMPETITORS_STEP,
  library,
  researchJob,
  runnable,
  startResearch,
  trafficFacts,
  withoutFalse,
  type SavedSerp,
} from './traffic';
import { orElse, tell as damaged } from '../lib/fellback';

/**
 * A run: one press, and everything about the site is looked at again. We read the site's pages and its
 * competitors' lists ourselves; the owner's own AI looks up where the site stands in a search and what an AI
 * answers a buyer, and sends each result as it gets it. The count on screen is made only from what arrived
 * (see the engine's `run`).
 *
 * One run at a time per site. It closes by itself: when everything is back, or when the AI went quiet.
 */

/** What is kept of a run that ended, newest first. */
interface EndedRun {
  id: string;
  at: number;
  endedAt: number;
  by: Run['by'];
  agent?: string;
  stopped?: boolean;
  /** an AI took part: it asked for the jobs, or sent a result */
  aiStarted: boolean;
  parts: RunPart[];
  came: string[];
}

const KEEP_RUNS = 30;
/** A reading of the site this fresh is not made again for a new run. */
const READ_FRESH_MS = 10 * 60_000;
/** An AI asking again this soon after a run ended is asking what came back, not for a new run. */
const JUST_ENDED_MS = 30 * 60_000;
const TODO = 'run';

const tell = (siteId: string) => publish(siteId, 'grow', { type: 'traffic-run' });

/**
 * What a run is counted from, in one read, asked every few seconds while a run is on screen. Google's numbers
 * and the pages themselves can be large and are not needed here: of Google's numbers only the time they came
 * in is read.
 */
const KEPT_SQL = `SELECT doc, at, CASE WHEN doc = 'search' THEN NULL ELSE value END AS value FROM grow_library WHERE site_id = ? AND doc IN ('run', 'runs', 'serps', 'ai', 'researched', 'gaps', 'search')`;

interface Kept {
  run: Run | null;
  runs: EndedRun[];
  serps: Record<string, SavedSerp>;
  answers: AiAnswer[];
  researched: number;
  gaps: SavedGaps | null;
  /** when Google's numbers last came in through an AI */
  googleAt: number | null;
}

async function kept(siteId: string): Promise<Kept> {
  const rows = await db.all<{ doc: string; at: number | string; value: string | null }>(KEPT_SQL, siteId);
  const by = new Map(rows.map((r) => [r.doc, r]));
  const read = <T>(doc: string, empty: T): T => {
    const raw = by.get(doc)?.value;
    if (raw === undefined || raw === null) return empty;
    try {
      return withoutFalse(doc, JSON.parse(raw) as T);
    } catch (e) {
      damaged(`[run] reading the saved ${doc}`, siteId, e);
      return empty;
    }
  };
  const google = by.get('search');
  return {
    run: read<Run | null>('run', null),
    runs: read<EndedRun[]>('runs', []),
    serps: read<Record<string, SavedSerp>>('serps', {}),
    answers: [...read<AiAnswer[]>('ai', []), ...(await watchedAnswers(siteId))],
    researched: read<number>('researched', 0),
    gaps: read<SavedGaps | null>('gaps', null),
    googleAt: google ? Number(google.at) || null : null,
  };
}

function factsFrom(site: Site, k: Kept): RunFacts {
  const serps: RunFacts['serps'] = {};
  for (const s of Object.values(k.serps)) {
    const key = runSearchKey(s.query);
    if (!serps[key] || serps[key]!.at < s.at)
      serps[key] = { at: s.at, place: readSerp(s.query, s.results, site.domain).you, engine: s.engine };
  }
  const job = researchJob(site.id);
  return {
    serps,
    answers: k.answers.map((a) => ({
      question: a.question,
      at: a.at,
      named: a.named,
      recommended: a.recommended,
      engine: a.engine,
    })),
    googleAt: k.googleAt,
    research: job ? { step: job.step, done: job.done, of: job.of, competitors: job.step === COMPETITORS_STEP } : null,
    researchedAt: k.researched || null,
    competitors: k.gaps?.at
      ? { at: k.gaps.at, read: k.gaps.result.read.filter((r) => r.found).length, tried: k.gaps.result.read.length }
      : null,
  };
}

/**
 * What a run looks up, from what is known of the site right now. `keep` are searches already in the run: they
 * stay, in their order, and the rest is added after them.
 */
async function plan(
  site: Site,
  facts: RunFacts,
  keep: string[] = [],
): Promise<{ jobs: RunJobs; brand: string; pages: number }> {
  const [{ view, facts: known }, google, profile] = await Promise.all([
    trafficFacts(site),
    gscState(site).catch(orElse(null, '[run] the Search Console state', site.domain)),
    getProfile(site.id).catch(orElse(null, '[run] the product map', site.domain)),
  ]);
  const checkOf = new Map(known.checks.map((c) => [c.page, c]));
  const have = new Set(keep.map(runSearchKey));
  const jobs = planRun({
    // The owner's own searches, then what buyers type in each area of the product (the first two of each
    // area).
    followed: [
      ...keep,
      ...[...view.tracked.map((t) => t.keyword), ...areaSearches(profile)].filter((k) => !have.has(runSearchKey(k))),
    ],
    chances: view.searches,
    // What each page is about, most to win first. A page nobody is meant to find through search is left out.
    pages: known.pages.pages
      .filter((p) => p.who !== 'none' && p.stage !== 'hidden')
      .map((p) => ({ about: topic(checkOf.get(p.page), p.page) })),
    questions: view.ai.questions.map((q) => ({ question: q.question, lastAt: q.lastAt })),
    // Adding to a run keeps its own searches first: only a new run sorts by what was not looked up for
    // longest.
    seen: keep.length ? {} : Object.fromEntries(Object.entries(facts.serps).map(([k, v]) => [k, v.at])),
    names: known.names,
    google: !(google?.connected && google.property),
  });
  return { jobs, brand: view.brand, pages: known.checks.length };
}

/** The main searches of each product area, the main area first: two each, so every area is looked up in a run. */
function areaSearches(profile: ProductProfile | null): string[] {
  const out: string[] = [];
  for (const i of [0, 1]) for (const a of profile?.areas ?? []) if (a.searches[i]) out.push(a.searches[i]!);
  return out;
}

/** Where each search stood before the run began. A result that came in during the run is not a "before". */
const placesBefore = (searches: string[], facts: RunFacts, began: number, had: Run['before'] = {}): Run['before'] => {
  const before: Run['before'] = { ...had };
  for (const q of searches) {
    const key = runSearchKey(q);
    const was = facts.serps[key];
    if (was && was.at < began && !(key in before)) before[key] = { place: was.place, engine: was.engine };
  }
  return before;
};

/**
 * Our reading of the site is done: what it found (new pages, the site's name and competitors) adds jobs,
 * once. If that can't be worked out, the run goes on with the jobs it has.
 */
async function addFound(site: Site, run: Run, facts: RunFacts): Promise<Run> {
  let next: Run = { ...run, early: false };
  try {
    const fresh = await plan(site, facts, run.jobs.searches);
    const have = new Set(run.jobs.questions.map(runQuestionKey));
    const questions = [
      ...run.jobs.questions,
      ...fresh.jobs.questions.filter((q) => !have.has(runQuestionKey(q))),
    ].slice(0, Math.max(RUN_QUESTIONS, run.jobs.questions.length));
    const added = fresh.jobs.searches.filter(
      (q) => !run.jobs.searches.some((x) => runSearchKey(x) === runSearchKey(q)),
    );
    next = {
      ...next,
      brand: fresh.brand || run.brand,
      pages: fresh.pages,
      jobs: { searches: fresh.jobs.searches, questions, google: run.jobs.google },
      before: placesBefore(added, facts, run.at, run.before),
    };
  } catch (e) {
    console.error('[grow] run: could not add what the reading found', site.domain, (e as Error).message);
  }
  await library.write(site.id, 'run', next);
  tell(site.id);
  return next;
}

/**
 * A map of the product saved while a run is open (the run's first job asks for one) adds each area's searches
 * and questions to that same run, so this run already covers every area. Everything the run had stays, in its
 * order.
 */
async function addAreas(site: Site): Promise<Run | null> {
  const k = await kept(site.id);
  const run = k.run;
  if (!run || run.endedAt) return null;
  const facts = factsFrom(site, k);
  const fresh = await plan(site, facts, run.jobs.searches);
  const hadSearch = new Set(run.jobs.searches.map(runSearchKey));
  const added = fresh.jobs.searches.filter((q) => !hadSearch.has(runSearchKey(q)));
  const hadQuestion = new Set(run.jobs.questions.map(runQuestionKey));
  // At most one run's worth of new questions: enough for every area, not a second run.
  const asked = fresh.jobs.questions.filter((q) => !hadQuestion.has(runQuestionKey(q))).slice(0, RUN_QUESTIONS);
  if (!added.length && !asked.length) return run;
  const next: Run = {
    ...run,
    jobs: { ...run.jobs, searches: [...run.jobs.searches, ...added], questions: [...run.jobs.questions, ...asked] },
    before: placesBefore(added, facts, run.at, run.before),
  };
  await library.write(site.id, 'run', next);
  tell(site.id);
  return next;
}
onProfileSaved(async (site) => void (await addAreas(site)));

/**
 * A run that is over shows what was true when it closed. Results keep coming in afterwards (the next run, an
 * AI looking something up): they belong to no run that already ended.
 */
const frozen = (progress: RunProgress, note: EndedRun | undefined): RunProgress =>
  note ? { ...progress, parts: note.parts, came: note.came, aiStarted: note.aiStarted } : progress;

/** Closes a run as it stands, keeps a note of it, and takes the job off the AI's list. */
async function close(
  site: Site,
  run: Run,
  progress: RunProgress,
  facts: RunFacts,
  history: EndedRun[],
  now: number,
): Promise<{ run: Run; note: EndedRun }> {
  // It ended when the last thing arrived, or when the waiting was up: not at the moment somebody happened to
  // look.
  const endedAt = Math.min(
    now,
    progress.finished
      ? Math.max(run.at, progress.lastAt)
      : progress.aiStarted
        ? progress.lastAt + RUN_QUIET_MS
        : run.at + RUN_WAIT_MS,
  );
  const ended: Run = { ...run, endedAt, ...(progress.finished ? {} : { stopped: true }) };
  const after = runProgress(ended, facts, now);
  const note: EndedRun = {
    id: run.id,
    at: run.at,
    endedAt,
    by: run.by,
    ...(run.agent ? { agent: run.agent } : {}),
    ...(ended.stopped ? { stopped: true } : {}),
    aiStarted: after.aiStarted,
    parts: after.parts,
    came: after.came,
  };
  await library.write(site.id, 'runs', [note, ...history.filter((h) => h.id !== run.id)].slice(0, KEEP_RUNS));
  await library.write(site.id, 'run', ended);
  await setTodos(site, { done: [TODO] }).catch(orElse(undefined, "[run] ticking off the AI's job", site.domain));
  tell(site.id);
  return { run: ended, note };
}

/** The run as it stands now. A run that is over is closed here, whoever happens to look first. */
async function settled(
  site: Site,
  k: Kept,
  now: number,
): Promise<{ run: Run | null; progress: RunProgress | null; facts: RunFacts }> {
  const facts = factsFrom(site, k);
  let run = k.run;
  if (!run) return { run: null, progress: null, facts };
  if (run.endedAt)
    return {
      run,
      progress: frozen(
        runProgress(run, facts, now),
        k.runs.find((h) => h.id === run!.id),
      ),
      facts,
    };
  if (run.early && facts.researchedAt !== null && facts.researchedAt >= run.at) run = await addFound(site, run, facts);
  const progress = runProgress(run, facts, now);
  if (!(progress.finished || progress.gaveUp)) return { run, progress, facts };
  const ended = await close(site, run, progress, facts, k.runs, now);
  return { run: ended.run, progress: frozen(runProgress(ended.run, facts, now), ended.note), facts };
}

/** Starts a run, or answers with the one already open. */
export async function openRun(
  site: Site,
  by: Run['by'],
  opts: { agent?: string; fetcher?: Fetcher; now?: number } = {},
): Promise<Run> {
  const now = opts.now ?? Date.now();
  const had = await settled(site, await kept(site.id), now);
  if (had.run && !had.run.endedAt) return had.run;

  const { jobs, brand, pages } = await plan(site, had.facts);
  let research: Run['research'] = 'none';
  const lastRead = had.facts.researchedAt;
  if (researchJob(site.id)) research = 'started';
  else if (lastRead && now - lastRead < READ_FRESH_MS) research = 'recent';
  else if (limits.growResearch.take(site.id)) {
    // The research reads the site's name and competitors from the test, so a site that never had one gets one
    // too.
    if (!opts.fetcher && !(await testJob(site.id)) && !(await latestTest(site.id)))
      void startWebTest(site).catch((e: Error) => console.error('[grow] first test', site.domain, e.message));
    startResearch(site, opts.fetcher ?? engineFetcher);
    research = 'started';
  } else if (lastRead) research = 'recent';

  const agent = sayable(opts.agent ?? '', 40);
  const run: Run = {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
    at: now,
    by,
    brand,
    jobs,
    before: placesBefore(jobs.searches, had.facts, now),
    cannot: [],
    research,
    // A reading that starts now adds to the run when it is done; one made before says how many pages it
    // opened.
    ...(research === 'started' ? { early: true } : research === 'recent' ? { pages } : {}),
    ...(by === 'ai' ? { aiAt: now } : {}),
    ...(agent ? { agent } : {}),
  };
  await library.write(site.id, 'run', run);
  // An AI connected over MCP looks at its list of jobs when the owner next talks to it: the run waits there
  // too.
  if (by === 'you')
    await setTodos(site, {
      todo: {
        key: TODO,
        who: 'ai',
        text: 'Run: look up where the site stands and what AI says',
        ai: runAsk(site.domain, 'mcp'),
      },
    }).catch(orElse(undefined, "[run] adding the AI's job", site.domain));
  tell(site.id);
  return run;
}

/**
 * What the screen shows: the run with its parts, what came back, the runs before it, and the request that
 * starts an AI.
 */
export async function runView(site: Site, now = Date.now()) {
  const k = await kept(site.id);
  const { run, progress } = await settled(site, k, now);
  const cli = cliCommand();
  return {
    run:
      run && progress
        ? {
            id: run.id,
            at: run.at,
            by: run.by,
            agent: run.agent ?? null,
            endedAt: run.endedAt ?? null,
            stopped: Boolean(run.stopped),
            parts: progress.parts,
            needsAi: progress.needsAi,
            aiStarted: progress.aiStarted,
            lastAt: progress.lastAt,
            came: progress.came,
          }
        : null,
    // The run on screen is the newest: the list is the ones before it.
    earlier: k.runs.filter((h) => h.id !== run?.id).slice(0, 6),
    ask: {
      mcp: runAsk(site.domain, 'mcp'),
      cli: runAsk(site.domain, 'cli', cli),
      either: runAsk(site.domain, 'either', cli),
    },
  };
}

/**
 * The run as a sheet of jobs for the owner's AI. Asking is what starts the AI's part: with no run open it
 * opens one itself, so "do a run every morning" needs nobody at the dashboard.
 */
export async function runJobs(
  site: Site,
  opts: { via: 'mcp' | 'cli'; agent?: string; cannot?: string[]; again?: boolean; fetcher?: Fetcher; now?: number },
): Promise<RunSheet> {
  const now = opts.now ?? Date.now();
  let k = await kept(site.id);
  let { run, progress, facts } = await settled(site, k, now);
  const justEnded = run?.endedAt && now - run.endedAt < JUST_ENDED_MS && !opts.again;
  if (!run || (run.endedAt && !justEnded)) {
    run = await openRun(site, 'ai', { agent: opts.agent, fetcher: opts.fetcher, now });
    k = await kept(site.id);
    facts = factsFrom(site, k);
    progress = runProgress(run, facts, now);
  }
  if (!run.endedAt) {
    const agent = sayable(opts.agent ?? '', 40);
    const cannot = opts.cannot?.includes('google') && run.jobs.google && !run.cannot.includes('google');
    if (!run.aiAt || (agent && !run.agent) || cannot) {
      run = {
        ...run,
        aiAt: run.aiAt ?? now,
        ...(agent && !run.agent ? { agent } : {}),
        ...(cannot ? { cannot: [...run.cannot, 'google' as const] } : {}),
      };
      await library.write(site.id, 'run', run);
      tell(site.id);
      progress = runProgress(run, facts, now);
      if (progress.finished) {
        const ended = await close(site, run, progress, facts, k.runs, now);
        run = ended.run;
        progress = frozen(runProgress(run, facts, now), ended.note);
      }
    }
  }
  // While our reading is still going, what it finds adds jobs: an AI with nothing left is told to come back.
  const sheet = runSheet(run, progress!, {
    site: site.domain,
    brand: run.brand || site.domain,
    via: opts.via,
    more: Boolean(run.early && !run.endedAt && facts.research),
  });
  // Nobody has mapped what the site offers yet, or the map is old: that comes first, since every area gets
  // its own searches, questions and rivals from it.
  const profile = run.endedAt
    ? undefined
    : await getProfile(site.id).catch(orElse(null, '[run] the product map', site.domain));
  if (profile === null || (profile && now - profile.at > PROFILE_STALE_MS)) {
    const save =
      opts.via === 'mcp'
        ? 'Then call save_product_profile.'
        : 'Then save it with `ranktape grow map save --file map.json`: `ranktape grow map --help` shows its shape.';
    sheet.jobs.unshift({
      job: 'profile',
      title: profile ? 'Map the product again' : 'Map the product first',
      how: `${profileHow(opts.via)} ${save}`,
      left: ['map the product'],
      done: 0,
      of: 1,
    });
  }
  if (opts.via === 'mcp') return sheet;
  return { ...sheet, jobs: sheet.jobs.map((j) => ({ ...j, how: runnable(j.how) })), then: runnable(sheet.then) };
}
