import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import postgres from 'postgres';
import { config } from '../config';
import { near, reading, wrote, wroteAll } from './near';
import { LOCK_DOWN, MIGRATIONS } from './schema';

/**
 * The app database: Postgres (an in-memory one in tests).
 *
 * One small surface for the whole server, with SQLite-style "?" placeholders:
 *   db.get(sql, ...params)  first row, or null
 *   db.all(sql, ...params)  every row
 *   db.run(sql, ...params)  { changes }
 *   db.exec(sql)            several statements, no parameters (schema changes)
 *   db.together([[sql, ...params], …])  several writes in one trip
 *   db.tx(async () => …)    one transaction; every db call inside it, however deep, uses it
 *   db.whenSaved(() => …)   work of its own, started once the transaction this is in has been saved
 *
 * Statements are prepared once per connection and reused. BIGINT and NUMERIC come back as JavaScript numbers
 * (timestamps in milliseconds, counts and sums), the way the rest of the code expects them.
 */

interface Conn {
  query(text: string, params: unknown[]): Promise<{ rows: unknown[]; count: number }>;
  exec(text: string): Promise<void>;
  begin<T>(fn: (c: Conn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const numberedCache = new Map<string, string>();

/** "?" placeholders become $1, $2, … (never inside quotes or comments). */
export function numbered(text: string): string {
  const cached = numberedCache.get(text);
  if (cached !== undefined) return cached;
  let out = '';
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"') {
      const end = closing(text, i, ch);
      out += text.slice(i, end + 1);
      i = end;
    } else if (ch === '-' && text[i + 1] === '-') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += text.slice(i, stop);
      i = stop - 1;
    } else if (ch === '?') {
      // "?" takes the next number; SQLite's "?2" names one (plain "?"s after it carry on from there).
      const digits = /^\d+/.exec(text.slice(i + 1))?.[0];
      if (digits) {
        n = Math.max(n, Number(digits));
        out += `$${digits}`;
        i += digits.length;
      } else out += `$${++n}`;
    } else out += ch;
  }
  if (numberedCache.size < 10_000) numberedCache.set(text, out);
  return out;
}

function closing(text: string, start: number, quote: string): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] !== quote) continue;
    if (text[i + 1] === quote) i++;
    else return i;
  }
  return text.length - 1;
}

/** What Postgres can store: booleans as 1/0 (the columns are integers), undefined as NULL. */
const clean = (p: unknown): unknown => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p);

/**
 * The transaction somebody is in. Whatever is started inside one carries it along, also work nobody waits
 * for, like the job queue waking up. Once the transaction has ended its line belongs to others: a question
 * asked on it then would run inside somebody else's transaction, and never be answered after that line has
 * closed. So what goes on after the end (`over`) asks on an ordinary line.
 */
interface Open {
  conn: Conn;
  over: boolean;
  /** what waits until it has been saved */
  next: Array<() => void>;
  /** what it wrote: others see it once it has been saved, so what is kept near (near.ts) is told again then */
  wrote: Array<() => void>;
}
const inTx = new AsyncLocalStorage<Open | undefined>();
const open = (): Open | undefined => {
  const t = inTx.getStore();
  return t && !t.over ? t : undefined;
};
/** People's lines. */
let root: Conn | null = null;
/** The background's own, where there is a real Postgres. */
let behind: Conn | null = null;

/**
 * Somebody waits for this: every request that comes through the door (app.ts). Everything else is background
 * work, and it has lines of its own.
 */
const waited = new AsyncLocalStorage<true | undefined>();
export const personWaits = <T>(fn: () => T): T => waited.run(true, fn);
export const isWaitedFor = (): boolean => waited.getStore() === true;
/** Work of its own: nobody waits for it, and it is in nobody's transaction. */
const apart = (fn: () => void): void => inTx.run(undefined, () => waited.run(undefined, fn));

function conn(): Conn {
  const c = open()?.conn ?? (isWaitedFor() ? root : (behind ?? root));
  if (!c) throw new Error('The database is not open yet: call openDb() first.');
  return c;
}

/**
 * Something is written: what is kept near learns it before it leaves and once it is done, also when it failed
 * half way.
 */
async function writing<T>(tell: () => void, work: () => Promise<T>): Promise<T> {
  tell();
  open()?.wrote.push(tell);
  try {
    return await work();
  } finally {
    tell();
  }
}

/**
 * What a person waits for comes from beside the server when nothing it reads has changed (near.ts). A
 * transaction always asks.
 */
async function rowsOf(text: string, params: unknown[]): Promise<unknown[]> {
  const values = params.map(clean);
  const ask = async () => (await conn().query(numbered(text), values)).rows;
  if (reading(text).kind === 'write') return writing(() => wrote(text, values), ask);
  return open() || !isWaitedFor()
    ? ask()
    : near(text, values, ask, (work) =>
        apart(() => void work().catch((e: Error) => console.error('[db] asking again:', e.message))),
      );
}

export const db = {
  async get<T = Record<string, unknown>>(text: string, ...params: unknown[]): Promise<T | null> {
    return ((await rowsOf(text, params))[0] as T | undefined) ?? null;
  },
  async all<T = Record<string, unknown>>(text: string, ...params: unknown[]): Promise<T[]> {
    return (await rowsOf(text, params)) as T[];
  },
  async run(text: string, ...params: unknown[]): Promise<{ changes: number }> {
    const values = params.map(clean);
    return writing(
      () => wrote(text, values),
      async () => ({ changes: (await conn().query(numbered(text), values)).count }),
    );
  },
  async exec(text: string): Promise<void> {
    await writing(wroteAll, () => conn().exec(text));
  },
  /**
   * Many rows in one statement per 500, instead of one round trip each. `conflict` is what follows ON
   * CONFLICT, e.g. "(site_id, path) DO NOTHING". Returns how many rows were written.
   */
  async insertMany(table: string, columns: string[], rows: unknown[][], conflict?: string): Promise<number> {
    let n = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const values = chunk.map((r) => `(${r.map(() => '?').join(', ')})`).join(', ');
      n += (
        await db.run(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${values}${conflict ? ` ON CONFLICT ${conflict}` : ''}`,
          ...chunk.flat(),
        )
      ).changes;
    }
    return n;
  },
  /**
   * Several writes sent as one statement: one trip to the database instead of one each, which counts when
   * every trip crosses an ocean. Each is a plain DELETE, UPDATE or INSERT with "?" placeholders and no
   * RETURNING. Postgres runs them side by side on the database as it was before any of them, so none may rely
   * on another's change and no two may touch the same row. Like any single statement, they all happen or none
   * do.
   */
  async together(writes: [text: string, ...params: unknown[]][]): Promise<void> {
    if (!writes.length) return;
    const texts = writes.map(([text]) => {
      const t = text.trim();
      if (!/^(DELETE|UPDATE|INSERT)\s/i.test(t) || /\bRETURNING\b|;|\?\d/i.test(t))
        throw new Error(`db.together takes plain writes only: ${t.slice(0, 80)}`);
      return t;
    });
    const last = texts.pop()!;
    // "?" placeholders are numbered in the order they appear, which is the order of the writes and their
    // values.
    const text = texts.length ? `WITH ${texts.map((t, i) => `w${i} AS (${t})`).join(', ')} ${last}` : last;
    // Each tells what it touches by itself: together they name websites and tables that don't belong to one
    // another.
    await writing(
      () => writes.forEach(([t, ...params]) => wrote(t, params.map(clean))),
      () => db.run(text, ...writes.flatMap(([, ...params]) => params)),
    );
  },
  /** One transaction. A db.tx() inside another joins it. */
  async tx<T>(fn: () => Promise<T>): Promise<T> {
    if (open()) return fn();
    const next: Open['next'] = [];
    const wrote: Open['wrote'] = [];
    const done = await conn()
      .begin(async (conn) => {
        const mine: Open = { conn, over: false, next, wrote };
        try {
          return await inTx.run(mine, fn);
        } finally {
          mine.over = true;
        }
      })
      .finally(() => {
        for (const tell of wrote) tell();
      });
    for (const go of next) apart(go);
    return done;
  },
  /**
   * Starts something of its own once what was written here has been saved: at once, or when the transaction
   * this is in has ended well. Undone with it when it didn't. Nobody waits for it, and its questions are on
   * the background's lines.
   */
  whenSaved(fn: () => void): void {
    const t = open();
    if (t) t.next.push(fn);
    else apart(fn);
  },
};

// drivers

const asNumber = (x: string) => Number(x);

/**
 * How values cross to Postgres in production. Booleans travel as 1/0 (see clean), so a parameter Postgres
 * reads as a true/false must accept those too: the driver's own version turns everything but `true` into
 * false, without an error.
 */
export const POSTGRES_TYPES = {
  bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: asNumber },
  numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: asNumber },
  boolean: {
    to: 16,
    from: [16],
    serialize: (x: unknown) => (x === true || x === 1 || x === '1' || x === 't' ? 't' : 'f'),
    parse: (x: string) => x === 't',
  },
};

function fromPostgres(sql: postgres.Sql | postgres.TransactionSql): Conn {
  return {
    async query(text, params) {
      const r = await sql.unsafe(text, params as never[], { prepare: true });
      return { rows: r as unknown as unknown[], count: r.count ?? r.length };
    },
    async exec(text) {
      await sql.unsafe(text);
    },
    begin: <T>(fn: (c: Conn) => Promise<T>) => (sql as postgres.Sql).begin((t) => fn(fromPostgres(t))) as Promise<T>,
    close: () => (sql as postgres.Sql).end({ timeout: 5 }),
  };
}

/**
 * How many lines to the app database are kept, and for how long. Each line pays for itself the first time:
 * opening it is half a dozen trips across an ocean, and the first use of every question on it is two trips
 * instead of one. So: few lines (the driver sends questions down a busy line without waiting, so a burst
 * doesn't queue), and a line stays open through a pause of a few minutes, which is what an owner reading a
 * screen is. It still closes before four minutes of silence, the point where the network between us and the
 * database may drop it unseen.
 */
const POOL_LINES = 4;
/**
 * For the background's work. Both kinds together, twice over (a new version is tried beside the running one),
 * stay under the 15 that a small hosted Postgres allows.
 */
const BACKGROUND_LINES = 2;
const POOL_IDLE_SECONDS = 210;

function postgresFrom(url: string, lines: number): postgres.Sql {
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  return postgres(url, {
    max: lines,
    idle_timeout: POOL_IDLE_SECONDS,
    max_lifetime: 30 * 60,
    connect_timeout: 15,
    prepare: true,
    ssl: local || /sslmode=disable/.test(url) ? false : 'require',
    onnotice: () => {},
    connection: { application_name: 'ranktape' },
    types: POSTGRES_TYPES,
  });
}

async function fromPglite(dir?: string): Promise<Conn> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  const { citext } = await import('@electric-sql/pglite/contrib/citext');
  const pg = await PGlite.create({
    ...(dir ? { dataDir: dir } : {}),
    extensions: { citext },
    parsers: { [types.INT8]: asNumber, [types.NUMERIC]: asNumber },
    // The same as production, so a query can't behave one way in tests and another way live.
    serializers: { [types.BOOL]: POSTGRES_TYPES.boolean.serialize },
  });
  // Supabase finds extensions (citext) through its search path; give the in-memory one the same.
  await pg.exec('CREATE SCHEMA IF NOT EXISTS extensions; SET search_path TO public, extensions;');
  type Q = Pick<typeof pg, 'query' | 'exec'>;
  const wrap = (q: Q, top: boolean): Conn => ({
    async query(text, params) {
      const r = await q.query(text, params);
      return { rows: r.rows, count: r.affectedRows ?? 0 };
    },
    async exec(text) {
      await q.exec(text);
    },
    begin: <T>(fn: (c: Conn) => Promise<T>) =>
      (top ? pg.transaction((t) => fn(wrap(t, false))) : fn(wrap(q, false))) as Promise<T>,
    close: () => pg.close(),
  });
  return wrap(pg, true);
}

// opening

let opening: Promise<void> | null = null;

/**
 * Connects and brings the schema up to date. Production needs DATABASE_URL; without it, tests get a fresh
 * in-memory Postgres and a developer's copy keeps one in DATA_DIR/pg.
 */
export function openDb(): Promise<void> {
  opening ??= (async () => {
    const url = process.env.DATABASE_URL?.trim();
    if (url && url !== 'memory') {
      const asked = Number(process.env.DATABASE_POOL) || 0;
      root = fromPostgres(postgresFrom(url, asked || POOL_LINES));
      behind = fromPostgres(postgresFrom(url, asked || BACKGROUND_LINES));
    } else {
      if (config.isProd && url !== 'memory')
        throw new Error('DATABASE_URL is not set. RankTape keeps its accounts and settings in Postgres.');
      root = await fromPglite(
        url === 'memory' || process.env.NODE_ENV === 'test' ? undefined : join(config.dataDir, 'pg'),
      );
    }
    await migrate();
  })();
  return opening;
}

export async function closeDb(): Promise<void> {
  const open = [root, behind];
  root = behind = null;
  opening = null;
  await Promise.all(open.map((c) => c?.close()));
}

/** Applies the schema steps this database hasn't had yet, one server at a time. */
async function migrate(): Promise<void> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
  await db.tx(async () => {
    await db.get('SELECT pg_advisory_xact_lock(7719001)');
    const done = new Set((await db.all<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id));
    let applied = 0;
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await db.exec(m.sql);
      await db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', m.id, Date.now());
      console.log(`[db] applied ${m.id}`);
      applied++;
    }
    // Tables a later step adds are locked down the same way.
    if (applied) await db.exec(LOCK_DOWN);
  });
}
