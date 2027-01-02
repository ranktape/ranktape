import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { db, getSite } from '../db/app';
import { randomId } from '../lib/crypto';
import { LIMITS } from './limits';

/**
 * Search data costs money at whoever sells it, and a loop that goes wrong at night can buy a lot of it. So nothing is
 * bought without going through here: `hold` writes the most it can cost into the book before the question is asked,
 * and `settle` puts the real price in its place. Two things asked at once can't both spend the last dollar, because
 * the book is read and written under one lock.
 *
 * An answer that was bought is kept and shared by every website on this server for as long as it is fresh.
 */
type Supplier = 'dataforseo';
export type Stop = 'month' | 'day' | 'own' | 'balance';

const SUPPLIER_NAME: Record<Supplier, string> = { dataforseo: 'DataForSEO' };
const MICROS = 1_000_000;
/** The most of a month's budget that may go in one day. */
const DAY_SHARE = 1 / 4;
/** The most that RankTape's own rounds may use (rankings, AI questions), so the rest is there when you press something. */
const OWN_SHARE = 0.8;
const OWN = 'own:';
/** A purchase made this shortly before the balance was read may not be in that balance yet. */
const IN_FLIGHT_MS = 150_000;
const RETRY_MS = 3_600_000;
/** Below this the account counts as empty: a question that costs more than what is left is refused there, and still charged. */
export const BALANCE_FLOOR_USD = 0.02;

const micros = (usd: number) => Math.round(usd * MICROS);
const usd = (n: number) => n / MICROS;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/** Work nobody pressed a button for. What it buys is counted as RankTape's own, however deep inside it is bought. */
const byItself = new AsyncLocalStorage<true>();
export const onItsOwn = <T>(work: () => Promise<T>): Promise<T> => byItself.run(true, work);

/** Nothing was bought, and this says which limit stopped it and when it opens again. */
export class SpendCapped extends Error {
  constructor(
    readonly cap: Stop,
    readonly opensAt: number,
    readonly why: 'out' | 'unknown' | null = null,
    supplier: Supplier = 'dataforseo',
  ) {
    const opens = new Date(opensAt).toUTCString();
    super(
      cap === 'balance'
        ? why === 'unknown'
          ? `Bought data is paused: the ${SUPPLIER_NAME[supplier]} balance couldn't be read. Nothing was charged.`
          : `Bought data is paused: the ${SUPPLIER_NAME[supplier]} balance has run out. Nothing was charged.`
        : cap === 'own'
          ? "RankTape's own rounds have used their part of this month's data budget. What you press still works."
          : `The data budget for this ${cap} is used up (DATA_BUDGET_USD). It opens again ${opens}.`,
    );
  }
}

function opensAt(cap: Stop, now: number): number {
  const d = new Date(now);
  return cap === 'day'
    ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
    : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export interface BalanceReading {
  balance: number;
  at: number;
  today?: { day: string; usd: number };
  ever?: number;
}
type BalanceReader = () => Promise<BalanceReading | null>;

const readers = new Map<Supplier, BalanceReader>();

/** Answers with the reader it replaced, so whoever swaps it for a moment can put it back. */
export function useBalance(supplier: Supplier, reader: BalanceReader | null): BalanceReader | null {
  const before = readers.get(supplier) ?? null;
  if (reader) readers.set(supplier, reader);
  else readers.delete(supplier);
  return before;
}

/** What was bought after a balance was read, so the two can be added up. */
async function spentSince(supplier: Supplier, at: number): Promise<number> {
  const from = at - IN_FLIGHT_MS;
  const row = await db.get<{ n: number }>(
    "SELECT COALESCE(sum(micros), 0)::bigint AS n FROM spend WHERE day >= ? AND supplier = ? AND at >= ? AND status <> 'released'",
    dayOf(from),
    supplier,
    from,
  );
  return Number(row?.n ?? 0);
}

export async function balanceLeft(supplier: Supplier, reading: BalanceReading): Promise<number> {
  return usd(micros(reading.balance) - (await spentSince(supplier, reading.at)));
}

function balanceStop(supplier: Supplier, what: string, why: 'out' | 'unknown', now: number): SpendCapped {
  const stop = new SpendCapped('balance', now + RETRY_MS, why, supplier);
  console.warn(`[spend] ${stop.message} (${what})`);
  return stop;
}

/** `most`: what it can cost at the very most, in dollars. */
interface Purchase {
  supplier: Supplier;
  site: string | null;
  what: string;
  most: number;
  forPaying?: boolean;
}

export async function budgetLeft(now = Date.now()): Promise<number> {
  const row = await db.get<{ n: number }>(
    "SELECT COALESCE(sum(micros), 0)::bigint AS n FROM spend WHERE month = ? AND status <> 'released'",
    monthOf(now),
  );
  return LIMITS.dataUsd - usd(Number(row?.n ?? 0));
}
export const freeLeft = budgetLeft;

/** Puts the most a purchase can cost into the book, or throws `SpendCapped`. */
export async function hold(p: Purchase, now = Date.now()): Promise<string> {
  const most = micros(p.most);
  const own = byItself.getStore() === true;
  const reader = readers.get(p.supplier);
  const reading = reader ? await reader() : null;
  if (reader && !reading) throw balanceStop(p.supplier, p.what, 'unknown', now);
  return db.tx(async () => {
    // One purchase at a time reads the book and writes into it.
    await db.get('SELECT pg_advisory_xact_lock(7212001)');
    const spent = await db.get<{ month: number; day: number; own: number }>(
      `SELECT COALESCE(sum(micros), 0)::bigint AS month,
              COALESCE(sum(micros) FILTER (WHERE day = ?), 0)::bigint AS day,
              COALESCE(sum(micros) FILTER (WHERE starts_with(what, ?)), 0)::bigint AS own
         FROM spend WHERE month = ? AND status <> 'released'`,
      dayOf(now),
      OWN,
      monthOf(now),
    );
    const budget = LIMITS.dataUsd;
    const checks: Array<[Stop, number, number]> = [
      ['month', Number(spent?.month ?? 0), budget],
      ['day', Number(spent?.day ?? 0), budget * DAY_SHARE],
    ];
    if (own) checks.push(['own', Number(spent?.own ?? 0), budget * OWN_SHARE]);
    for (const [cap, used, limit] of checks)
      if (used + most > micros(limit)) throw new SpendCapped(cap, opensAt(cap, now));
    if (
      reading &&
      micros(reading.balance) - (await spentSince(p.supplier, reading.at)) - most < micros(BALANCE_FLOOR_USD)
    )
      throw balanceStop(p.supplier, p.what, 'out', now);
    const id = randomId(16);
    await db.run(
      "INSERT INTO spend (id, day, month, supplier, site_id, what, micros, status, at, team_id, paid, free) VALUES (?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, TRUE, FALSE)",
      id,
      dayOf(now),
      monthOf(now),
      p.supplier,
      p.site,
      `${own ? OWN : ''}${p.what}`.slice(0, 80),
      most,
      now,
      p.site ? (getSite(p.site)?.team_id ?? null) : null,
    );
    return id;
  });
}

/** The real price takes the place of the held one. Null: the price isn't known, so the held one stays. */
async function settle(id: string, cost: number | null): Promise<void> {
  const row = await db.get<{ micros: number; supplier: string }>('SELECT micros, supplier FROM spend WHERE id = ?', id);
  if (!row) return;
  if (cost === null) {
    await db.run("UPDATE spend SET status = 'spent' WHERE id = ?", id);
    return;
  }
  const real = micros(cost);
  if (real > Number(row.micros))
    console.error(
      `[spend] ${row.supplier} charged $${cost} for a purchase held at $${usd(Number(row.micros))}: the price list needs updating`,
    );
  if (real <= 0) await db.run("UPDATE spend SET micros = 0, status = 'released' WHERE id = ?", id);
  else await db.run("UPDATE spend SET micros = ?, status = 'spent' WHERE id = ?", real, id);
}

export function answerKey(what: string, question: unknown): string {
  return `${what}:${createHash('sha256').update(JSON.stringify(question)).digest('base64url').slice(0, 32)}`;
}

export async function pooledMany<T>(
  supplier: Supplier,
  keys: string[],
  now = Date.now(),
): Promise<Map<string, { value: T; at: number }>> {
  const out = new Map<string, { value: T; at: number }>();
  const unique = [...new Set(keys)];
  for (let i = 0; i < unique.length; i += 1000) {
    const rows = await db.all<{ key: string; value: string; at: number }>(
      'SELECT key, value, at FROM bought_answers WHERE supplier = ? AND until > ? AND key = ANY(?::text[])',
      supplier,
      now,
      unique.slice(i, i + 1000),
    );
    for (const r of rows) {
      try {
        out.set(r.key, { value: JSON.parse(r.value) as T, at: Number(r.at) });
      } catch (e) {
        console.error('[spend] a kept answer could not be read, it will be bought again:', (e as Error).message);
      }
    }
  }
  return out;
}

export async function poolMany(
  supplier: Supplier,
  rows: Array<{ key: string; value: unknown }>,
  keepMs: number,
  now = Date.now(),
): Promise<void> {
  await db.insertMany(
    'bought_answers',
    ['supplier', 'key', 'value', 'at', 'until'],
    rows.map((r) => [supplier, r.key, JSON.stringify(r.value), now, now + keepMs]),
    '(supplier, key) DO UPDATE SET value = excluded.value, at = excluded.at, until = excluded.until',
  );
}

export interface Bought<T> {
  value: T;
  from: 'pool' | 'bought';
  cost: number;
  at: number;
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * The answer from the shelf when it is young enough, else bought. Whoever asks the same while it is being bought waits for
 * that one answer. A question that failed is settled too: sellers charge for some of those.
 */
export async function buy<T>(opts: {
  supplier: Supplier;
  site: string | null;
  what: string;
  question: unknown;
  keepMs: number;
  youngerMs?: number;
  most: number;
  forPaying?: boolean;
  buy: () => Promise<{ value: T; cost: number | null }>;
  now?: number;
}): Promise<Bought<T>> {
  const now = opts.now ?? Date.now();
  const key = answerKey(opts.what, opts.question);
  const have = (await pooledMany<T>(opts.supplier, [key], now)).get(key);
  if (have && now - have.at <= (opts.youngerMs ?? Infinity))
    return { value: have.value, from: 'pool', cost: 0, at: have.at };
  const flight = `${opts.supplier}|${key}`;
  const going = inFlight.get(flight) as Promise<Bought<T>> | undefined;
  if (going) return going.then((b) => ({ ...b, from: 'pool' as const, cost: 0 }));
  const run = (async (): Promise<Bought<T>> => {
    const id = await hold(opts, now);
    let got: { value: T; cost: number | null };
    try {
      got = await opts.buy();
    } catch (e) {
      const charged = (e as { cost?: unknown }).cost;
      await settle(id, typeof charged === 'number' ? charged : null).catch((err) =>
        console.error('[spend] settling after a failure:', (err as Error).message),
      );
      throw e;
    }
    await settle(id, got.cost);
    await poolMany(opts.supplier, [{ key, value: got.value }], opts.keepMs, now);
    return { value: got.value, from: 'bought', cost: got.cost ?? opts.most, at: now };
  })();
  inFlight.set(flight, run);
  try {
    return await run;
  } finally {
    inFlight.delete(flight);
  }
}

export async function purgePool(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM bought_answers WHERE until < ?', now);
}
