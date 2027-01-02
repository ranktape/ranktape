import { db } from '../db/app';
import { defineJob, enqueue } from '../ops/queue';
import { PLATFORMS, askHandle } from './handles';
import { forgetHidden, verdict, type Score } from './hidden';
import { labelledSet, madeUpNames } from './labelled-names';

/** Made-up names asked each week, a different slice of the hundred each time. */
const MADE_UP_PER_WEEK = 20;
const DAY = 86_400_000;
const WEEK = 7 * DAY;

export const weekOf = (now: number) => Math.floor(now / WEEK);

type State = 'taken' | 'free';
export interface Question {
  name: string;
  label: State;
}
/**
 * clear: answers that said taken or free; correct: those that matched the label; wrong: each that didn't, so
 * a person can look (the label may be the one that's stale).
 */
type SourceScore = Score;

/** This week's questions for one platform: every hand label for it, and twenty of the made-up names. */
export function questionsFor(platform: string, week: number): Question[] {
  const p = PLATFORMS.find((x) => x.id === platform);
  if (!p?.check) return [];
  const all = madeUpNames();
  const start = (week % Math.ceil(all.length / MADE_UP_PER_WEEK)) * MADE_UP_PER_WEEK;
  const thisWeek = new Set(all.slice(start, start + MADE_UP_PER_WEEK));
  const out: Question[] = [];
  for (const l of labelledSet()) {
    if (!p.fits(l.name)) continue;
    if (l.group === 'made-up') {
      if (thisWeek.has(l.name)) out.push({ name: l.name, label: 'free' });
    } else if (l.taken.includes(platform)) out.push({ name: l.name, label: 'taken' });
    else if (l.free.includes(platform)) out.push({ name: l.name, label: 'free' });
  }
  return out;
}

export function score(source: string, answers: Array<Question & { got: State | null }>): SourceScore {
  const clear = answers.filter((a): a is Question & { got: State } => a.got !== null);
  const wrong = clear.filter((a) => a.got !== a.label).map(({ name, label, got }) => ({ name, label, got }));
  return { source, asked: answers.length, clear: clear.length, correct: clear.length - wrong.length, wrong };
}

/** Asks one platform its questions, one at a time with its usual pause. */
export async function measure(platform: string, week: number): Promise<SourceScore> {
  const answers: Array<Question & { got: State | null }> = [];
  for (const q of questionsFor(platform, week))
    answers.push({ ...q, got: (await askHandle(platform, q.name))?.state ?? null });
  return score(platform, answers);
}

/** Every platform we ask, side by side (each has its own line, so they don't wait on each other). */
export function measureAll(week: number, only?: string[]): Promise<SourceScore[]> {
  return Promise.all(
    PLATFORMS.filter((p) => p.check && (!only || only.includes(p.id))).map((p) => measure(p.id, week)),
  );
}

export async function saveScores(scores: SourceScore[], now = Date.now()): Promise<void> {
  for (const s of scores) {
    const v = verdict(s);
    if (v === 'hidden')
      console.error(
        `[names] ${s.source} is hidden: ${s.correct} of ${s.clear} answers right. Wrong: ${s.wrong.map((w) => `${w.name} (${w.label}, said ${w.got})`).join(', ')}`,
      );
    await db.run(
      `INSERT INTO source_accuracy (source, asked, clear, correct, wrong, measured_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (source) DO UPDATE SET asked = excluded.asked, clear = excluded.clear, correct = excluded.correct, wrong = excluded.wrong, measured_at = excluded.measured_at`,
      s.source,
      s.asked,
      s.clear,
      s.correct,
      JSON.stringify(s.wrong.slice(0, 20)),
      now,
    );
  }
  forgetHidden();
}

// GitHub without a key is asked once a minute: its 35 questions take about 35 minutes.
defineJob('name-accuracy', {
  run: async () => saveScores(await measureAll(weekOf(Date.now()))),
  concurrency: 1,
  leaseMs: 120_000,
  maxTries: 2,
  timeoutMs: 90 * 60_000,
});

/** Once a week: the job's name is the week, so however many servers ask, it runs once. */
export async function planAccuracy(now = Date.now()): Promise<boolean> {
  const last = await db.get<{ at: number | null }>('SELECT max(measured_at) AS at FROM source_accuracy');
  if (last?.at && now - Number(last.at) < WEEK) return false;
  return (await enqueue('name-accuracy', { id: `names:${weekOf(now)}` }, now)).added;
}

export function startNameAccuracy(): () => void {
  const tick = () => void planAccuracy().catch((e) => console.error('[names] plan', (e as Error).message));
  const first = setTimeout(tick, 5 * 60_000);
  const timer = setInterval(tick, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
