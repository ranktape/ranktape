import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InsertBuffer } from './clickhouse';
import { Spool } from './spool';

describe('rows wait on disk', () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'rt-spool-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const received = () => {
    const got: Array<[string, unknown[]]> = [];
    return { got, deliver: async (t: string, rows: unknown[]) => void got.push([t, rows]) };
  };

  test('everything arrives, in batches and per table, and the files are gone', async () => {
    const dir = tempDir();
    const s = new Spool(dir, 2);
    await s.add('events', [{ n: 1 }, { n: 2 }, { n: 3 }]);
    await s.add('clicks', [{ n: 9 }]);
    expect(await s.waiting()).toBe(true);
    const { got, deliver } = received();
    await s.send(deliver);
    const rows = (t: string) => got.filter(([x]) => x === t).flatMap(([, r]) => r);
    expect(rows('events')).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(rows('clicks')).toEqual([{ n: 9 }]);
    expect(got.filter(([x]) => x === 'events')[0]![1]).toHaveLength(2);
    expect(await s.waiting()).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  test('nothing to send is fine, and so is a folder that does not exist yet', async () => {
    const s = new Spool(join(tempDir(), 'not-yet'));
    const { got, deliver } = received();
    await s.send(deliver);
    expect(got).toEqual([]);
    expect(await s.waiting()).toBe(false);
  });

  test('a failure keeps what did not arrive, and a second try repeats nothing that did', async () => {
    const s = new Spool(tempDir(), 2);
    await s.add('events', [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }]);
    const got: unknown[] = [];
    let calls = 0;
    const failing = async (_t: string, rows: unknown[]) => {
      if (++calls === 2) throw new Error('down');
      got.push(...rows);
    };
    await expect(s.send(failing)).rejects.toThrow('down');
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
    expect(await s.waiting()).toBe(true);
    await s.send(failing);
    expect(got).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }]);
    expect(await s.waiting()).toBe(false);
  });

  test('rows that arrive while sending wait for the next round, and none get lost', async () => {
    const s = new Spool(tempDir());
    await s.add('events', [{ n: 1 }]);
    const got: unknown[] = [];
    await s.send(async (_t, rows) => {
      got.push(...rows);
      await s.add('events', [{ n: 2 }]);
    });
    expect(got).toEqual([{ n: 1 }]);
    expect(await s.waiting()).toBe(true);
    await s.send(async (_t, rows) => void got.push(...rows));
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
  });

  test('a line cut short by a crash is skipped, not fatal', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'events.jsonl'), '{"n":1}\n{"n":');
    const s = new Spool(dir);
    const error = console.error;
    console.error = () => {};
    try {
      const got: unknown[] = [];
      await s.send(async (_t, rows) => void got.push(...rows));
      expect(got).toEqual([{ n: 1 }]);
    } finally {
      console.error = error;
    }
  });

  test('after a line cut short, the next rows start on a line of their own', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'events.jsonl'), '{"n":1}\n{"n":');
    const s = new Spool(dir);
    let told = 0;
    s.onUnreadable = (_t, n) => void (told += n);
    await s.add('events', [{ n: 3 }, { n: 4 }]);
    const error = console.error;
    console.error = () => {};
    try {
      const got: unknown[] = [];
      await s.send(async (_t, rows) => void got.push(...rows));
      expect(got).toEqual([{ n: 1 }, { n: 3 }, { n: 4 }]);
      expect(told).toBe(1);
    } finally {
      console.error = error;
    }
  });

  test('a cut line is counted lost once, however many tries the database needs', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'events.jsonl'), '{"n":1}\n{"n":');
    const s = new Spool(dir);
    let told = 0;
    s.onUnreadable = (_t, n) => void (told += n);
    const error = console.error;
    console.error = () => {};
    try {
      for (let i = 0; i < 3; i++) await s.send(async () => Promise.reject(new Error('away'))).catch(() => {});
      expect(told).toBe(0);
      const got: unknown[] = [];
      await s.send(async (_t, rows) => void got.push(...rows));
      await s.send(async (_t, rows) => void got.push(...rows));
      expect(got).toEqual([{ n: 1 }]);
      expect(told).toBe(1);
    } finally {
      console.error = error;
    }
  });

  test('past the limit, new rows are refused out loud instead of filling the disk', async () => {
    const s = new Spool(tempDir(), 100, 10);
    await s.add('events', [{ n: 'a long enough row' }]);
    await expect(s.add('events', [{ n: 2 }])).rejects.toThrow('the disk limit is reached');
    const got: unknown[] = [];
    await s.send(async (_t, rows) => void got.push(...rows));
    expect(got).toEqual([{ n: 'a long enough row' }]);
  });

  test('a failed save waits on the disk whole, and goes back as one save with its own token', async () => {
    const s = new Spool(tempDir());
    await s.add('events', [{ n: 1 }]);
    await s.add('events', [{ n: 2 }, { n: 3 }], 'tok-123');
    await s.add('events', [{ n: 4 }]);
    const calls: Array<{ rows: unknown[]; token?: string }> = [];
    await s.send(async (_t, rows, token) => void calls.push({ rows, token }));
    expect(calls.find((c) => c.token === 'tok-123')).toEqual({ rows: [{ n: 2 }, { n: 3 }], token: 'tok-123' });
    expect(calls.filter((c) => !c.token).flatMap((c) => c.rows)).toEqual([{ n: 1 }, { n: 4 }]);
    expect(await s.waiting()).toBe(false);
  });
});

describe('when the database cannot be reached', () => {
  type Row = { site_id: string };
  const quietly = async (work: () => Promise<void>) => {
    const error = console.error;
    console.error = () => {};
    try {
      await work();
    } finally {
      console.error = error;
    }
  };
  const down = async () => {
    throw new Error('down');
  };

  test('a short outage stays in memory and is tried again', async () => {
    const spilled: unknown[] = [];
    const b = new InsertBuffer<Row>('t', 5000, down, async (_t, rows) => void spilled.push(...rows));
    await quietly(async () => {
      b.push({ site_id: 'a' });
      await b.flush();
    });
    expect(b.size).toBe(1);
    expect(spilled).toEqual([]);
  });

  test('a long outage moves to the disk instead of filling memory or dropping visits', async () => {
    const spilled: unknown[] = [];
    const b = new InsertBuffer<Row>('t', 30_000, down, async (_t, rows) => void spilled.push(...rows));
    await quietly(async () => {
      for (let i = 0; i < 20_001; i++) b.push({ site_id: 'a' });
      await b.flush();
    });
    expect(b.size).toBe(0);
    expect(spilled).toHaveLength(20_001);
  });

  test('on the way out, rows the database did not take go to the disk', async () => {
    const spilled: unknown[] = [];
    const b = new InsertBuffer<Row>('t', 5000, down, async (_t, rows) => void spilled.push(...rows));
    await quietly(async () => {
      b.push({ site_id: 'a' });
      await b.flush();
      await b.spillAll();
    });
    expect(b.size).toBe(0);
    expect(spilled).toEqual([{ site_id: 'a' }]);
  });

  test('a full disk never drops a visit without a number', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-full-'));
    try {
      const disk = new Spool(dir, 20_000, 1);
      await disk.add('t', [{ site_id: 'before' }]);
      const b = new InsertBuffer<Row>('t', 30_000, down, (t, rows) => disk.add(t, rows));
      const pushed = 20_001;
      await quietly(async () => {
        for (let i = 0; i < pushed; i++) b.push({ site_id: 'a' });
        await b.flush();
      });
      const onDisk: unknown[] = [];
      await disk.send(async (_t, rows) => void onDisk.push(...rows));
      const ours = onDisk.filter((r) => (r as Row).site_id === 'a').length;
      expect(b.size + b.lost + ours).toBe(pushed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a disk that fails too keeps the rows in memory for the next try', async () => {
    const b = new InsertBuffer<Row>('t', 5000, down, async () => {
      throw new Error('disk full');
    });
    await quietly(async () => {
      b.push({ site_id: 'a' });
      await b.flush();
      await b.spillAll();
    });
    expect(b.size).toBe(1);
  });

  test('with the database and the disk both down, every visit is either still waiting or counted as lost', async () => {
    const b = new InsertBuffer<{ site_id: string; n: number }>('t', 30_000, down, async () => {
      throw new Error('disk full');
    });
    const pushed = 60_001;
    await quietly(async () => {
      for (let n = 0; n < pushed; n++) b.push({ site_id: 'a', n });
      await b.flush();
      await b.flush();
    });
    // Memory has a ceiling, so some must go; none may go without being counted (the health check shows the
    // count).
    expect(b.size + b.lost).toBe(pushed);
    expect(b.size).toBeLessThanOrEqual(50_000);
    expect(b.lost).toBeGreaterThan(0);
  });

  test('the failed save keeps its token through a disk that fails, so a save that did land is never counted twice', async () => {
    const calls: Array<{ first: number; token?: string }> = [];
    const insert = async (_t: string, rows: unknown[], token?: string) => {
      calls.push({ first: (rows[0] as { n: number }).n, token });
      throw new Error('database down');
    };
    const b = new InsertBuffer<{ site_id: string; n: number }>('t', 30_000, insert, async () => {
      throw new Error('disk full');
    });
    await quietly(async () => {
      for (let n = 0; n < 30_000; n++) b.push({ site_id: 'a', n });
      await b.flush();
      b.push({ site_id: 'a', n: 30_000 });
      await b.flush();
    });
    // Every try starts with the same first row and the same token as the first one did.
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) expect(c).toEqual(calls[0]!);
  });
});

describe('a save tried again never counts twice', () => {
  type Row = { site_id: string };
  const quietly = async (work: () => Promise<void>) => {
    const was = console.error;
    console.error = () => undefined;
    try {
      await work();
    } finally {
      console.error = was;
    }
  };
  test('a failed save goes again first, exactly as it was and with the same token, before newer rows', async () => {
    const calls: Array<{ rows: unknown[]; token?: string }> = [];
    let fail = true;
    const insert = async (_t: string, rows: unknown[], token?: string) => {
      calls.push({ rows: [...rows], token });
      if (fail) throw new Error('timed out (it may have landed)');
    };
    const b = new InsertBuffer<Row>('t', 5000, insert, async () => undefined);
    await quietly(async () => {
      b.push({ site_id: 'a' });
      await b.flush();
      b.push({ site_id: 'b' });
      fail = false;
      await b.flush();
    });
    expect(calls.map((c) => c.rows)).toEqual([[{ site_id: 'a' }], [{ site_id: 'a' }], [{ site_id: 'b' }]]);
    expect(calls[1]!.token).toBe(calls[0]!.token!);
    expect(calls[2]!.token).not.toBe(calls[0]!.token!);
    expect(b.size).toBe(0);
  });
});

describe('one save at a time', () => {
  type Row = { site_id: string; n: number };

  test('a busy site during an outage: every row is kept, and one save runs at a time', async () => {
    let saving = 0;
    let most = 0;
    let up = false;
    const saved: number[] = [];
    const insert = async (_t: string, rows: unknown[]) => {
      most = Math.max(most, ++saving);
      await Bun.sleep(5);
      saving--;
      if (!up) throw new Error('the database is away');
      saved.push(...(rows as Row[]).map((r) => r.n));
    };
    const b = new InsertBuffer<Row>('t', 3, insert, async () => undefined);
    for (let n = 0; n < 30; n++) {
      b.push({ site_id: 's', n });
      await Bun.sleep(1);
    }
    await b.flush();
    up = true;
    await b.flush();
    await b.flush();
    expect(saved.sort((x, y) => x - y)).toEqual(Array.from({ length: 30 }, (_, n) => n));
    expect(most).toBe(1);
  });

  test('flush is over only when every row pushed before it is saved, also when two run at once', async () => {
    const saved: number[] = [];
    const insert = async (_t: string, rows: unknown[]) => {
      await Bun.sleep(5);
      saved.push(...(rows as Row[]).map((r) => r.n));
    };
    const b = new InsertBuffer<Row>('t', 5000, insert, async () => undefined);
    b.push({ site_id: 's', n: 1 });
    const first = b.flush();
    b.push({ site_id: 's', n: 2 });
    const seen = await Promise.all([1, 2, 3].map(async () => (await b.flush(), [...saved])));
    await first;
    expect(seen).toEqual([
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
  });

  test('flush says whether the rows are in', async () => {
    let up = false;
    const b = new InsertBuffer<Row>(
      't',
      5000,
      async () => {
        if (!up) throw new Error('the database is away');
      },
      async () => undefined,
    );
    b.push({ site_id: 's', n: 1 });
    expect(await b.flush()).toBe(false);
    up = true;
    expect(await b.flush()).toBe(true);
    expect(b.size).toBe(0);
  });
});
