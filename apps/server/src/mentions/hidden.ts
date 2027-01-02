import { db } from '../db/app';

/**
 * Which platforms the weekly accuracy job (accuracy.ts) found under 95% right: every screen that shows a
 * platform's answer asks here first (handles.ts). Apart from the job, so the card doesn't load the job's
 * code.
 */

const PRECISION_FLOOR = 0.95;
/** Fewer clear answers than this and a week says nothing either way. */
const MIN_ANSWERS = 15;

/** good: shown; hidden: under 95% right; too-few: not enough clear answers to say. */
export function verdict(s: { clear: number; correct: number }): 'good' | 'hidden' | 'too-few' {
  if (s.clear < MIN_ANSWERS) return 'too-few';
  return s.correct / s.clear >= PRECISION_FLOOR ? 'good' : 'hidden';
}

/** One platform's week, as kept. */
export interface Score {
  source: string;
  asked: number;
  clear: number;
  correct: number;
  wrong: Array<{ name: string; label: 'taken' | 'free'; got: 'taken' | 'free' }>;
}

let hiddenCache: { at: number; set: Set<string> } | null = null;

/** After a new week's scores: read them on the next ask. */
export function forgetHidden(): void {
  hiddenCache = null;
}

/** The platforms hidden from every screen this week. Read again at most every ten minutes. */
export async function hiddenSources(now = Date.now()): Promise<Set<string>> {
  if (hiddenCache && now - hiddenCache.at < 10 * 60_000) return hiddenCache.set;
  const rows = await db.all<{ source: string; clear: number; correct: number }>(
    'SELECT source, clear, correct FROM source_accuracy',
  );
  const set = new Set(
    rows
      .filter((r) => verdict({ clear: Number(r.clear), correct: Number(r.correct) }) === 'hidden')
      .map((r) => r.source),
  );
  hiddenCache = { at: now, set };
  return set;
}
