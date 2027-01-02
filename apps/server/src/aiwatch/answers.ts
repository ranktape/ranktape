import type { AiAnswer } from '@ranktape/engine';
import { db } from '../db/sql';

/**
 * What the watch found for one website, in the shape the AI card already reads (the answers the owner's own
 * AI logs). Kept apart from watch.ts so the Traffic page can read it without importing the watch, which
 * imports it.
 */

type WatchEngine = 'chatgpt' | 'gemini' | 'ai_mode';
export const ENGINE_LABEL: Record<WatchEngine, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  ai_mode: 'Google AI Mode',
};
/** How the watch's answers are labelled, so they never read as the owner's own AI. */
export const watchedLabel = (engine: string) => `${ENGINE_LABEL[engine as WatchEngine] ?? engine}, asked by RankTape`;

interface Row {
  question: string;
  engine: string;
  named: boolean | number;
  recommended: boolean | number;
  position: number | null;
  others: string;
  sources: string;
  at: number;
}

const list = (text: string): string[] => {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** The watch's readings for a site from the last `days` days, oldest first. */
export async function watchedAnswers(siteId: string, days = 90, now = Date.now()): Promise<AiAnswer[]> {
  const rows = await db.all<Row>(
    'SELECT q.question, q.engine, r.named, r.recommended, r.position, r.others, r.sources, r.at FROM ai_readings r JOIN ai_questions q ON q.id = r.question_id WHERE r.site_id = ? AND r.at > ? ORDER BY r.at',
    siteId,
    now - days * 86_400_000,
  );
  return rows.map((r) => ({
    question: r.question,
    engine: watchedLabel(r.engine),
    at: Number(r.at),
    named: Boolean(r.named),
    ...(r.recommended ? { recommended: true } : {}),
    ...(r.position ? { position: Number(r.position) } : {}),
    others: list(r.others),
    sources: list(r.sources),
  }));
}
