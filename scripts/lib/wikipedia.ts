import { join } from 'node:path';

/**
 * Real days to try things on: how often 300 articles of Wikipedia were read on each day of two years
 * (fixtures/wikipedia).
 */
export const FIRST_DAY = '2025-01-01';
export const DAYS = 730;

export async function wikipedia(): Promise<Array<{ title: string; views: number[] }>> {
  const text = await Bun.file(join(import.meta.dir, '../fixtures/wikipedia/readers.tsv')).text();
  return text
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [title, views] = l.split('\t') as [string, string];
      return { title, views: views.split(' ').map(Number) };
    });
}
