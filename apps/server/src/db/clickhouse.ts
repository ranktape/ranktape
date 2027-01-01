import { randomUUID } from 'node:crypto';
import { createClient, type ClickHouseSettings } from '@clickhouse/client';
import { join } from 'node:path';
import { config } from '../config';
import { Spool } from './spool';
import { addRead } from './cost';
import { laneNow, makeLine } from './line';
import { hourOf, ledger as visitLedger, type Balance, type Ledger, type LedgerRow } from '../ingest/ledger';
import type { ArrivalRow } from '../ingest/arrivals';
import { orElse } from '../lib/fellback';

const SETTINGS = {
  output_format_json_quote_64bit_integers: 0,
  date_time_input_format: 'best_effort',
  prefer_column_name_to_alias: 1,
  max_bytes_before_external_group_by: '1000000000',
  max_bytes_before_external_sort: '1000000000',
  log_queries_min_type: 'EXCEPTION_BEFORE_START',
} as const;

export const ch = createClient({
  url: config.clickhouseUrl,
  username: config.clickhouseUser,
  password: config.clickhousePassword,
  max_open_connections: 40,
  clickhouse_settings: SETTINGS,
});

const chSave = createClient({
  url: config.clickhouseUrl,
  username: config.clickhouseUser,
  password: config.clickhousePassword,
  max_open_connections: 4,
  clickhouse_settings: SETTINGS,
});

const DB = config.clickhouseDb;
const REPEAT_PROOF = [
  'events',
  'signals',
  'bot_hits',
  'link_clicks',
  'clicks',
  'recordings',
  'ingest_ledger',
  'arrivals',
  'set_aside',
  'waiting',
];

export const SCHEMA = [
  `CREATE DATABASE IF NOT EXISTS ${DB}`,
  `CREATE TABLE IF NOT EXISTS ${DB}.events (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    type LowCardinality(String),
    name LowCardinality(String),
    visitor_id String,
    session_id String,
    pageview_id String,
    hostname LowCardinality(String),
    path String,
    entry_path String,
    channel LowCardinality(String),
    source LowCardinality(String),
    ai_engine LowCardinality(String),
    referrer_host LowCardinality(String),
    referrer_path String,
    utm_source LowCardinality(String),
    utm_medium LowCardinality(String),
    utm_campaign String,
    utm_term String,
    utm_content String,
    country LowCardinality(String),
    region LowCardinality(String),
    city String,
    device LowCardinality(String),
    browser LowCardinality(String),
    os LowCardinality(String),
    screen_w UInt16,
    props Map(String, String),
    revenue Float64,
    currency LowCardinality(String),
    engaged_ms UInt32,
    scroll_pct UInt8,
    rage_clicks UInt16,
    dead_clicks UInt16,
    hesitations UInt16,
    tab_aways UInt16,
    copies UInt16,
    errors UInt16,
    exit_intent UInt8,
    lcp_ms UInt32,
    cls Float32,
    inp_ms UInt32
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, toDate(ts), session_id, ts)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.signals (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    session_id String,
    visitor_id String,
    pageview_id String,
    path String,
    kind LowCardinality(String),
    selector String,
    label String,
    value Float32
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, kind, toDate(ts))`,
  `CREATE TABLE IF NOT EXISTS ${DB}.bot_hits (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    bot LowCardinality(String),
    org LowCardinality(String),
    category LowCardinality(String),
    purpose LowCardinality(String),
    path String,
    status UInt16,
    verified UInt8
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, toDate(ts), org)`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS lat Float32 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS lon Float32 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS link_id LowCardinality(String) DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS click_id String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS user_id String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS via LowCardinality(String) DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_visitor visitor_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_pageview pageview_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_user user_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_link link_id TYPE set(100) GRANULARITY 4`,
  `ALTER TABLE ${DB}.signals ADD INDEX IF NOT EXISTS idx_session session_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_path path TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_source source TYPE bloom_filter GRANULARITY 4`,
  `CREATE TABLE IF NOT EXISTS ${DB}.link_clicks (
    site_id LowCardinality(String),
    link_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    click_id String,
    visitor_hash String,
    country LowCardinality(String),
    region LowCardinality(String),
    city String,
    lat Float32,
    lon Float32,
    device LowCardinality(String),
    browser LowCardinality(String),
    os LowCardinality(String),
    referrer_host LowCardinality(String),
    bot UInt8,
    bot_name LowCardinality(String),
    qr UInt8,
    variant LowCardinality(String)
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, link_id, ts)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.clicks (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    session_id String,
    visitor_id String,
    pageview_id String,
    path String,
    kind LowCardinality(String),
    selector String,
    label String,
    interactive UInt8,
    ex UInt16,
    ey UInt16,
    px UInt16,
    py UInt16,
    device LowCardinality(String),
    country LowCardinality(String),
    source LowCardinality(String),
    channel LowCardinality(String)
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, path, toDate(ts), selector)
  TTL toDateTime(ts) + INTERVAL 180 DAY`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS lang LowCardinality(String) DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS ${DB}.gsc (
    site_id LowCardinality(String),
    date Date,
    query String,
    page String,
    country LowCardinality(String),
    device LowCardinality(String),
    clicks UInt32,
    impressions UInt32,
    position Float32
  ) ENGINE = ReplacingMergeTree
  PARTITION BY toYYYYMM(date)
  ORDER BY (site_id, date, query, page, country, device)`,
  `ALTER TABLE ${DB}.bot_hits ADD COLUMN IF NOT EXISTS via LowCardinality(String) DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS eid String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_eid eid TYPE bloom_filter GRANULARITY 4`,
  `CREATE TABLE IF NOT EXISTS ${DB}.outside (
    site_id LowCardinality(String),
    provider LowCardinality(String),
    date Date,
    dim LowCardinality(String),
    key String,
    visits UInt32 DEFAULT 0,
    people UInt32 DEFAULT 0,
    views UInt32 DEFAULT 0,
    sales UInt32 DEFAULT 0,
    revenue Float64 DEFAULT 0,
    spend Float64 DEFAULT 0,
    read_at DateTime DEFAULT now()
  ) ENGINE = ReplacingMergeTree(read_at)
  PARTITION BY toYYYYMM(date)
  ORDER BY (site_id, provider, date, dim, key)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.gsc_ai (
    site_id LowCardinality(String),
    date Date,
    page String,
    clicks UInt32,
    impressions UInt32,
    read_at DateTime DEFAULT now()
  ) ENGINE = ReplacingMergeTree(read_at)
  PARTITION BY toYYYYMM(date)
  ORDER BY (site_id, date, page)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.gsc_ai_places (
    site_id LowCardinality(String),
    date Date,
    place LowCardinality(String),
    page String,
    clicks UInt32,
    impressions UInt32,
    read_at DateTime DEFAULT now()
  ) ENGINE = ReplacingMergeTree(read_at)
  PARTITION BY toYYYYMM(date)
  ORDER BY (site_id, place, date, page)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.page_facts (
    site_id LowCardinality(String),
    path String,
    at DateTime64(3, 'UTC'),
    words UInt32,
    runs Array(UInt32),
    links Array(String),
    about Array(String)
  ) ENGINE = ReplacingMergeTree(at)
  ORDER BY (site_id, path)
  TTL toDateTime(at) + INTERVAL 45 DAY`,
  `CREATE TABLE IF NOT EXISTS ${DB}.recordings (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    session_id String,
    visitor_id String,
    part String,
    n UInt16,
    path String,
    bytes UInt32,
    box String
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, session_id, part, n)
  TTL toDateTime(ts) + INTERVAL 30 DAY`,
  `CREATE TABLE IF NOT EXISTS ${DB}.ingest_ledger (
    site_id LowCardinality(String),
    hour DateTime('UTC'),
    kind LowCardinality(String),
    n UInt64
  ) ENGINE = SummingMergeTree(n)
  PARTITION BY toYYYYMM(hour)
  ORDER BY (site_id, hour, kind)
  TTL hour + INTERVAL 400 DAY`,
  `CREATE TABLE IF NOT EXISTS ${DB}.hit_numbers (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    load_id String,
    n UInt32
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, ts, load_id)
  TTL toDateTime(ts) + INTERVAL 35 DAY`,
  `CREATE TABLE IF NOT EXISTS ${DB}.arrivals (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    session_id String,
    visitor_id String,
    referrer String,
    page_host LowCardinality(String),
    query String,
    app LowCardinality(String),
    in_app LowCardinality(String),
    pointed String,
    reopened UInt8,
    channel LowCardinality(String),
    source LowCardinality(String),
    ai_engine LowCardinality(String),
    via LowCardinality(String),
    build LowCardinality(String)
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, ts, session_id)
  TTL toDateTime(ts) + INTERVAL 35 DAY`,
  `ALTER TABLE ${DB}.gsc ADD COLUMN IF NOT EXISTS final UInt8 DEFAULT 1`,
  `ALTER TABLE ${DB}.gsc ADD COLUMN IF NOT EXISTS read_at DateTime64(3, 'UTC') DEFAULT toDateTime64(0, 3, 'UTC')`,
  `CREATE TABLE IF NOT EXISTS ${DB}.gsc_reads (
    site_id LowCardinality(String),
    date Date,
    read_at DateTime64(3, 'UTC'),
    final UInt8,
    clicks UInt32,
    impressions UInt32
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(date)
  ORDER BY (site_id, date, read_at)
  TTL date + INTERVAL 120 DAY`,
  `ALTER TABLE ${DB}.arrivals ADD COLUMN IF NOT EXISTS sent UInt8 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS hand UInt8 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS status UInt16 DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS ${DB}.set_aside (
    site_id LowCardinality(String),
    robot String,
    from_table LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    session_id String,
    was String
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, from_table, ts, robot)`,
  `CREATE TABLE IF NOT EXISTS ${DB}.waiting (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    came DateTime64(3, 'UTC'),
    visitor_id String,
    session_id String,
    type LowCardinality(String),
    was String
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, ts, session_id)
  TTL toDateTime(ts) + INTERVAL 30 DAY`,
  `ALTER TABLE ${DB}.ingest_ledger MODIFY COLUMN n Int64`,
];

export async function migrate(): Promise<void> {
  for (const sql of SCHEMA) await ch.command({ query: sql });
  for (const t of REPEAT_PROOF) {
    try {
      await ch.command({ query: `ALTER TABLE ${DB}.${t} MODIFY SETTING non_replicated_deduplication_window = 1000` });
    } catch (e) {
      console.error(`[clickhouse] repeat-proof saves for ${t}:`, (e as Error).message);
    }
  }
}

export interface EventRow {
  site_id: string;
  eid?: string;
  ts: string;
  type: string;
  name: string;
  visitor_id: string;
  session_id: string;
  pageview_id: string;
  hostname: string;
  path: string;
  entry_path: string;
  channel: string;
  source: string;
  ai_engine: string;
  referrer_host: string;
  referrer_path: string;
  via: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  country: string;
  region: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  screen_w: number;
  props: Record<string, string>;
  revenue: number;
  currency: string;
  engaged_ms: number;
  scroll_pct: number;
  rage_clicks: number;
  dead_clicks: number;
  hesitations: number;
  tab_aways: number;
  copies: number;
  errors: number;
  exit_intent: number;
  hand?: number;
  status?: number;
  lcp_ms: number;
  cls: number;
  inp_ms: number;
  lat: number;
  lon: number;
  link_id: string;
  click_id: string;
  user_id: string;
  lang?: string;
}

export interface HitNumberRow {
  site_id: string;
  ts: string;
  load_id: string;
  n: number;
}

export interface ClickRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  pageview_id: string;
  path: string;
  kind: string;
  selector: string;
  label: string;
  interactive: number;
  ex: number;
  ey: number;
  px: number;
  py: number;
  device: string;
  country: string;
  source: string;
  channel: string;
}

interface RecordingRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  part: string;
  n: number;
  path: string;
  bytes: number;
  box: string;
}

interface LinkClickRow {
  site_id: string;
  link_id: string;
  ts: string;
  click_id: string;
  visitor_hash: string;
  country: string;
  region: string;
  city: string;
  lat: number;
  lon: number;
  device: string;
  browser: string;
  os: string;
  referrer_host: string;
  bot: number;
  bot_name: string;
  qr: number;
  variant: string;
}

export interface GscRow {
  site_id: string;
  date: string;
  query: string;
  page: string;
  country: string;
  device: string;
  clicks: number;
  impressions: number;
  position: number;
  final?: number;
  read_at?: string;
}

export interface GscReadRow {
  site_id: string;
  date: string;
  read_at: string;
  final: number;
  clicks: number;
  impressions: number;
}

export interface GscAiRow {
  site_id: string;
  date: string;
  place?: string;
  page: string;
  clicks: number;
  impressions: number;
}

export interface SignalRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  pageview_id: string;
  path: string;
  kind: string;
  selector: string;
  label: string;
  value: number;
}

export interface BotHitRow {
  site_id: string;
  ts: string;
  bot: string;
  org: string;
  category: string;
  purpose: string;
  path: string;
  status: number;
  verified: number;
}

export function chTime(d: Date | number): string {
  return new Date(d).toISOString().replace('T', ' ').replace('Z', '');
}

const FIRST_WAIT_MS = 50;
const MIN_GAP_MS = 500;
const AFTER_FAILURE_MS = 1000;

let whenSaved: (siteIds: Set<string>) => void = () => {};
export function onSaved(fn: (siteIds: Set<string>) => void): void {
  whenSaved = fn;
}

type Insert = (table: string, values: unknown[], token?: string) => Promise<unknown>;
const insertInto: Insert = (table, values, token) =>
  chSave.insert({
    table: `${DB}.${table}`,
    values,
    format: 'JSONEachRow',
    clickhouse_settings: { async_insert: 0, ...(token ? { insert_deduplication_token: token } : {}) },
  });

const spool = new Spool(join(config.dataDir, 'spool'));
const MOST_IN_MEMORY = 20_000;
const MOST_KEPT = 50_000;
type Spill = (table: string, rows: unknown[], token?: string) => Promise<void>;

const ARRIVED = '_h';

export class InsertBuffer<T extends { site_id: string }> {
  private rows: T[] = [];
  private again: { rows: T[]; token: string } | null = null;
  private sending: T[] | null = null;
  private spilling: T[] | null = null;
  private running: Promise<boolean> | null = null;
  private next: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSave = 0;
  private notBefore = 0;
  took = 0;
  failingSince = 0;
  lost = 0;
  spills = 0;
  auto = false;
  constructor(
    private table: string,
    private maxRows = 5000,
    private insert: Insert = insertInto,
    private spill: Spill = (table, rows, token) => spool.add(table, rows, token),
    readonly ledger: Ledger | null = null,
  ) {}

  push(row: T): void {
    this.ledger?.rowIn(row, Date.now());
    this.rows.push(row);
    if (this.rows.length >= this.maxRows && Date.now() >= this.notBefore) void this.flush();
    else this.saveSoon();
  }

  private saveSoon(): void {
    if (!this.auto || this.timer) return;
    const now = Date.now();
    const wait = Math.max(FIRST_WAIT_MS, this.lastSave + MIN_GAP_MS - now, this.notBefore - now);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  get size(): number {
    return this.rows.length + (this.again?.rows.length ?? 0);
  }

  *held(): Generator<T> {
    yield* this.rows;
    if (this.again) yield* this.again.rows;
    if (this.sending) yield* this.sending;
    if (this.spilling) yield* this.spilling;
  }

  get spillingNow(): boolean {
    return this.spilling !== null;
  }

  retry(): void {
    if ((this.rows.length || this.again) && Date.now() >= this.notBefore) void this.flush();
  }

  stop(): void {
    this.auto = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  flush(): Promise<boolean> {
    if (this.next) return this.next;
    if (!this.running) return this.start();
    this.next = this.running.then(() => {
      this.next = null;
      return this.start();
    });
    return this.next;
  }

  private start(): Promise<boolean> {
    const round = this.round().finally(() => {
      this.running = null;
    });
    this.running = round;
    return round;
  }

  private async round(): Promise<boolean> {
    if (this.again) {
      const { rows, token } = this.again;
      this.again = null;
      if (!(await this.save(rows, token))) return false;
    }
    if (!this.rows.length) return true;
    const batch = this.rows;
    this.rows = [];
    return this.save(batch, randomUUID());
  }

  private async save(batch: T[], token: string): Promise<boolean> {
    const started = Date.now();
    this.lastSave = started;
    this.sending = batch;
    try {
      await this.insert(this.table, batch, token);
    } catch (err) {
      console.error(
        `[clickhouse] insert into ${this.table} failed (${batch.length} rows):`,
        (err as Error)?.message ?? err,
      );
      this.sending = null;
      this.again = { rows: batch, token };
      this.failingSince ||= started;
      this.notBefore = Date.now() + AFTER_FAILURE_MS;
      if (this.size > MOST_IN_MEMORY) await this.toDisk();
      return false;
    }
    this.sending = null;
    this.ledger?.saved(batch);
    this.failingSince = 0;
    this.took = Date.now() - started;
    if (this.table === 'waiting') return true;
    try {
      whenSaved(new Set(batch.map((r) => r.site_id)));
    } catch (err) {
      console.error('[clickhouse] after saving:', (err as Error).message);
    }
    return true;
  }

  private forDisk(rows: T[]): unknown[] {
    const l = this.ledger;
    return l ? rows.map((r) => ({ ...r, [ARRIVED]: l.hourOfRow(r) })) : rows;
  }

  private async onDisk(rows: T[], token: string | undefined, giveBack: () => void): Promise<boolean> {
    this.spills++;
    this.spilling = rows;
    let kept = true;
    try {
      await this.spill(this.table, this.forDisk(rows), token);
    } catch (err) {
      kept = false;
      console.error(
        `[spool] could not keep ${rows.length} rows for ${this.table} on the disk:`,
        (err as Error).message,
      );
    }
    this.spilling = null;
    if (kept) this.ledger?.written(rows);
    else giveBack();
    return kept;
  }

  private async toDisk(): Promise<void> {
    const again = this.again;
    if (again) {
      this.again = null;
      if (!(await this.onDisk(again.rows, again.token, () => (this.again = again)))) return this.trim();
    }
    const waiting = this.rows;
    this.rows = [];
    if (!waiting.length) return;
    if (!(await this.onDisk(waiting, undefined, () => (this.rows = waiting.concat(this.rows))))) this.trim();
  }

  private trim(): void {
    const room = Math.max(0, MOST_KEPT - (this.again?.rows.length ?? 0));
    const drop = Math.max(0, this.rows.length - room);
    if (!drop) return;
    const gone = this.rows.slice(0, drop);
    this.rows = this.rows.slice(drop);
    this.lost += drop;
    this.ledger?.lost(gone);
    console.error(
      `[spool] LOST ${drop} rows for ${this.table}: the database and the disk are both failing (see "Visits lost" in docs/runbook.md)`,
    );
  }

  async spillAll(): Promise<void> {
    while (this.next ?? this.running) await (this.next ?? this.running);
    if (this.size) await this.toDisk();
  }
}

export const eventBuffer = new InsertBuffer<EventRow>(
  'events',
  5000,
  insertInto,
  (table, rows, token) => spool.add(table, rows, token),
  visitLedger,
);
export const signalBuffer = new InsertBuffer<SignalRow>('signals');
export const botBuffer = new InsertBuffer<BotHitRow>('bot_hits');
export const linkClickBuffer = new InsertBuffer<LinkClickRow>('link_clicks');
export const clickBuffer = new InsertBuffer<ClickRow>('clicks');
export const hitNumberBuffer = new InsertBuffer<HitNumberRow>('hit_numbers');
export const arrivalBuffer = new InsertBuffer<ArrivalRow>('arrivals');
export const recordingBuffer = new InsertBuffer<RecordingRow>('recordings', 16);
const ledgerBuffer = new InsertBuffer<LedgerRow>('ingest_ledger');
interface WaitingRow {
  site_id: string;
  ts: string;
  came: string;
  visitor_id: string;
  session_id: string;
  type: string;
  was: string;
}
const waitingBuffer = new InsertBuffer<WaitingRow>('waiting');
const buffers = [
  eventBuffer,
  signalBuffer,
  botBuffer,
  linkClickBuffer,
  clickBuffer,
  hitNumberBuffer,
  arrivalBuffer,
  recordingBuffer,
  ledgerBuffer,
  waitingBuffer,
];

let unreadable = 0;
spool.onUnreadable = (table, n) => {
  unreadable += n;
  if (table === 'events') visitLedger.unreadable(n, Date.now());
};

export async function eventsAreSaved(): Promise<boolean> {
  return (await eventBuffer.flush()) && !(await spool.waiting());
}

function arrivedOf(row: unknown): number | undefined {
  const r = row as Record<string, unknown>;
  if (!(ARRIVED in r)) return undefined;
  const h = r[ARRIVED];
  delete r[ARRIVED];
  return typeof h === 'number' && Number.isFinite(h) ? h : undefined;
}

export function deliverFromDisk(
  insert: Insert,
  ledger: Ledger,
): (table: string, rows: unknown[], token?: string) => Promise<void> {
  return async (table, rows, token) => {
    const hours = rows.map(arrivedOf);
    await insert(table, rows, token);
    if (table === 'events') ledger.fromDisk(rows as Array<{ site_id: string }>, hours, Date.now());
    try {
      whenSaved(new Set((rows as Array<{ site_id: string }>).map((r) => r.site_id)));
    } catch (err) {
      console.error('[clickhouse] after saving:', (err as Error).message);
    }
  };
}

let sending: Promise<void> | null = null;
function sendWaitingRows(): Promise<void> {
  if (sending) return sending;
  const now = spool
    .send(deliverFromDisk(insertInto, visitLedger))
    .catch((err) => console.error('[spool] could not hand rows over, will try again:', (err as Error).message))
    .finally(() => {
      sending = null;
    });
  sending = now;
  return now;
}

export async function checkDiskOf(
  disk: Spool,
  buffer: InsertBuffer<{ site_id: string }>,
  ledger: Ledger,
  send: () => Promise<void>,
): Promise<number> {
  const spills = buffer.spills;
  if (await disk.waiting()) {
    await send();
    return 0;
  }
  if (spills !== buffer.spills || buffer.spillingNow) return 0;
  return ledger.diskEmpty();
}

async function checkDisk(): Promise<void> {
  const gone = await checkDiskOf(spool, eventBuffer, visitLedger, sendWaitingRows);
  if (gone)
    console.error(
      `[ledger] ${gone} visits the disk said it kept are not on it (see "Visits don't add up" in docs/runbook.md)`,
    );
}

function saveLedger(now = Date.now()): void {
  for (const row of visitLedger.drain()) ledgerBuffer.push(row);
  visitLedger.prune(eventBuffer.held(), now);
}

export function startFlushing(): () => Promise<void> {
  for (const b of buffers) b.auto = true;
  let seconds = 0;
  let hour = hourOf(Date.now());
  const timer = setInterval(() => {
    for (const b of buffers) b.retry();
    if (++seconds % 30 === 0)
      void checkDisk().catch(orElse(undefined, '[spool] looking at the disk', 'the visits database'));
    if (hourOf(Date.now()) !== hour) {
      hour = hourOf(Date.now());
      saveLedger();
    }
  }, 1000);
  return async () => {
    clearInterval(timer);
    const visits = buffers.filter((b) => b !== ledgerBuffer);
    for (const b of buffers) b.stop();
    await Promise.all(visits.map((b) => b.flush()));
    await Promise.all(visits.map((b) => b.spillAll()));
    saveLedger();
    await ledgerBuffer.flush();
    await ledgerBuffer.spillAll();
  };
}

export function lastSaveMs(): number {
  return Math.max(...buffers.map((b) => b.took));
}

export function savesStuckMs(now = Date.now()): number {
  return Math.max(0, ...buffers.map((b) => (b.failingSince ? now - b.failingSince : 0)));
}

export function pendingRows(): number {
  return buffers.reduce((n, b) => n + b.size, 0);
}

export function lostRows(): number {
  return buffers.reduce((n, b) => n + b.lost, 0) + unreadable;
}

let balanceCache: { at: number; value: Balance } | null = null;
export function visitBalance(now = Date.now()): Balance {
  if (!balanceCache || now - balanceCache.at >= 5_000)
    balanceCache = { at: now, value: visitLedger.balance(eventBuffer.held()) };
  return balanceCache.value;
}

const SQL_MISTAKES = new Set([
  '10',
  '16',
  '36',
  '42',
  '43',
  '44',
  '46',
  '47',
  '48',
  '53',
  '60',
  '62',
  '81',
  '170',
  '215',
]);
let mistakes = 0;
export const sqlMistakes = (): number => mistakes;

export const reads = makeLine(config.clickhouseReadsAtOnce, undefined, undefined, config.clickhouseReadsPerSite);

const LIMITS = {
  now: { max_execution_time: 28, cancel_http_readonly_queries_on_client_close: 1 },
  soon: { max_execution_time: 28, cancel_http_readonly_queries_on_client_close: 1 },
  later: { max_execution_time: 300, cancel_http_readonly_queries_on_client_close: 1 },
} as const;

export async function query<T>(
  sql: string,
  params: Record<string, unknown> = {},
  { inLine = true } = {},
): Promise<T[]> {
  const ask = async () => {
    const rs = await ch.query({
      query: sql,
      query_params: params,
      format: 'JSONEachRow',
      clickhouse_settings: LIMITS[laneNow()],
    });
    addRead(rs.response_headers);
    return (await rs.json()) as T[];
  };
  try {
    return await (inLine ? reads.turn(ask) : ask());
  } catch (e) {
    if (SQL_MISTAKES.has(String((e as { code?: unknown }).code))) {
      mistakes++;
      console.error('[query] a query that can never work:', (e as Error).message.slice(0, 500));
    }
    throw e;
  }
}

export async function insertRows<T>(
  table: string,
  values: T[],
  token?: string,
  settings: ClickHouseSettings = {},
): Promise<void> {
  for (let i = 0; i < values.length; i += 20_000) {
    await ch.insert({
      table,
      values: values.slice(i, i + 20_000),
      format: 'JSONEachRow',
      clickhouse_settings: { ...settings, ...(token ? { insert_deduplication_token: `${token}:${i}` } : {}) },
    });
  }
}

export async function command(sql: string, params: Record<string, unknown> = {}): Promise<void> {
  const run = () => changes.run(sql, params);
  const table = changedTable(sql);
  await (table ? inTurn(table, run) : run());
}

export const changes = {
  run: async (sql: string, params: Record<string, unknown>): Promise<void> => {
    await ch.command({ query: sql, query_params: params });
  },
};

export function changedTable(sql: string): string | null {
  const del = /^\s*DELETE\s+FROM\s+([\w.]+)/i.exec(sql);
  if (del) return del[1]!;
  const alter = /^\s*ALTER\s+TABLE\s+([\w.]+)\s+(?:ON\s+CLUSTER\s+\S+\s+)?(DELETE|UPDATE)\b/i.exec(sql);
  return alter ? alter[1]! : null;
}

const turns = new Map<string, Promise<unknown>>();
export async function inTurn<T>(table: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(table) ?? Promise.resolve()).then(work, work);
  turns.set(table, mine);
  try {
    return await mine;
  } finally {
    if (turns.get(table) === mine) turns.delete(table);
  }
}

export interface OutsideRow {
  site_id: string;
  provider: string;
  date: string;
  dim: string;
  key: string;
  visits?: number;
  people?: number;
  views?: number;
  sales?: number;
  revenue?: number;
  spend?: number;
}

export const OUTSIDE = `${DB}.outside`;
export const EVENTS = `${DB}.events`;
export const SIGNALS = `${DB}.signals`;
export const BOT_HITS = `${DB}.bot_hits`;
export const CLICKS = `${DB}.clicks`;
export const LINK_CLICKS = `${DB}.link_clicks`;
export const GSC = `${DB}.gsc`;
export const GSC_AI = `${DB}.gsc_ai`;
export const GSC_AI_PLACES = `${DB}.gsc_ai_places`;
export const GSC_READS = `${DB}.gsc_reads`;
export const PAGE_FACTS = `${DB}.page_facts`;
export const HIT_NUMBERS = `${DB}.hit_numbers`;
export const ARRIVALS = `${DB}.arrivals`;
export const RECORDINGS = `${DB}.recordings`;
export const INGEST_LEDGER = `${DB}.ingest_ledger`;
export const SET_ASIDE = `${DB}.set_aside`;
export const WAITING = `${DB}.waiting`;
