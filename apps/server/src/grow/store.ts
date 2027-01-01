import { compareReports, gotIn, type Comparison, type Report } from '@ranktape/engine';
import { db, type Site } from '../db/app';
import { randomId } from '../lib/crypto';
import { HttpError } from '../lib/http';
import { publish } from '../live/live';

const KEEP_TESTS = 60;
const STALE_RUN_MS = 2 * 3_600_000;

export type GrowGoal = 'google' | 'ai';

export async function getGoals(siteId: string): Promise<GrowGoal[]> {
  const row = await db.get<{ goals: string }>('SELECT goals FROM grow_setup WHERE site_id = ?', siteId);
  return row ? (JSON.parse(row.goals) as GrowGoal[]) : [];
}

export async function setGoals(siteId: string, goals: GrowGoal[], now = Date.now()): Promise<void> {
  await db.run(
    'INSERT INTO grow_setup (site_id, goals, updated_at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET goals = excluded.goals, updated_at = excluded.updated_at',
    siteId,
    JSON.stringify(goals),
    now,
  );
}

export interface TestSummary {
  id: string;
  score: number;
  local: boolean;
  source: string;
  at: number;
  sections: Array<{ id: string; score: number | null }>;
  fixes: number;
  pages: number;
}

interface TestRow {
  id: string;
  site_id: string;
  report_id: string;
  score: number;
  local: number;
  source: string;
  run_id: string | null;
  report: string;
  created_at: number;
}

type Brief = Pick<TestSummary, 'sections' | 'fixes' | 'pages'>;
const briefOf = (report: Report): Brief => ({
  sections: report.sections.map((s) => ({ id: s.id, score: s.score })),
  fixes: report.fixes.length,
  pages: report.pages.length,
});

export async function listTests(siteId: string, limit = KEEP_TESTS): Promise<TestSummary[]> {
  const rows = await db.all<
    Pick<TestRow, 'id' | 'score' | 'local' | 'source' | 'created_at'> & {
      summary: string | null;
      report: string | null;
    }
  >(
    'SELECT id, score, local, source, created_at, summary, CASE WHEN summary IS NULL THEN report END AS report FROM grow_tests WHERE site_id = ? ORDER BY created_at DESC, seq DESC LIMIT ?',
    siteId,
    limit,
  );
  return rows.map((r) => {
    let brief: Brief;
    if (r.summary) brief = JSON.parse(r.summary) as Brief;
    else {
      brief = briefOf(JSON.parse(r.report ?? '{"sections":[],"fixes":[],"pages":[]}') as Report);
      void db
        .run('UPDATE grow_tests SET summary = ? WHERE id = ? AND summary IS NULL', JSON.stringify(brief), r.id)
        .catch((e) => console.error('[grow] could not save a test summary', (e as Error).message));
    }
    return { id: r.id, score: r.score, local: Boolean(r.local), source: r.source, at: r.created_at, ...brief };
  });
}

const HOLD_ALL = 24 * 1024 * 1024;
const HOLD_ONE = 3 * 1024 * 1024;
const HOLD_MS = 30 * 60_000;
const heldReports = new Map<string, { siteId: string; report: Report; size: number; used: number }>();
let heldSize = 0;
const newestSeen = new Map<string, string>();
const asking = new Map<string, Promise<{ id: string; report: Report; at: number } | null>>();

function dropHeld(id: string): void {
  const e = heldReports.get(id);
  if (!e) return;
  heldSize -= e.size;
  heldReports.delete(id);
}

function held(siteId: string, id: string, now: number): Report | null {
  const e = heldReports.get(id);
  if (!e || e.siteId !== siteId) return null;
  heldReports.delete(id);
  e.used = now;
  heldReports.set(id, e);
  return e.report;
}

function frozen<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.values(v as Record<string, unknown>)) frozen(k);
  }
  return v;
}

function hold(siteId: string, id: string, text: string, now: number): Report {
  const report = JSON.parse(text) as Report;
  if (text.length > HOLD_ONE) return report;
  dropHeld(id);
  for (const [k, e] of heldReports) {
    if (heldSize + text.length <= HOLD_ALL && now - e.used < HOLD_MS) break;
    dropHeld(k);
  }
  heldReports.set(id, { siteId, report: frozen(report), size: text.length, used: now });
  heldSize += text.length;
  return report;
}

export function forgetReports(siteId?: string): void {
  for (const [id, e] of heldReports) if (!siteId || e.siteId === siteId) dropHeld(id);
  if (siteId) {
    newestSeen.delete(siteId);
    asking.delete(siteId);
  } else {
    newestSeen.clear();
    asking.clear();
  }
}

export const reportsHeld = () => ({ count: heldReports.size, size: heldSize });

export async function getTest(siteId: string, id: string, now = Date.now()): Promise<Report | null> {
  const have = held(siteId, id, now);
  const row = await db.get<{ report: string | null }>(
    'SELECT CASE WHEN ? = 1 THEN NULL ELSE report END AS report FROM grow_tests WHERE site_id = ? AND id = ?',
    have ? 1 : 0,
    siteId,
    id,
  );
  if (!row) return null;
  if (row.report === null) return have;
  return hold(siteId, id, row.report, now);
}

async function lastLiveTest(siteId: string, exceptId?: string): Promise<{ id: string; report: Report } | null> {
  const row = await db.get<TestRow>(
    'SELECT * FROM grow_tests WHERE site_id = ? AND local = 0 AND id != ? ORDER BY created_at DESC, seq DESC LIMIT 1',
    siteId,
    exceptId ?? '',
  );
  return row ? { id: row.id, report: JSON.parse(row.report) as Report } : null;
}

export function latestTest(
  siteId: string,
  now = Date.now(),
): Promise<{ id: string; report: Report; at: number } | null> {
  const going = asking.get(siteId);
  if (going) return going;
  const ask = readLatest(siteId, now).finally(() => {
    if (asking.get(siteId) === ask) asking.delete(siteId);
  });
  asking.set(siteId, ask);
  return ask;
}

async function readLatest(siteId: string, now: number): Promise<{ id: string; report: Report; at: number } | null> {
  const guess = newestSeen.get(siteId) ?? '';
  const have = guess ? held(siteId, guess, now) : null;
  const row = await db.get<Pick<TestRow, 'id' | 'created_at'> & { report: string | null }>(
    'SELECT id, created_at, CASE WHEN id = ? THEN NULL ELSE report END AS report FROM grow_tests WHERE site_id = ? ORDER BY created_at DESC, seq DESC LIMIT 1',
    have ? guess : '',
    siteId,
  );
  if (!row) {
    newestSeen.delete(siteId);
    return null;
  }
  newestSeen.set(siteId, row.id);
  const report = row.report === null ? have! : hold(siteId, row.id, row.report, now);
  return { id: row.id, report, at: row.created_at };
}

export async function compareTests(siteId: string, fromId: string, toId: string): Promise<Comparison | null> {
  const a = await getTest(siteId, fromId);
  const b = await getTest(siteId, toId);
  return a && b ? compareReports(a, b) : null;
}

export const STAYS = 'Your last reading stays.';
const shutWords = (site: Site, report: Report): string => {
  if (report.local) return `We couldn't open your local build. ${STAYS}`;
  const door = report.checks.find((c) => c.id === 'reachable' && c.status === 'unknown');
  const no = door && !/^Status (503|0)\b/.test(door.evidence?.[0]?.saw ?? '');
  return `${no ? `A firewall stopped us at ${site.domain}` : `We couldn't open ${site.domain}`}. ${STAYS}`;
};

export async function saveTest(
  site: Site,
  report: Report,
  source: 'cli' | 'web' | 'agent',
  now = Date.now(),
): Promise<{ id: string; scoreDelta: number | null; repeat: boolean }> {
  const had = await db.get<{ id: string }>(
    'SELECT id FROM grow_tests WHERE site_id = ? AND report_id = ?',
    site.id,
    report.id,
  );
  if (had) return { id: had.id, scoreDelta: null, repeat: true };
  let previous = await lastLiveTest(site.id);
  while (previous && !gotIn(previous.report) && !report.local) {
    await db.run('DELETE FROM grow_tests WHERE site_id = ? AND id = ?', site.id, previous.id);
    previous = await lastLiveTest(site.id);
  }
  if (previous && gotIn(previous.report) && !gotIn(report)) throw new HttpError(422, shutWords(site, report), 'shut');
  const run = await activeRun(site.id, now);
  const id = randomId(14);
  const text = JSON.stringify(report);
  await db.run(
    'INSERT INTO grow_tests (id, site_id, report_id, score, local, source, run_id, report, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    report.id,
    report.score,
    report.local ? 1 : 0,
    source,
    run?.id ?? null,
    text,
    JSON.stringify(briefOf(report)),
    now,
  );
  asking.delete(site.id);
  if (text.length <= HOLD_ONE) hold(site.id, id, text, Date.now());
  newestSeen.set(site.id, id);
  const first = await db.get<{ id: string }>(
    'SELECT id FROM grow_tests WHERE site_id = ? ORDER BY created_at, seq LIMIT 1',
    site.id,
  );
  await db.run(
    `DELETE FROM grow_tests WHERE site_id = ? AND id != ? AND id NOT IN (SELECT id FROM grow_tests WHERE site_id = ? ORDER BY created_at DESC, seq DESC LIMIT ${KEEP_TESTS})`,
    site.id,
    first?.id ?? '',
    site.id,
  );
  if (run) {
    if (run.score_start === null)
      await db.run('UPDATE agent_runs SET score_start = ? WHERE id = ?', report.score, run.id);
    await db.run('UPDATE agent_runs SET score_end = ?, last_at = ? WHERE id = ?', report.score, now, run.id);
    await addEvent(
      site.id,
      run.id,
      'test',
      `Tested ${report.local ? 'a local build' : 'the live site'}: ${report.score}/100`,
      id,
      now,
    );
    await pointsAfterTest(site.id, run.id, previous?.report ?? null, report, now);
  }
  publish(site.id, 'grow', { type: 'test', id, score: report.score });
  return { id, scoreDelta: previous && !report.local ? report.score - previous.report.score : null, repeat: false };
}

export interface AgentRun {
  id: string;
  site_id: string;
  agent: string;
  goal: string;
  status: 'running' | 'done' | 'stopped';
  summary: string;
  started_at: number;
  last_at: number;
  ended_at: number | null;
  score_start: number | null;
  score_end: number | null;
}

export interface AgentEvent {
  id: number;
  run_id: string;
  kind: string;
  text: string;
  detail: string;
  at: number;
}

export interface AgentNote {
  id: string;
  run_id: string | null;
  author: 'owner' | 'agent' | 'rules';
  rule: string;
  text: string;
  at: number;
  read_at: number | null;
}

export async function activeRun(siteId: string, now = Date.now()): Promise<AgentRun | null> {
  const run = await db.get<AgentRun>(
    "SELECT * FROM agent_runs WHERE site_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1",
    siteId,
  );
  if (!run) return null;
  if (now - run.last_at > STALE_RUN_MS) {
    await db.run("UPDATE agent_runs SET status = 'stopped', ended_at = last_at WHERE id = ?", run.id);
    return null;
  }
  return run;
}

export async function getRun(siteId: string, id: string): Promise<AgentRun | null> {
  return await db.get<AgentRun>('SELECT * FROM agent_runs WHERE site_id = ? AND id = ?', siteId, id);
}

export async function listRuns(siteId: string, limit = 10): Promise<AgentRun[]> {
  return await db.all<AgentRun>(
    'SELECT * FROM agent_runs WHERE site_id = ? ORDER BY started_at DESC LIMIT ?',
    siteId,
    limit,
  );
}

export async function startRun(siteId: string, agent: string, goal: string, now = Date.now()): Promise<AgentRun> {
  await db.run(
    "UPDATE agent_runs SET status = 'stopped', ended_at = ? WHERE site_id = ? AND status = 'running'",
    now,
    siteId,
  );
  const id = randomId(14);
  const latest = await latestTest(siteId);
  await db.run(
    "INSERT INTO agent_runs (id, site_id, agent, goal, status, started_at, last_at, score_start) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)",
    id,
    siteId,
    agent.slice(0, 60),
    goal.slice(0, 500),
    now,
    now,
    latest?.report.local === false ? latest.report.score : null,
  );
  await addRuleNote(siteId, id, 'stays-local', 'Nothing goes live until you say so.', now);
  publish(siteId, 'grow', { type: 'run', id, status: 'running' });
  return (await getRun(siteId, id))!;
}

export async function addEvent(
  siteId: string,
  runId: string,
  kind: string,
  text: string,
  detail = '',
  now = Date.now(),
): Promise<AgentEvent> {
  const safeKind = ['step', 'file', 'test', 'note', 'ask', 'guard', 'error', 'deploy'].includes(kind) ? kind : 'step';
  const res = (await db.get<{ id: number }>(
    'INSERT INTO agent_events (run_id, site_id, kind, text, detail, at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    runId,
    siteId,
    safeKind,
    text.slice(0, 500),
    detail.slice(0, 4000),
    now,
  ))!;
  await db.run('UPDATE agent_runs SET last_at = ? WHERE id = ?', now, runId);
  const event: AgentEvent = {
    id: res.id,
    run_id: runId,
    kind: safeKind,
    text: text.slice(0, 500),
    detail: detail.slice(0, 4000),
    at: now,
  };
  publish(siteId, 'grow', { type: 'event', event });
  await pointsAfterEvent(siteId, runId, event, now);
  return event;
}

export async function runEvents(runId: string, limit = 300): Promise<AgentEvent[]> {
  return await db.all<AgentEvent>(
    'SELECT id, run_id, kind, text, detail, at FROM (SELECT * FROM agent_events WHERE run_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id',
    runId,
    limit,
  );
}

export async function endRun(
  siteId: string,
  runId: string,
  summary: string,
  stopped: boolean,
  now = Date.now(),
): Promise<AgentRun | null> {
  const run = await getRun(siteId, runId);
  if (!run) return null;
  await db.run(
    'UPDATE agent_runs SET status = ?, summary = ?, ended_at = ?, last_at = ? WHERE id = ?',
    stopped ? 'stopped' : 'done',
    summary.slice(0, 2000),
    now,
    now,
    runId,
  );
  const wentLive = (
    await db.get<{ n: number }>("SELECT count(*) AS n FROM agent_events WHERE run_id = ? AND kind = 'deploy'", runId)
  )?.n;
  if (!stopped)
    await addRuleNote(
      siteId,
      runId,
      'review',
      wentLive
        ? 'Test again in a week to see what changed.'
        : 'Open the local version. If it looks right, deploy it, then test again in a week.',
      now,
    );
  publish(siteId, 'grow', { type: 'run', id: runId, status: stopped ? 'stopped' : 'done' });
  return getRun(siteId, runId);
}

export async function runNotes(siteId: string, runId: string | null, limit = 100): Promise<AgentNote[]> {
  const rows = runId
    ? await db.all<AgentNote>(
        'SELECT * FROM agent_notes WHERE site_id = ? AND run_id = ? ORDER BY at, seq LIMIT ?',
        siteId,
        runId,
        limit,
      )
    : (
        await db.all<AgentNote>(
          'SELECT * FROM agent_notes WHERE site_id = ? ORDER BY at DESC, seq DESC LIMIT ?',
          siteId,
          limit,
        )
      ).reverse();
  return rows;
}

export async function addNote(
  siteId: string,
  runId: string | null,
  author: AgentNote['author'],
  text: string,
  rule = '',
  now = Date.now(),
): Promise<AgentNote> {
  const note: AgentNote = {
    id: randomId(14),
    run_id: runId,
    author,
    rule,
    text: text.slice(0, 1000),
    at: now,
    read_at: null,
  };
  await db.run(
    'INSERT INTO agent_notes (id, site_id, run_id, author, rule, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    note.id,
    siteId,
    runId,
    author,
    rule,
    note.text,
    now,
  );
  publish(siteId, 'grow', { type: 'note', note });
  return note;
}

async function addRuleNote(siteId: string, runId: string, rule: string, text: string, now = Date.now()): Promise<void> {
  const had = await db.get<{ id: string }>(
    'SELECT id FROM agent_notes WHERE site_id = ? AND run_id = ? AND rule = ?',
    siteId,
    runId,
    rule,
  );
  if (!had) await addNote(siteId, runId, 'rules', text, rule, now);
}

export async function readInbox(siteId: string, runId: string | null, now = Date.now()): Promise<AgentNote[]> {
  const rows = await db.all<AgentNote>(
    "SELECT * FROM agent_notes WHERE site_id = ? AND author = 'owner' AND read_at IS NULL AND (run_id = ? OR run_id IS NULL) ORDER BY at",
    siteId,
    runId,
  );
  if (rows.length)
    await db.run(
      'UPDATE agent_notes SET read_at = ? WHERE id = ANY(?::text[])',
      now,
      rows.map((n) => n.id),
    );
  if (rows.length) publish(siteId, 'grow', { type: 'read', ids: rows.map((r) => r.id) });
  return rows;
}

async function pointsAfterEvent(siteId: string, runId: string, e: AgentEvent, now: number): Promise<void> {
  if (e.kind === 'ask') await addNote(siteId, runId, 'rules', `It asks: ${e.text}`, `ask-${e.id}`, now);
  if (e.kind === 'guard' && !/\b(pass|passed|no new|ok)\b/i.test(e.text))
    await addRuleNote(siteId, runId, 'guard', `The design check flagged: ${e.text}`, now);
  if (e.kind === 'error') await addRuleNote(siteId, runId, 'error', `It hit a problem: ${e.text}`, now);
  if (e.kind === 'file') {
    const count =
      (await db.get<{ n: number }>("SELECT count(*) AS n FROM agent_events WHERE run_id = ? AND kind = 'file'", runId))
        ?.n ?? 0;
    if (count >= 15)
      await addRuleNote(
        siteId,
        runId,
        'many-files',
        `It has changed ${count} files. Go live with what is ready first: small steps are easier to check.`,
        now,
      );
  }
}

async function pointsAfterTest(
  siteId: string,
  runId: string,
  before: Report | null,
  after: Report,
  now = Date.now(),
): Promise<void> {
  const needsYou = after.fixes.filter((f) => f.who === 'you' && f.impact >= 2).slice(0, 3);
  if (needsYou.length)
    await addRuleNote(siteId, runId, 'needs-you', `Left for you: ${needsYou.map((f) => f.what).join('; ')}.`, now);
  if (!before) return;
  const c = compareReports(before, after);
  if (c.worse.length)
    await addRuleNote(
      siteId,
      runId,
      'worse',
      `${c.worse.length === 1 ? 'One thing' : `${c.worse.length} things`} got worse: ${c.worse
        .slice(0, 3)
        .map((x) => x.title)
        .join('; ')}.`,
      now,
    );
  if (after.local)
    await addRuleNote(
      siteId,
      runId,
      'local-score',
      `${after.score} is the local build. Your live site hasn't changed yet.`,
      now,
    );
  else if (c.scoreDelta > 0)
    await addRuleNote(
      siteId,
      runId,
      'score-up',
      `${c.from.score} → ${c.to.score}. Google and AI apps take days to weeks to react.`,
      now,
    );
}

export async function noteDeploy(siteId: string, label: string, now = Date.now()): Promise<void> {
  const run = await activeRun(siteId, now);
  if (run) {
    await addEvent(siteId, run.id, 'deploy', label, '', now);
    await addRuleNote(siteId, run.id, 'deployed', 'It went live. Test again for the real score.', now);
  }
}
