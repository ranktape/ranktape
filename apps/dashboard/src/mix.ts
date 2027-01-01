import { countMove, shareMove } from '@ranktape/shared';

export type Heap = 'good' | 'look' | 'bad';

export function toneOf(
  heap: Heap,
  now: { n: number; of: number },
  before: { n: number; of: number },
): { tone: 'good' | 'bad' | 'same'; sure: boolean } {
  const quiet = { tone: 'same', sure: false } as const;
  if (heap === 'look') return quiet;
  if (heap === 'good')
    return now.n === before.n
      ? quiet
      : { tone: now.n > before.n ? 'good' : 'bad', sure: countMove(now.n, before.n) !== 'same' };
  const part = (x: { n: number; of: number }) => (x.of > 0 ? (x.n / x.of) * 100 : 0);
  const way = shareMove(part(now), now.of, part(before), before.of);
  if (way === 'up' && now.n > before.n) return { tone: 'bad', sure: true };
  if (way === 'down' && now.n < before.n) return { tone: 'good', sure: true };
  return quiet;
}
