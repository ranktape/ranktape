import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What a report cost the database, in rows it had to read. The database says so with every answer
 * (X-ClickHouse-Summary). Rows and not seconds: a machine that stands still for a moment doesn't make a small
 * report look like a big one.
 */
export interface Cost {
  rows: number;
}

const counting = new AsyncLocalStorage<Cost>();

/** Runs `work`; every question it asks the database, however deep, is added to `cost`. */
export const counted = <T>(cost: Cost, work: () => T): T => counting.run(cost, work);

/** The report being worked out right now, if any. */
export const costNow = (): Cost | undefined => counting.getStore();

/**
 * Called with each answer's headers. An answer without the summary adds nothing: that report simply stays
 * live.
 */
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
