/**
 * The campaign bar's arithmetic (pages/grow/Campaigns.tsx). Pure, so it is tested on its own.
 *
 * Blocks are told apart by order, not by hue: the first block is the full data colour and each next one a
 * lighter step of it, with a 2px gap between them and its name in the list below. Order is what the numbers
 * mean here (a person counts for the first block they fit). People or sales, the bar is the thing the page is
 * about, so it is ink.
 */

/** How much of the data colour each block keeps, first to sixth. */
export const BRICK_STEPS = [100, 76, 58, 44, 32, 22] as const;

export function brickShade(i: number): string {
  const step = BRICK_STEPS[Math.min(Math.max(0, i), BRICK_STEPS.length - 1)];
  return step === 100 ? 'var(--d1)' : `color-mix(in oklab, var(--d1) ${step}%, var(--surface))`;
}

/**
 * What the full width of the bar stands for: the target, or more when the result or the pace has gone past
 * it, so nothing runs off the end and the target mark stays where it is true.
 */
export function trackScale(target: number, so: number, pace: number | null): number {
  return Math.max(1, target, so, pace ?? 0);
}
