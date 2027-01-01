import { S3Client } from 'bun';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../config';
import { db, kvGet, kvSet } from '../db/app';
import { command, query } from '../db/clickhouse';
import { MIGRATIONS } from '../db/schema';
import { orElse } from '../lib/fellback';
import { removeOldCopies } from './bucket-copies';

const DIR = resolve(config.dataDir, 'backups');
const KEEP = 7;
const DAY = 86_400_000;
const PAGE = 5000;
const SKIP = new Set(['schema_migrations', 'icons']);

const stamp = (d: Date) => d.toISOString().slice(0, 16).replace(/-/g, '').replace('T', '-').replace(':', '');
const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

export interface Bucket {
  client: S3Client;
  base: string;
  prefix: string;
  origin: string;
  name: string;
  region: string;
  key: string;
  secret: string;
}

function bucketRegion(host: string): string {
  if (/^s3\.amazonaws\.com$/i.test(host)) return 'us-east-1';
  const m = /^s3[.-]([a-z0-9-]{2,40})\.(?:amazonaws\.com|backblazeb2\.com|wasabisys\.com)$/i.exec(host);
  return m ? m[1]!.toLowerCase() : 'auto';
}

export function openBucket(url: string, key: string, secret: string): Bucket {
  const u = new URL(url);
  const [name, ...rest] = u.pathname.split('/').filter(Boolean);
  if (!name) throw new Error('The bucket address needs the bucket name: https://<host>/<bucket>/<folder>');
  const prefix = rest.join('/');
  const region = bucketRegion(u.hostname);
  return {
    client: new S3Client({ accessKeyId: key, secretAccessKey: secret, endpoint: u.origin, bucket: name, region }),
    base: `${u.origin}/${name}${prefix ? '/' + prefix : ''}`,
    prefix: prefix ? prefix + '/' : '',
    origin: u.origin,
    name,
    region,
    key,
    secret,
  };
}

function bucket(): Bucket | null {
  const { s3Url, s3Key, s3Secret } = config.backup;
  if (!s3Url || !s3Key || !s3Secret) return null;
  return openBucket(s3Url, s3Key, s3Secret);
}

function keepNewest(dir: string, pattern: RegExp, keep: number): void {
  if (!existsSync(dir)) return;
  const old = readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(resolve(dir, f), { force: true, recursive: true });
}

async function publicTables(): Promise<string[]> {
  const rows = await db.all<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  const present = rows.map((r) => r.name).filter((t) => !SKIP.has(t));
  const created = [
    ...MIGRATIONS.map((m) => m.sql)
      .join('\n')
      .matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"?(\w+)"?/g),
  ].map((m) => m[1]!);
  return [...created.filter((t) => present.includes(t)), ...present.filter((t) => !created.includes(t)).sort()];
}

async function columnsOf(table: string): Promise<string[]> {
  const rows = await db.all<{ name: string }>(
    "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position",
    table,
  );
  return rows.map((r) => r.name);
}

const encode = (v: unknown): unknown => (v instanceof Uint8Array ? { $bytes: Buffer.from(v).toString('base64') } : v);
const decode = (v: unknown): unknown =>
  v && typeof v === 'object' && '$bytes' in v ? Buffer.from(String((v as { $bytes: string }).$bytes), 'base64') : v;

export async function dumpAppDb(): Promise<{ data: Uint8Array; tables: number; rows: number }> {
  const lines: string[] = [];
  let tables = 0;
  let rows = 0;
  await db.tx(async () => {
    await db.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    for (const table of await publicTables()) {
      const columns = await columnsOf(table);
      lines.push(JSON.stringify({ table, columns }));
      tables++;
      for (let offset = 0; ; offset += PAGE) {
        const page = await db.all<Record<string, unknown>>(
          `SELECT * FROM ${ident(table)} ORDER BY ctid LIMIT ${PAGE} OFFSET ${offset}`,
        );
        for (const r of page) lines.push(JSON.stringify(columns.map((c) => encode(r[c]))));
        rows += page.length;
        if (page.length < PAGE) break;
      }
    }
  });
  return { data: Bun.gzipSync(new TextEncoder().encode(lines.join('\n') + '\n')), tables, rows };
}

export async function restoreAppDb(
  data: Uint8Array,
  opts: { replace?: boolean } = {},
): Promise<{ tables: number; rows: number }> {
  const text = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(data)));
  let tables = 0;
  let rows = 0;
  await db.tx(async () => {
    const present = await publicTables();
    if (opts.replace) {
      if (present.length) await db.exec(`TRUNCATE ${present.map(ident).join(', ')} CASCADE`);
    } else if (await db.get('SELECT 1 FROM users LIMIT 1')) {
      throw new Error(
        'This database already has accounts. Restore into an empty one, or pass --replace to overwrite it.',
      );
    }
    let table = '';
    let keep: number[] = [];
    let columns: string[] = [];
    let batch: unknown[][] = [];
    const flush = async () => {
      if (!batch.length || !columns.length) return void (batch = []);
      const marks = `(${columns.map(() => '?').join(', ')})`;
      await db.run(
        `INSERT INTO ${ident(table)} (${columns.map(ident).join(', ')}) OVERRIDING SYSTEM VALUE VALUES ${batch.map(() => marks).join(', ')}`,
        ...batch.flat(),
      );
      rows += batch.length;
      batch = [];
    };
    for (const line of text.split('\n')) {
      if (!line) continue;
      const v = JSON.parse(line) as unknown[] | { table: string; columns: string[] };
      if (!Array.isArray(v)) {
        await flush();
        table = v.table;
        const here = present.includes(table) ? new Set(await columnsOf(table)) : new Set<string>();
        keep = v.columns.flatMap((c, i) => (here.has(c) ? [i] : []));
        columns = keep.map((i) => v.columns[i]!);
        if (columns.length) tables++;
        continue;
      }
      batch.push(keep.map((i) => decode(v[i])));
      if (batch.length >= 500) await flush();
    }
    await flush();
    const ids = await db.all<{ t: string; c: string }>(
      "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND is_identity = 'YES'",
    );
    for (const { t, c } of ids)
      await db.get(
        `SELECT setval(pg_get_serial_sequence(?, ?), coalesce((SELECT max(${ident(c)}) FROM ${ident(t)}), 0) + 1, false)`,
        ident(t),
        c,
      );
  });
  return { tables, rows };
}

interface BackupResult {
  at: string;
  file: string;
  tables: number;
  rows: number;
  uploaded: boolean;
  clickhouse: string;
  removed?: number;
  removeError?: string;
}

async function runBackup(
  opts: { now?: Date; localAnalytics?: boolean; removeOld?: (b: Bucket) => Promise<number> } = {},
): Promise<BackupResult> {
  const now = opts.now ?? new Date();
  const s = stamp(now);
  mkdirSync(DIR, { recursive: true });
  const dump = await dumpAppDb();
  const file = resolve(DIR, `app-${s}.jsonl.gz`);
  await Bun.write(file, dump.data);
  keepNewest(DIR, /^app-\d{8}-\d{4}\.(sqlite|jsonl\.gz)$/, KEEP);

  const b = bucket();
  let uploaded = false;
  if (b) {
    await b.client.write(`${b.prefix}app/app-${s}.jsonl.gz`, dump.data);
    uploaded = true;
  }

  let clickhouse: string;
  if (b) {
    const url = `${b.base}/clickhouse/${s}/`;
    await command(
      `BACKUP DATABASE ${config.clickhouseDb} TO S3(${lit(url)}, ${lit(config.backup.s3Key)}, ${lit(config.backup.s3Secret)}) ASYNC`,
    );
    clickhouse = url;
  } else if (!opts.localAnalytics) {
    clickhouse = 'skipped: set BACKUP_S3_URL to back analytics up every day';
  } else {
    const [disk] = await query<{ n: number }>(`SELECT count() AS n FROM system.disks WHERE name = 'backups'`);
    if (disk?.n) {
      const name = `ranktape-${s}.zip`;
      await command(`BACKUP DATABASE ${config.clickhouseDb} TO Disk('backups', ${lit(name)}) ASYNC`);
      clickhouse = `ClickHouse "backups" disk: ${name}`;
    } else {
      clickhouse = 'skipped: ClickHouse has no "backups" disk (deploy/clickhouse/ranktape.xml adds one)';
    }
  }
  const result: BackupResult = {
    at: now.toISOString(),
    file,
    tables: dump.tables,
    rows: dump.rows,
    uploaded,
    clickhouse,
  };
  if (b) {
    try {
      result.removed = await (opts.removeOld ?? removeOldCopies)(b);
    } catch (e) {
      result.removeError = String((e as Error).message || e).slice(0, 200);
    }
  }
  await kvSet('backup:last', result);
  return result;
}

async function clickhouseBackups(limit = 5) {
  return query<{
    name: string;
    status: string;
    error: string;
    start_time: string;
    end_time: string;
    total_size: number;
  }>(
    `SELECT name, toString(status) AS status, error, toString(start_time) AS start_time, toString(end_time) AS end_time, total_size
     FROM system.backups ORDER BY start_time DESC LIMIT {limit:UInt32}`,
    { limit },
  );
}

interface BackupsSeen {
  lastAt: number | null;
  uploaded: boolean;
  analytics: 'done' | 'making' | 'failed' | null;
  removeError: string | null;
}

async function backupsSeen(): Promise<BackupsSeen> {
  const last = await kvGet<BackupResult>('backup:last');
  let analytics: BackupsSeen['analytics'] = null;
  if (last?.clickhouse?.startsWith('http')) {
    const [row] = await clickhouseBackups(1).catch(orElse([], '[backup] the visit backups', 'this server'));
    if (row)
      analytics = /CREATED|COMPLETED/i.test(row.status) ? 'done' : /FAIL|ERROR/i.test(row.status) ? 'failed' : 'making';
  }
  return {
    lastAt: last ? Date.parse(last.at) || null : null,
    uploaded: Boolean(last?.uploaded),
    analytics,
    removeError: last?.removeError || null,
  };
}

export interface Copies {
  on: boolean;
  hoursAgo: number | null;
  away: boolean;
  visits: BackupsSeen['analytics'];
}

const LOOK_EVERY = 5 * 60_000;
let copies: BackupsSeen | null = null;

export const copiesNow = (now = Date.now()): Copies | null =>
  copies && {
    on: Boolean(config.backup.s3Url),
    hoursAgo: copies.lastAt === null ? null : Math.max(0, Math.floor((now - copies.lastAt) / 3_600_000)),
    away: copies.uploaded,
    visits: copies.analytics,
  };

export async function readCopies(): Promise<void> {
  copies = await backupsSeen();
}

export function startCopies(): () => void {
  const look = () =>
    void readCopies().catch((e) =>
      console.error('[backup] could not read when the last copy was made:', (e as Error).message),
    );
  look();
  const timer = setInterval(look, LOOK_EVERY);
  return () => clearInterval(timer);
}

export const copyIsDue = (
  last: { at: string; uploaded?: boolean } | null,
  hasBucket: boolean,
  now = Date.now(),
): boolean => !last || now - Date.parse(last.at) >= DAY - 30 * 60_000 || (hasBucket && !last.uploaded);

export function startBackupLoop(): () => void {
  if (!config.isProd && !config.backup.s3Url) return () => {};
  const tick = () => void due().catch((e) => console.error('[backup] check failed:', (e as Error).message));
  const due = async () => {
    if (!copyIsDue(await kvGet<BackupResult>('backup:last'), Boolean(bucket()))) return;
    runBackup()
      .then((r) =>
        console.log(
          `[backup] app database saved${r.uploaded ? ' and uploaded' : ''}; analytics: ${r.clickhouse}` +
            (r.removeError
              ? `; old copies stay for now: ${r.removeError}`
              : r.removed
                ? `; ${r.removed} files of old copies removed`
                : ''),
        ),
      )
      .catch((e) => console.error('[backup] failed:', (e as Error).message));
  };
  const first = setTimeout(tick, 10 * 60_000);
  const timer = setInterval(tick, 30 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
