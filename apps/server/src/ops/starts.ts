import { config } from '../config';
import { kvGet, kvSet } from '../db/app';

export interface Start {
  version: string;
  at: number;
}
const KEEP = 30;

const keyOf = (trial: boolean) => (trial ? 'starts:trial' : 'starts:live');

/**
 * Called once at start (index.ts). Each kind of copy writes only its own list, so the two never overwrite
 * each other.
 */
export async function noteStart(
  trial: boolean,
  version = config.build || config.version,
  now = Date.now(),
): Promise<void> {
  const list = (await kvGet<Start[]>(keyOf(trial))) ?? [];
  await kvSet(keyOf(trial), [{ version, at: now }, ...list].slice(0, KEEP));
}
