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

interface EndedRun {
  id: string;
  at: number;
  endedAt: number;
  by: Run['by'];
  agent?: string;
  stopped?: boolean;
  aiStarted: boolean;
  parts: RunPart[];
  came: string[];
}

const KEEP_RUNS = 30;
const READ_FRESH_MS = 10 * 60_000;
const JUST_ENDED_MS = 30 * 60_000;
const TODO = 'run';

const tell = (siteId: string) => publish(siteId, 'grow', { type: 'traffic-run' });

const KEPT_SQL = `SELECT doc, at, CASE WHEN doc = 'search' THEN NULL ELSE value END AS value FROM grow_library WHERE site_id = ? AND doc IN ('run', 'runs', 'serps', 'ai', 'researched', 'gaps', 'search')`;

interface Kept {
  run: Run | null;
  runs: EndedRun[];
  serps: Record<string, SavedSerp>;
  answers: AiAnswer[];
  researched: number;
  gaps: SavedGaps | null;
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
    followed: [
      ...keep,
      ...[...view.tracked.map((t) => t.keyword), ...areaSearches(profile)].filter((k) => !have.has(runSearchKey(k))),
    ],
    chances: view.searches,
    pages: known.pages.pages
      .filter((p) => p.who !== 'none' && p.stage !== 'hidden')
      .map((p) => ({ about: topic(checkOf.get(p.page), p.page) })),
    questions: view.ai.questions.map((q) => ({ question: q.question, lastAt: q.lastAt })),
    seen: keep.length ? {} : Object.fromEntries(Object.entries(facts.serps).map(([k, v]) => [k, v.at])),
    names: known.names,
    google: !(google?.connected && google.property),
  });
  return { jobs, brand: view.brand, pages: known.checks.length };
}

function areaSearches(profile: ProductProfile | null): string[] {
  const out: string[] = [];
  for (const i of [0, 1]) for (const a of profile?.areas ?? []) if (a.searches[i]) out.push(a.searches[i]!);
  return out;
}

const placesBefore = (searches: string[], facts: RunFacts, began: number, had: Run['before'] = {}): Run['before'] => {
  const before: Run['before'] = { ...had };
  for (const q of searches) {
    const key = runSearchKey(q);
    const was = facts.serps[key];
    if (was && was.at < began && !(key in before)) before[key] = { place: was.place, engine: was.engine };
  }
  return before;
};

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

async function addAreas(site: Site): Promise<Run | null> {
  const k = await kept(site.id);
  const run = k.run;
  if (!run || run.endedAt) return null;
  const facts = factsFrom(site, k);
  const fresh = await plan(site, facts, run.jobs.searches);
  const hadSearch = new Set(run.jobs.searches.map(runSearchKey));
  const added = fresh.jobs.searches.filter((q) => !hadSearch.has(runSearchKey(q)));
  const hadQuestion = new Set(run.jobs.questions.map(runQuestionKey));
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

const frozen = (progress: RunProgress, note: EndedRun | undefined): RunProgress =>
  note ? { ...progress, parts: note.parts, came: note.came, aiStarted: note.aiStarted } : progress;

async function close(
  site: Site,
  run: Run,
  progress: RunProgress,
  facts: RunFacts,
  history: EndedRun[],
  now: number,
): Promise<{ run: Run; note: EndedRun }> {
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
    ...(research === 'started' ? { early: true } : research === 'recent' ? { pages } : {}),
    ...(by === 'ai' ? { aiAt: now } : {}),
    ...(agent ? { agent } : {}),
  };
  await library.write(site.id, 'run', run);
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
    earlier: k.runs.filter((h) => h.id !== run?.id).slice(0, 6),
    ask: {
      mcp: runAsk(site.domain, 'mcp'),
      cli: runAsk(site.domain, 'cli', cli),
      either: runAsk(site.domain, 'either', cli),
    },
  };
}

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
  const sheet = runSheet(run, progress!, {
    site: site.domain,
    brand: run.brand || site.domain,
    via: opts.via,
    more: Boolean(run.early && !run.endedAt && facts.research),
  });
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
