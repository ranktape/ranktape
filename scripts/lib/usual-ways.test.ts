import { expect, test } from 'bun:test';
import { rng } from '../../packages/shared/src/forecast.sim';
import { mean, structural } from './usual-ways';

/** Days as the model itself believes them to be: a level that wanders, weekdays, noise. */
function days(u: () => number, wander: number, noise: number, times = 1): number[] {
  const bell = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  let level = 8;
  return Array.from({ length: 394 }, (_, i) => {
    level += wander * bell();
    return Math.exp(level + 0.2 * Math.sin((i * 2 * Math.PI) / 7) + noise * bell()) * (i > 365 ? times : 1);
  });
}

test('on days of its own kind the structural model is as sure as it says', () => {
  const u = rng(1);
  for (const [wander, noise] of [
    [0, 0.1],
    [0.03, 0.1],
    [0.1, 0.1],
  ] as const) {
    const z = Array.from({ length: 300 }, () => {
      const x = days(u, wander, noise);
      return structural(x.slice(0, 365))(x.slice(366));
    });
    const spread = Math.sqrt(mean(z.map((v) => v * v)));
    expect(spread).toBeGreaterThan(0.88);
    expect(spread).toBeLessThan(1.15);
  }
});

test('and it sees a doubling', () => {
  const u = rng(2);
  const seen = Array.from({ length: 100 }, () => {
    const x = days(u, 0.03, 0.1, 2);
    return structural(x.slice(0, 365))(x.slice(366)) > 1.96;
  });
  expect(seen.filter(Boolean).length).toBeGreaterThan(95);
});
