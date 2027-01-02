import type { Performance } from '@ranktape/engine/performance';
import { MONTHS } from './buckets';

/**
 * Domain Performance as stairs (components/DomainSteps.tsx): every week is a step from where the last one
 * ended, green up and red down. It doesn't start at zero, as a column would: a step says how far, and its
 * place on the stairs says from where.
 */
export interface Step {
  at: number;
  from: number;
  to: number;
  people: number;
  /** the month that starts here, or '' */
  label: string;
}

/** Under this many points from top to bottom a tenth of a point would look like a cliff. */
const LEAST = 4;

export function stepsOf(line: Performance['line'], most: number): { steps: Step[]; low: number; high: number } {
  const all = line
    .slice(1)
    .map((p, i): Step => ({ at: p.at, from: line[i]!.dp, to: p.dp, people: p.people, label: '' }));
  const steps = all.slice(-most);
  const month = (at: number) => new Date(at).getUTCMonth();
  steps.forEach((s, i) => {
    // The first one only when its month has room before the next begins.
    if (i === 0 ? steps.length < 3 || month(steps[2]!.at) === month(s.at) : month(s.at) !== month(steps[i - 1]!.at))
      s.label = MONTHS[month(s.at)]!;
  });
  const values = steps.flatMap((s) => [s.from, s.to]);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const spare = Math.max(0, LEAST - (max - min)) / 2;
  const low = Math.max(0, min - spare);
  return { steps, low, high: Math.max(max + spare, low + LEAST) };
}
