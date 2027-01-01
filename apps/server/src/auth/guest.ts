import type { Site } from '../db/app';
import { HttpError } from '../lib/http';

export interface ShareChoices {
  live: boolean;
  money: boolean;
}

export const shareChoices = (site: Site): ShareChoices => ({
  live: Boolean(site.settings.share?.live),
  money: Boolean(site.settings.share?.money),
});

const TOTALS = new Set([
  '',
  'overview',
  'timeseries',
  'breakdown',
  'places',
  'verdicts',
  'behavior',
  'insights',
  'rhythm',
  'retention',
  'flow',
  'journeys',
  'goals',
  'funnels',
  'realtime',
  'ai-crawlers',
  'links/pages',
]);
const LIVE = new Set(['live', 'live/stream', 'live/replay']);
const MONEY = new Set(['revenue']);

export function askedFor(path: string): string {
  const m = path.match(/^\/api\/sites\/[^/]+\/?(.*)$/);
  return (m?.[1] ?? '').replace(/\/+$/, '');
}

export function guestMay(
  path: string,
  choices: ShareChoices,
  query: (k: string) => string | undefined = () => undefined,
): boolean {
  const what = askedFor(path);
  if (what === 'breakdown' && query('dim') === 'prop') return false;
  return TOTALS.has(what) || (choices.live && LIVE.has(what)) || (choices.money && MONEY.has(what));
}

export function checkGuest(path: string, choices: ShareChoices, query: (k: string) => string | undefined): void {
  if (!guestMay(path, choices, query)) throw new HttpError(403, 'This part is private to the team.', 'private');
}

const MONEY_KEYS = new Set([
  'revenue',
  'refunds',
  'orders',
  'rev',
  'revenue_per_visitor',
  'avg_order_value',
  'aov',
  'arpv',
  'mrr',
  'arr',
  'ltv',
  'amount',
  'paid',
  'buyers',
  'customers',
  'converted',
  'conversion_rate',
]);

export function withoutMoney(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(withoutMoney);
  if (!x || typeof x !== 'object') return x;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) {
    if (MONEY_KEYS.has(k) || k.startsWith('revenue_')) {
      if (typeof v === 'number') out[k] = 0;
      else if (typeof v === 'boolean') out[k] = false;
      continue;
    }
    out[k] = withoutMoney(v);
  }
  return out;
}
