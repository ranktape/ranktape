/**
 * This server does one thing at a time: a sum that takes five seconds stops every website for five seconds,
 * visits included. So a sum that can grow with a customer's site is written as a generator and done here, in
 * slices.
 */

/** A long sum lets the others in this often. Nobody notices a wait this short. */
const SLICE_MS = 25;

/**
 * A long sum, done in slices, so a visit or a screen that comes in the middle is answered in between. The sum
 * is a generator and says `yield` wherever it may stop for a moment.
 */
export async function gently<T>(sum: Generator<undefined, T, undefined>): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = sum.next();
    if (step.done) return step.value;
    if (performance.now() - since < SLICE_MS) continue;
    await new Promise<void>((go) => setImmediate(go));
    since = performance.now();
  }
}

/** The same sum in one go, for scripts and tests. */
export function atOnce<T>(sum: Generator<undefined, T, undefined>): T {
  for (;;) {
    const step = sum.next();
    if (step.done) return step.value;
  }
}
