import { db } from '../db/app';

const PRECISION_FLOOR = 0.95;
const MIN_ANSWERS = 15;

export function verdict(s: { clear: number; correct: number }): 'good' | 'hidden' | 'too-few' {
  if (s.clear < MIN_ANSWERS) return 'too-few';
  return s.correct / s.clear >= PRECISION_FLOOR ? 'good' : 'hidden';
}

export interface Score {
  source: string;
  asked: number;
  clear: number;
  correct: number;
  wrong: Array<{ name: string; label: 'taken' | 'free'; got: 'taken' | 'free' }>;
}

let hiddenCache: { at: number; set: Set<string> } | null = null;

export function forgetHidden(): void {
  hiddenCache = null;
}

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
