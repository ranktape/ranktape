import { describe, expect, test } from 'bun:test';
import { InsertBuffer } from '../db/clickhouse';
import { HOUR, Ledger, hourOf } from './ledger';

type Row = { site_id: string; n?: number };
const T = Date.UTC(2026, 11, 22, 10, 15);
const down = async () => {
  throw new Error('database down');
};
const quietly = async (work: () => Promise<void>) => {
  const error = console.error;
  console.error = () => {};
  try {
    await work();
  } finally {
    console.error = error;
  }
};
/** A pretend disk: keeps what it is given, and hands it back like the real spool (rows as they were written). */
function memoryDisk() {
  const kept: Array<{ rows: unknown[]; token?: string }> = [];
  return {
    kept,
    spill: async (_t: string, rows: unknown[], token?: string) =>
      void kept.push({ rows: rows.map((r) => ({ ...(r as object) })), token }),
    /** what the real spool's reader does with each row, then what clickhouse.ts does before saving it */
    replay(ledger: Ledger, now: number) {
      for (const k of kept.splice(0)) {
        const hours = k.rows.map((r) => {
          const x = r as Record<string, unknown>;
          const h = x._h as number | undefined;
          delete x._h;
          return h;
        });
        ledger.fromDisk(k.rows as Row[], hours, now);
      }
    },
  };
}

describe('the ledger adds up', () => {
  test('every way a hit can go is counted once, per site and hour', () => {
    const l = new Ledger();
    l.hit('s1', 'bot', T);
    l.hit('s1', 'bot', T);
    l.hit('s1', 'stale', T);
    l.hit('s1', 'repeat', T);
    l.hit('s1', 'ping', T);
    l.hit('', 'bad_json', T);
    const row = { site_id: 's1' };
    l.taken('s1', row, T);
    l.rowIn(row, T);
    const sale = { site_id: 's1' };
    l.rowIn(sale, T);
    const b = l.balance([row, sale]);
    expect([b.received, b.refused, b.byReason, b.repeat, b.pings, b.taken, b.added]).toEqual([
      7,
      4,
      { bot: 2, stale: 1, bad_json: 1 },
      1,
      1,
      1,
      1,
    ]);
    expect([b.waiting, b.saved, b.unbalanced]).toEqual([2, 0, 0]);
    l.saved([row, sale]);
    expect(l.balance([])).toMatchObject({ waiting: 0, saved: 2, unbalanced: 0 });
    // The door's half: everything received went one of the ways.
    expect(b.received).toBe(b.refused + b.repeat + b.pings + b.taken);
  });

  test('each change is saved once, by site, hour and kind; a finished hour is folded away and still counted', () => {
    const l = new Ledger();
    const row = { site_id: 's1' };
    l.hit('s1', 'bot', T);
    l.taken('s1', row, T);
    l.saved([row]);
    const rows = l.drain();
    const hour = new Date(hourOf(T)).toISOString().slice(0, 19).replace('T', ' ');
    expect(rows.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { site_id: 's1', hour, kind: 'received', n: 2 },
      { site_id: 's1', hour, kind: 'refused:bot', n: 1 },
      { site_id: 's1', hour, kind: 'saved', n: 1 },
      { site_id: 's1', hour, kind: 'taken', n: 1 },
    ]);
    expect(l.drain()).toEqual([]);
    l.prune([], T + 2 * HOUR);
    expect(l.balance([])).toMatchObject({ received: 2, refused: 1, saved: 1, unbalanced: 0, off: [] });
  });
});

describe('the ledger catches a visit that goes missing', () => {
  // The task's proof: break the balance on purpose and watch the ledger see it.
  test('a row dropped from memory without a number shows as unbalanced, on its site and hour', async () => {
    const l = new Ledger();
    const b = new InsertBuffer<Row>('events', 5000, down, async () => {}, l);
    for (let n = 0; n < 5; n++) {
      const row = { site_id: 'shop', n };
      l.taken('shop', row, Date.now());
      b.push(row);
    }
    expect(l.balance(b.held())).toMatchObject({ taken: 5, waiting: 5, unbalanced: 0 });
    // A path that forgets a row: nobody saved it, lost it or counted it.
    (b as unknown as { rows: Row[] }).rows.pop();
    const after = l.balance(b.held());
    expect(after.unbalanced).toBe(1);
    expect(after.off).toEqual([{ site: 'shop', hour: hourOf(Date.now()), unbalanced: 1 }]);
  });

  test('a disk that says it kept rows it did not: found when the disk is seen to be empty', async () => {
    const l = new Ledger();
    const b = new InsertBuffer<Row>('events', 30_000, down, async () => {}, l);
    await quietly(async () => {
      for (let n = 0; n < 20_001; n++) b.push({ site_id: 'shop', n });
      await b.flush();
    });
    // The rows left memory for the disk, so they count as waiting there, until the disk is found to hold
    // nothing.
    expect(l.balance(b.held())).toMatchObject({ added: 20_001, waiting: 20_001, unbalanced: 0 });
    expect(l.diskEmpty()).toBe(20_001);
    expect(l.balance(b.held())).toMatchObject({ waiting: 0, unbalanced: 20_001 });
  });

  test('an outage: rows wait on the disk, come back with the hour they arrived, and everything adds up', async () => {
    const l = new Ledger();
    const disk = memoryDisk();
    const b = new InsertBuffer<Row>('events', 30_000, down, disk.spill, l);
    await quietly(async () => {
      for (let n = 0; n < 20_001; n++) b.push({ site_id: 'shop', n });
      await b.flush();
    });
    expect(disk.kept[0]!.token).toBeTruthy();
    expect(l.balance(b.held())).toMatchObject({ waiting: 20_001, saved: 0, unbalanced: 0 });
    disk.replay(l, Date.now() + 5 * HOUR);
    const after = l.balance(b.held());
    expect(after).toMatchObject({ waiting: 0, saved: 20_001, carried: 0, unbalanced: 0 });
    expect(l.diskEmpty()).toBe(0);
  });

  test('rows a previous run left on the disk come in as carried, not as a hole', () => {
    const l = new Ledger();
    l.fromDisk([{ site_id: 'shop' }, { site_id: 'shop' }], [hourOf(T) - HOUR, undefined], T);
    expect(l.balance([])).toMatchObject({ carried: 2, saved: 2, unbalanced: 0 });
    l.unreadable(1, T);
    expect(l.balance([])).toMatchObject({ carried: 3, lost: 1, unbalanced: 0 });
  });

  test('the database and the disk both down: what memory cannot hold is lost and counted, never unbalanced', async () => {
    const l = new Ledger();
    const b = new InsertBuffer<Row>(
      'events',
      30_000,
      down,
      async () => {
        throw new Error('disk full');
      },
      l,
    );
    await quietly(async () => {
      for (let n = 0; n < 60_001; n++) b.push({ site_id: 'shop', n });
      await b.flush();
      await b.flush();
    });
    const after = l.balance(b.held());
    expect(after.lost).toBe(b.lost);
    expect(after.lost).toBeGreaterThan(0);
    expect(after.waiting + after.lost).toBe(60_001);
    expect(after.unbalanced).toBe(0);
  });

  test('rows on their way to the database are still waiting, never in two places or none', async () => {
    const l = new Ledger();
    let land: () => void = () => {};
    const slow = () => new Promise<void>((resolve) => (land = resolve));
    const b = new InsertBuffer<Row>('events', 5000, slow, async () => {}, l);
    b.push({ site_id: 'shop' });
    const saving = b.flush();
    expect(l.balance(b.held())).toMatchObject({ waiting: 1, saved: 0, unbalanced: 0 });
    land();
    await saving;
    expect(l.balance(b.held())).toMatchObject({ waiting: 0, saved: 1, unbalanced: 0 });
  });
});
