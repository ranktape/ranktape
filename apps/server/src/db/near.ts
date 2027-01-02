import { MIGRATIONS } from './schema';

/**
 * What the accounts database said, kept beside the server.
 *
 * Nearly all of them ask what was asked a minute ago and hasn't changed.
 *
 * Every answer remembers which tables it was read from, and for which website. Every write goes through the
 * same door (sql.ts), and counts up what it touches, before it leaves and again when it is done. An answer
 * whose tables have counted on is not given any more. So nobody is shown how things were before a change,
 * also not the one who made it. Only one server writes at a time; for what is changed from outside (by hand,
 * or by the next version while it is tried) an answer is asked again behind the scenes once a minute.
 *
 * Nothing is kept of what may be used once, or is decided by being asked: keys to sign in, codes, the work
 * list.
 */
const FRESH_MS = 60_000;
const KEEP_MS = 30 * 60_000;
/** 0 switches it off: every question crosses again. */
const ROOM = Number(process.env.NEAR_MB || 128) * 1e6;
const MOST_OF_ONE = ROOM / 16;
const NEVER = new Set(['auth_tokens', 'cli_devices', 'jobs', 'schema_migrations']);
/**
 * "Until now" is another number at every ask, though nothing may have happened since. Such a moment counts to
 * the minute, and its answer is given for five minutes at most. Not where a moment decides who may come in or
 * what may still be spent.
 */
const NOW_MS = 5 * 60_000;
const TO_THE_MS = new Set([
  'auth_sessions',
  'oauth_tokens',
  'oauth_codes',
  'api_keys',
  'invites',
  'spend',
  'bought_wants',
  'known_browsers',
  'meters',
  'usage',
  'passkeys',
]);

const schema = MIGRATIONS.map((m) => m.sql).join('\n');
const made = [...schema.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\n\s*\);/g)].map(
  ([, name, columns]) => ({ name: name!, columns: columns! }),
);
export const TABLES: ReadonlySet<string> = new Set([...made.map((t) => t.name), 'schema_migrations']);
export const OF_A_SITE: ReadonlySet<string> = new Set([
  ...made.filter((t) => /^\s*site_id\b/m.test(t.columns)).map((t) => t.name),
  ...[...schema.matchAll(/ALTER TABLE (\w+) ADD COLUMN (?:IF NOT EXISTS )?site_id\b/g)].map((m) => m[1]!),
]);
/** Who goes with whom: deleting a person or a workspace empties these too, without naming them. */
const follow = new Map<string, string[]>();
for (const t of made)
  for (const [, parent] of t.columns.matchAll(/REFERENCES (\w+)/g))
    follow.set(parent!, [...(follow.get(parent!) ?? []), t.name]);
const withFollowers = (name: string, all = new Set<string>()): Set<string> => {
  if (!all.has(name)) {
    all.add(name);
    for (const f of follow.get(name) ?? []) withFollowers(f, all);
  }
  return all;
};

interface Read {
  kind: 'read' | 'write';
  tables: string[];
  keep: boolean;
}
const readings = new Map<string, Read>();
/** What a statement is and which tables it names. Worked out once for each text. */
export function reading(text: string): Read {
  let r = readings.get(text);
  if (r) return r;
  const bare = text.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, '');
  const named = [...new Set(bare.match(/\b[a-z_][a-z0-9_]*\b/g) ?? [])].filter((w) => TABLES.has(w));
  const write = /\b(INSERT\s+INTO|UPDATE\s+\w+(\s+\w+)?\s+SET|DELETE\s+FROM|TRUNCATE|ALTER|CREATE|DROP)\b/i.test(bare);
  const tables =
    write && /\b(DELETE|TRUNCATE|DROP)\b/i.test(bare)
      ? [...new Set(named.flatMap((t) => [...withFollowers(t)]))]
      : named;
  // Answers that change by themselves, or that do something by being asked.
  const moves =
    /\b(random|now|clock_timestamp|nextval|setval|gen_random_uuid)\s*\(|\bpg_\w+\s*\(|\bFOR\s+(NO\s+KEY\s+)?(UPDATE|SHARE)\b|\bCURRENT_(DATE|TIME|TIMESTAMP)\b/i.test(
      bare,
    );
  r = {
    kind: write ? 'write' : 'read',
    tables,
    keep: !write && !moves && named.length > 0 && !named.some((t) => NEVER.has(t)),
  };
  if (readings.size < 10_000) readings.set(text, r);
  return r;
}

/** Whether a word is the id of a website here (db/app.ts tells). */
let isSite: (id: string) => boolean = () => false;
export const sitesAre = (known: (id: string) => boolean): void => void (isSite = known);

/**
 * Writes so far: every one to a table, those that named no website, and those for one website (or one key of
 * `kv`).
 */
const all = new Map<string, number>();
const wide = new Map<string, number>();
const one = new Map<string, number>();
let everything = 0;
const up = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

const KV_ONE =
  /^\s*(SELECT\s[\s\S]*\bFROM\s+kv\s+WHERE\s+k\s*=\s*\?|INSERT\s+INTO\s+kv\s*\(\s*k\b|DELETE\s+FROM\s+kv\s+WHERE\s+k\s*=\s*\?)/i;
/** What a statement keeps to in a table: the websites it names, or the one key of `kv`. Null: anything in it. */
function within(text: string, table: string, params: readonly unknown[]): string[] | null {
  if (table === 'kv')
    return KV_ONE.test(text) &&
      !/\bOR\b/i.test(text) &&
      (/^\s*INSERT/i.test(text) ? params.length <= 3 : params.length === 1)
      ? [String(params[0])]
      : null;
  if (!OF_A_SITE.has(table) || !/\bsite_id\b/.test(text)) return null;
  const sites = [...new Set(params.filter((p): p is string => typeof p === 'string' && isSite(p)))];
  return sites.length ? sites : null;
}

/**
 * A write touched these. Called before it leaves and again once it is done, so nothing read in between is
 * kept.
 */
export function wrote(text: string, params: readonly unknown[]): void {
  const r = reading(text);
  if (r.kind !== 'write') return;
  // Nothing of ours is named: it can only be guessed at.
  if (!r.tables.length) return wroteAll();
  for (const t of r.tables) {
    up(all, t);
    const only = within(text, t, params);
    if (only) for (const id of only) up(one, `${t}|${id}`);
    else up(wide, t);
  }
}
export function wroteAll(): void {
  everything++;
}

/** Where the tables of a question stand now. The same again means that nothing it read has changed. */
function stand(text: string, r: Read, params: readonly unknown[]): string {
  let s = `${everything}`;
  for (const t of r.tables) {
    const only = within(text, t, params);
    s += only
      ? `,${wide.get(t) ?? 0}${only.map((id) => `:${one.get(`${t}|${id}`) ?? 0}`).join('')}`
      : `,${all.get(t) ?? 0}`;
  }
  return s;
}

const DAY = 86_400_000;
/** Read off a clock, not chosen: a moment of the last 400 days with odd milliseconds. */
const offClock = (p: unknown, now: number): p is number =>
  typeof p === 'number' && p > now - 400 * DAY && p <= now + 1_000 && p % 1_000 !== 0;

interface Kept {
  rows: unknown[];
  at: number;
  stand: string;
  size: number;
  /** for how long it may be given */
  for: number;
}
const kept = new Map<string, Kept>();
const going = new Map<string, { stand: string; rows: Promise<unknown[]> }>();
let size = 0;
const told = { near: 0, far: 0 };

const weigh = (rows: unknown[]): number => {
  let n = 64;
  for (const row of rows)
    for (const v of Object.values(row as object))
      n += typeof v === 'string' ? v.length * 2 + 24 : v && typeof v === 'object' ? 400 : 24;
  return n;
};
/** A copy for each: what one caller does to its rows must not change what the next is given. */
const copy = (rows: unknown[]): unknown[] =>
  rows.map((r) =>
    Object.values(r as object).some((v) => v && typeof v === 'object') ? structuredClone(r) : { ...(r as object) },
  );

const drop = (key: string) => {
  const k = kept.get(key);
  if (k) size -= k.size;
  kept.delete(key);
};
function keep(key: string, rows: unknown[], stood: string, now: number, long: number): void {
  drop(key);
  const weight = weigh(rows) + key.length * 2;
  if (weight > MOST_OF_ONE) return;
  kept.set(key, { rows, at: now, stand: stood, size: weight, for: long });
  size += weight;
  for (const oldest of kept.keys()) {
    if (size <= ROOM) break;
    drop(oldest);
  }
}

/**
 * The rows of a question: from beside the server when nothing it reads has changed, else from the database.
 * `fetch` crosses the ocean. `behind` runs what nobody waits for.
 */
export async function near(
  text: string,
  params: readonly unknown[],
  fetch: () => Promise<unknown[]>,
  behind: (work: () => Promise<unknown>) => void,
  now = Date.now(),
): Promise<unknown[]> {
  if (!ROOM) return fetch();
  const r = reading(text);
  if (!r.keep) return fetch();
  const moving = params.some((p) => offClock(p, now)) && !r.tables.some((t) => TO_THE_MS.has(t));
  const key = `${text}\u0000${JSON.stringify(moving ? params.map((p) => (offClock(p, now) ? `~${Math.round((now - p) / 60_000)}` : p)) : params)}`;
  const stood = stand(text, r, params);
  const ask = (): Promise<unknown[]> => {
    const same = going.get(key);
    if (same?.stand === stood) return same.rows;
    const rows = fetch().then((got) => {
      if (stand(text, r, params) === stood) keep(key, got, stood, Date.now(), moving ? NOW_MS : KEEP_MS);
      return got;
    });
    going.set(key, { stand: stood, rows });
    const done = () => void (going.get(key)?.rows === rows && going.delete(key));
    rows.then(done, done);
    return rows;
  };
  const has = kept.get(key);
  if (has && has.stand === stood && now - has.at < has.for) {
    told.near++;
    // The newest stays longest.
    kept.delete(key);
    kept.set(key, has);
    if (now - has.at >= FRESH_MS) behind(ask);
    return copy(has.rows);
  }
  told.far++;
  return copy(await ask());
}

export const nearSummary = () => ({ kept: kept.size, mb: Math.round(size / 1e5) / 10, near: told.near, far: told.far });
export function forgetNear(): void {
  kept.clear();
  going.clear();
  size = 0;
}
