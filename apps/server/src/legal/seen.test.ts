import { describe, expect, test } from 'bun:test';
import { SCHEMA } from '../db/clickhouse';
import { MIGRATIONS } from '../db/schema';
import { KEPT, NOT_VISITORS } from './seen';

/**
 * "What we can see" is only worth something if it is true. These read the tables as the code makes them and
 * compare them with the list the page is drawn from (legal/seen.ts).
 */

type Tables = Map<string, Set<string>>;
const add = (t: Tables, table: string, col: string) => (t.get(table) ?? t.set(table, new Set()).get(table)!).add(col);

/** ClickHouse: CREATE TABLE … (columns) ENGINE, and ALTER TABLE … ADD COLUMN. */
function clickhouseTables(): { cols: Tables; ttl: Map<string, number> } {
  const cols: Tables = new Map();
  const ttl = new Map<string, number>();
  for (const sql of SCHEMA) {
    const made = /CREATE TABLE IF NOT EXISTS \S+?\.(\w+) \(([\s\S]*?)\n\s*\) ENGINE/.exec(sql);
    if (made) {
      for (const line of made[2]!.split('\n')) {
        const col = /^\s*(\w+)\s+[A-Z]\w*/.exec(line);
        if (col) add(cols, made[1]!, col[1]!);
      }
      const days = /TTL toDateTime\(ts\) \+ INTERVAL (\d+) DAY/.exec(sql);
      if (days) ttl.set(made[1]!, Number(days[1]));
    }
    const added = /ALTER TABLE \S+?\.(\w+) ADD COLUMN IF NOT EXISTS (\w+)/.exec(sql);
    if (added) add(cols, added[1]!, added[2]!);
  }
  return { cols, ttl };
}

/** Postgres: every migration in order, with columns added and dropped. */
function postgresTables(): Tables {
  const cols: Tables = new Map();
  const sql = MIGRATIONS.map((m) => m.sql).join('\n');
  for (const made of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+) \(([\s\S]*?)\n\);/g)) {
    for (const line of made[2]!.split('\n')) {
      const col = /^\s*(\w+)\s+(?:TEXT|BIGINT|INTEGER|BOOLEAN|DOUBLE|SMALLINT|REAL|JSONB?|BYTEA|extensions\.)/.exec(
        line,
      );
      if (col && !/^(PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK)$/i.test(col[1]!)) add(cols, made[1]!, col[1]!);
    }
  }
  for (const a of sql.matchAll(/ALTER TABLE (?:IF EXISTS )?(\w+) ADD COLUMN (?:IF NOT EXISTS )?(\w+)/g))
    add(cols, a[1]!, a[2]!);
  for (const a of sql.matchAll(/ALTER TABLE (?:IF EXISTS )?(\w+) DROP COLUMN (?:IF EXISTS )?(\w+)/g))
    cols.get(a[1]!)?.delete(a[2]!);
  for (const d of sql.matchAll(/DROP TABLE (?:IF EXISTS )?(\w+)/g)) cols.delete(d[1]!);
  return cols;
}

function listed(store: 'clickhouse' | 'postgres'): Tables {
  const t: Tables = new Map();
  for (const k of KEPT)
    for (const [table, columns] of Object.entries(k[store] ?? {})) for (const c of columns) add(t, table, c);
  return t;
}

/** Columns that tie a Postgres row to one visitor: a table that has one holds visitors. */
const ABOUT_A_VISITOR = ['visitor_id', 'session_id', 'email_hash', 'traits'];

describe('what we can see is what the tables hold', () => {
  test('every column of every visitor table in ClickHouse is on the page, and nothing that is not there', () => {
    const real = clickhouseTables().cols;
    const page = listed('clickhouse');
    for (const [table, columns] of page)
      expect([table, [...(real.get(table) ?? [])].sort()]).toEqual([table, [...columns].sort()]);
    // A new ClickHouse table is decided the day it is made: on the page, or said to hold no single visitor.
    for (const table of real.keys()) expect([table, page.has(table) || table in NOT_VISITORS]).toEqual([table, true]);
  });

  test('every Postgres table that holds visitors is on the page, column by column', () => {
    const real = postgresTables();
    const page = listed('postgres');
    for (const [table, columns] of page)
      expect([table, [...(real.get(table) ?? [])].sort()]).toEqual([table, [...columns].sort()]);
    for (const [table, columns] of real) {
      const holds = ABOUT_A_VISITOR.some((c) => columns.has(c));
      if (holds) expect([table, page.has(table)]).toEqual([table, true]);
    }
  });

  test('no visitor table has a column for an IP address or the full browser string', () => {
    const tables = [...listed('clickhouse').keys()]
      .map((t) => clickhouseTables().cols.get(t)!)
      .concat([...listed('postgres').keys()].map((t) => postgresTables().get(t)!));
    for (const columns of tables)
      for (const c of columns) expect(c).not.toMatch(/^(ip|ip_address|ipv4|ipv6|addr|user_agent|ua|useragent)$/i);
  });

  test('how long the page says something is kept is what the table itself drops it after', () => {
    const { ttl } = clickhouseTables();
    for (const k of KEPT) {
      for (const table of Object.keys(k.clickhouse ?? {})) {
        // A part kept for good must be in a table without a time limit, and the other way round.
        expect([k.id, table, ttl.get(table)]).toEqual([k.id, table, k.days]);
      }
    }
  });

  test('the reading itself works: it finds what it should', () => {
    const ch = clickhouseTables().cols;
    expect(ch.get('events')?.has('lat')).toBe(true);
    expect(ch.get('recordings')?.has('box')).toBe(true);
    const pg = postgresTables();
    expect(pg.get('profiles')?.has('traits')).toBe(true);
    expect(pg.get('payments')?.has('original_tx')).toBe(true);
    expect(pg.get('payments')?.has('PRIMARY')).toBe(false);
  });
});
