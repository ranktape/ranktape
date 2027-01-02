import type { Period } from './router';

/**
 * The dashboard in one sentence, for whoever can't see its signs and columns (components/Hero.tsx): how it's
 * going, as a person would say it, from the same numbers. It doubts before it speaks. Visitors and sales go
 * up and down by themselves, so a change is only called a change when it is bigger than that (twice the usual
 * wobble of a count, and at least 5%). Otherwise it says "about the same".
 */
import { averageMove, countMove, moneyMove, shareMove, type DayTotals } from '@ranktape/shared';

export { averageMove, countMove, moneyMove, shareMove, type DayTotals };

/**
 * What the dates on screen are held against (apps/server/src/api/period.ts): the same weekdays, whole weeks
 * earlier.
 */
export const THAN: Record<Period, string> = {
  today: 'the same hours yesterday',
  yesterday: 'the day before',
  '24h': 'the 24 hours before',
  '7d': 'the week before',
  '30d': 'four weeks earlier',
  '90d': '13 weeks earlier',
  '12m': 'a year earlier',
  month: 'the same days last month',
  lastmonth: 'the month before',
  custom: 'the same weekdays before',
};

/** Fewer visits than this in both stretches together say nothing yet. */
const ENOUGH = 30;

export function dayLine(now: DayTotals, before: DayTotals, period: Period): string | null {
  if (!now.visitors) return null;
  const then = THAN[period];
  if (!before.visitors) return 'Your first visitors are in. Nothing to compare with yet.';
  if (now.visitors + before.visitors < ENOUGH) return 'Too few visitors to say which way it is going.';
  const people = countMove(now.visitors, before.visitors);
  const cash = moneyMove(now, before);
  const who = people === 'up' ? 'More visitors' : 'Fewer visitors';
  if (cash === 'none') return people === 'same' ? `About as many visitors as ${then}.` : `${who} than ${then}.`;
  if (people === 'same') {
    if (cash === 'same') return `About the same as ${then}.`;
    return `${cash === 'up' ? 'More' : 'Less'} money than ${then}, from about as many visitors.`;
  }
  if (cash === 'same') return `${who}, about the same money as ${then}.`;
  return `${who}${cash === people ? ' and' : ', but'} ${cash === 'up' ? 'more' : 'less'} money than ${then}.`;
}
