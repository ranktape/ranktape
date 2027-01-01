import { AsyncLocalStorage } from 'node:async_hooks';

export interface Cost {
  rows: number;
}

const counting = new AsyncLocalStorage<Cost>();

export const counted = <T>(cost: Cost, work: () => T): T => counting.run(cost, work);

export const costNow = (): Cost | undefined => counting.getStore();

export function addRead(headers: Record<string, string | string[] | undefined> | undefined): void {
  const cost = counting.getStore();
  const summary = headers?.['x-clickhouse-summary'];
  if (!cost || typeof summary !== 'string') return;
  try {
    cost.rows += Number((JSON.parse(summary) as { read_rows?: string }).read_rows) || 0;
  } catch (e) {
    console.error('[query] the database sent a summary we could not read:', (e as Error).message);
  }
}
