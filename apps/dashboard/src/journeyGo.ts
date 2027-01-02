/**
 * The growth journey's plain parts (components/Journey.tsx draws it). No imports on purpose: the server's
 * tests read this file too, so a milestone can't be added there without a screen here to send people to.
 */

export type StageId = 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * Where each next step is done. The server's sentence for it (journey/journey.ts, `how`) names the same
 * place.
 */
export const GO: Record<string, { view: 'settings' | 'grow' | 'revenue'; tab?: string }> = {
  visit: { view: 'settings', tab: 'install' },
  test: { view: 'grow', tab: 'fixes' },
  'google-connected': { view: 'grow', tab: 'connect' },
  'visits-100': { view: 'grow', tab: 'launch' },
  'google-click': { view: 'grow', tab: 'fixes' },
  'ai-crawler': { view: 'grow', tab: 'ai' },
  'ai-visit': { view: 'grow', tab: 'answers' },
  release: { view: 'grow', tab: 'compare' },
  sale: { view: 'revenue', tab: 'connect' },
  named: { view: 'grow', tab: 'answers' },
  'visits-1000': { view: 'grow', tab: 'keywords' },
  helped: { view: 'grow', tab: 'compare' },
  renewal: { view: 'revenue' },
  'visits-10000': { view: 'revenue' },
};

/**
 * The day each stage ends, so the current one fills as its days pass. A year's stage fills over its second
 * year.
 */
const ENDS: Record<StageId, number> = { day: 7, week: 30, month: 90, quarter: 365, year: 730 };

/** How much of a stage's own stretch of days has gone by: all of it, part of it, or none yet. */
export function stageFill(stage: { fromDay: number; id: StageId }, day: number): number {
  const end = ENDS[stage.id];
  if (day >= end) return 1;
  if (day < stage.fromDay) return 0;
  // Day 0 still shows a sliver: the journey has started.
  return Math.max(0.04, (day - stage.fromDay) / (end - stage.fromDay));
}
