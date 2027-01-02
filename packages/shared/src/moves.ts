/**
 * When a number really moved. Visitors and sales go up and down by themselves, so a change is only called a
 * change when it is bigger than that wobble. The dashboard's first line and arrows, and the emailed PDF, all
 * use these.
 */
export interface DayTotals {
  visitors: number;
  revenue: number;
  orders: number;
}

export type Move = 'up' | 'down' | 'same';

/** Counts of people who come by themselves wobble by about the square root of the count. */
export function countMove(now: number, before: number): Move {
  const diff = now - before;
  if (Math.abs(diff) < 2 * Math.sqrt(now + before) || Math.abs(diff) < before * 0.05) return 'same';
  return diff > 0 ? 'up' : 'down';
}

/** Money wobbles as much as the number of sales behind it: a 7% drop on 60 sales is nothing. */
export function moneyMove(now: DayTotals, before: DayTotals): Move | 'none' {
  if (now.revenue <= 0 && before.revenue <= 0) return 'none';
  if (now.revenue <= 0 || before.revenue <= 0)
    return Math.max(now.orders, before.orders) < 4 ? 'same' : now.revenue > 0 ? 'up' : 'down';
  const ratio = Math.log(now.revenue / before.revenue);
  if (Math.abs(ratio) < Math.max(0.05, 2 * Math.sqrt(1 / Math.max(1, now.orders) + 1 / Math.max(1, before.orders))))
    return 'same';
  return ratio > 0 ? 'up' : 'down';
}

/**
 * A share of people, in percent (who bought, who left right away). Two shares differ only when the gap beats
 * chance.
 */
export function shareMove(now: number, nowOf: number, before: number, beforeOf: number): Move {
  if (nowOf <= 0 || beforeOf <= 0) return 'same';
  const both = (now * nowOf + before * beforeOf) / (nowOf + beforeOf);
  const wobble = Math.sqrt(both * (100 - both) * (1 / nowOf + 1 / beforeOf));
  if (Math.abs(now - before) <= 2 * wobble) return 'same';
  return now > before ? 'up' : 'down';
}

/** An average over people. Such numbers spread about as wide as their own average. */
export function averageMove(now: number, nowOf: number, before: number, beforeOf: number): Move {
  if (now <= 0 || before <= 0 || nowOf <= 0 || beforeOf <= 0) return 'same';
  const ratio = Math.log(now / before);
  if (Math.abs(ratio) < Math.max(0.05, 2 * Math.sqrt(1 / nowOf + 1 / beforeOf))) return 'same';
  return ratio > 0 ? 'up' : 'down';
}
