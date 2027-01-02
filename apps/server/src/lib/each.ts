/** Runs `fn` over `items`, a few at a time. One failure is logged and never stops the rest. */
export async function eachAtOnce<T>(
  items: T[],
  atOnce: number,
  fn: (x: T) => Promise<void>,
  label: string,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const x = items[next++]!;
      try {
        await fn(x);
      } catch (e) {
        console.error(`[${label}]`, (e as Error).message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
}
