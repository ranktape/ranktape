const SLICE_MS = 25;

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

export function atOnce<T>(sum: Generator<undefined, T, undefined>): T {
  for (;;) {
    const step = sum.next();
    if (step.done) return step.value;
  }
}
