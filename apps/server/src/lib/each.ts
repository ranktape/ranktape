import type { Site } from '../db/app';

export type Need = 'basics' | 'full';

export async function served(site: Site, need: Need): Promise<boolean> {
  return true;
}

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
