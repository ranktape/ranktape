export const BRICK_STEPS = [100, 76, 58, 44, 32, 22] as const;

export function brickShade(i: number): string {
  const step = BRICK_STEPS[Math.min(Math.max(0, i), BRICK_STEPS.length - 1)];
  return step === 100 ? 'var(--d1)' : `color-mix(in oklab, var(--d1) ${step}%, var(--surface))`;
}

export function trackScale(target: number, so: number, pace: number | null): number {
  return Math.max(1, target, so, pace ?? 0);
}
