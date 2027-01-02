import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { InsertBuffer } from './clickhouse';
import { Ledger } from '../ingest/ledger';

/**
 * The save queue against a pretend ClickHouse that fails the ways a real one does: refusing a save, or taking
 * it and losing the answer (the save landed, we heard an error). Like ClickHouse with
 * `non_replicated_deduplication_window`, it drops a save whose token (or, without one, whose exact rows) it
 * already has. Whatever fast-check throws at it, every visit must land exactly once, and the ledger must
 * balance after every step.
 */
type Row = { site_id: string; n: number };
type Fault = 'ok' | 'fail' | 'lost-answer';
type Step = { push: number } | { flush: true } | { restart: true } | { replay: true };

function fakeClickHouse(faults: Fault[]) {
  const landed: Row[] = [];
  const tokens = new Set<string>();
  let call = 0;
  return {
    landed,
    insert: async (_t: string, rows: unknown[], token?: string) => {
      const fault = faults.length ? faults[call++ % faults.length]! : 'ok';
      if (fault === 'fail') throw new Error('refused');
      // With no token ClickHouse uses the data's own checksum: the same rows in the same order are the same
      // save.
      const key = token ?? 'sum:' + JSON.stringify(rows);
      if (!tokens.has(key)) landed.push(...(rows as Row[]).map((r) => ({ site_id: r.site_id, n: r.n })));
      tokens.add(key);
      if (fault === 'lost-answer') throw new Error('timed out (but it landed)');
    },
    calm: () => void faults.splice(0),
  };
}

/**
 * The disk, as the real spool and clickhouse.ts's sending treat it: whole saves keep their token, rows their
 * hour.
 */
function fakeDisk() {
  const waiting: Array<{ rows: Array<Record<string, unknown>>; token?: string }> = [];
  return {
    spill: async (_t: string, rows: unknown[], token?: string) =>
      void waiting.push({ rows: (rows as Array<Record<string, unknown>>).map((r) => ({ ...r })), token }),
    async replay(insert: (t: string, rows: unknown[], token?: string) => Promise<void>, ledger: Ledger) {
      while (waiting.length) {
        const next = waiting[0]!;
        const rows = next.rows.map((r) => ({ ...r }));
        const hours = rows.map((r) => {
          const h = r._h as number | undefined;
          delete r._h;
          return h;
        });
        await insert('events', rows, next.token);
        waiting.shift();
        ledger.fromDisk(rows as Row[], hours, Date.now());
      }
    },
  };
}

const steps = fc.array(
  fc.oneof(
    fc.record({ push: fc.integer({ min: 1, max: 5 }) }),
    fc.constant({ flush: true as const }),
    fc.constant({ restart: true as const }),
    fc.constant({ replay: true as const }),
  ),
  { minLength: 1, maxLength: 25, size: 'max' },
);
const faults = fc.array(fc.constantFrom<Fault>('ok', 'fail', 'lost-answer'), { maxLength: 12 });

describe('properties of the save queue (fast-check)', () => {
  test('in any order, split any way, through any failures and restarts, every visit lands exactly once', async () => {
    await fc.assert(
      fc.asyncProperty(steps, faults, async (plan, script) => {
        const error = console.error;
        console.error = () => {};
        try {
          const ledger = new Ledger();
          const db = fakeClickHouse([...script]);
          const disk = fakeDisk();
          const b = new InsertBuffer<Row>('events', 3, db.insert, disk.spill, ledger);
          let n = 0;
          const balanced = () => expect(ledger.balance(b.held()).unbalanced).toBe(0);
          for (const s of plan as Step[]) {
            if ('push' in s) for (let i = 0; i < s.push; i++) b.push({ site_id: `s${n % 3}`, n: n++ });
            else if ('flush' in s) await b.flush();
            else if ('restart' in s) await b.spillAll();
            // A replay that fails leaves the rows on the disk for the next one: expected here, not an error
            // to see.
            else await disk.replay(db.insert, ledger).catch(() => {});
            balanced();
          }
          // The database comes back for good: everything still waiting goes in.
          db.calm();
          await b.flush();
          await disk.replay(db.insert, ledger);
          await b.flush();
          const landed = db.landed.map((r) => r.n).sort((x, y) => x - y);
          expect(landed).toEqual([...Array(n).keys()]);
          const end = ledger.balance(b.held());
          expect([end.added, end.saved, end.waiting, end.lost, end.unbalanced]).toEqual([n, n, 0, 0, 0]);
        } finally {
          console.error = error;
        }
      }),
      { numRuns: 300 },
    );
  });
});
