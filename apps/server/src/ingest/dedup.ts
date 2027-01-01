import { EVENTS, chTime, query } from '../db/clickhouse';
import { asking, SAVING_VISITS } from '../db/line';

const WINDOW_MS = 15 * 60_000;
const MOST_REMEMBERED = 2_000_000;
let current = new Set<string>();
let previous = new Set<string>();
let turnedAt = Date.now();

function turn(now: number): void {
  if (now - turnedAt < WINDOW_MS && current.size < MOST_REMEMBERED) return;
  previous = current;
  current = new Set();
  turnedAt = now;
}

export function takenRecently(id: string, now = Date.now()): boolean {
  turn(now);
  return current.has(id) || previous.has(id);
}

export function remember(id: string, now = Date.now()): void {
  turn(now);
  current.add(id);
}

type Ask = { site: string; id: string; at: number; answer: (saved: boolean) => void };
let asks: Ask[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const GATHER_MS = 300;

export function savedBefore(site: string, id: string, at: number): Promise<boolean> {
  return new Promise((answer) => {
    asks.push({ site, id, at, answer });
    if (asks.length >= 500) void lookUp();
    else timer ??= setTimeout(() => void lookUp(), GATHER_MS);
  });
}

async function lookUp(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const batch = asks;
  asks = [];
  if (!batch.length) return;
  try {
    const rows = await asking({ lane: 'now', site: SAVING_VISITS }, () =>
      query<{ eid: string }>(
        `SELECT DISTINCT eid FROM ${EVENTS} WHERE site_id IN {sites:Array(String)} AND ts >= {from:DateTime64(3, 'UTC')} AND eid IN {ids:Array(String)}`,
        {
          sites: [...new Set(batch.map((a) => a.site))],
          from: chTime(Math.min(...batch.map((a) => a.at)) - 60_000),
          ids: batch.map((a) => a.id),
        },
      ),
    );
    const saved = new Set(rows.map((r) => r.eid));
    for (const a of batch) a.answer(saved.has(a.id));
  } catch (e) {
    console.error('[dedup] look-up failed, keeping', batch.length, 'repeats:', (e as Error).message);
    for (const a of batch) a.answer(false);
  }
}
