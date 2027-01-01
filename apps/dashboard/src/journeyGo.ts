export type StageId = 'day' | 'week' | 'month' | 'quarter' | 'year';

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

const ENDS: Record<StageId, number> = { day: 7, week: 30, month: 90, quarter: 365, year: 730 };

export function stageFill(stage: { fromDay: number; id: StageId }, day: number): number {
  const end = ENDS[stage.id];
  if (day >= end) return 1;
  if (day < stage.fromDay) return 0;
  return Math.max(0.04, (day - stage.fromDay) / (end - stage.fromDay));
}
