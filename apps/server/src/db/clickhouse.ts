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
  // Lets us write `sum(revenue) AS revenue` safely. Rule that follows from it: never reference (or ORDER BY)
  // an alias that has the same name as a table column.
  prefer_column_name_to_alias: 1,
  // A very big site's journeys or sessions finish using disk for the overflow instead of failing on memory,
  // and never squeeze everyone else's reports out of it.
  max_bytes_before_external_group_by: '1000000000',
  max_bytes_before_external_sort: '1000000000',
  // ClickHouse writes every query into its own log. Only queries that fail are kept now.
  log_queries_min_type: 'EXCEPTION_BEFORE_START',
} as const;

/**
 * Reports and background work. Enough connections for thousands of customers' dashboards at once (the
 * library's default is 10 for everyone together).
 */
export const ch = createClient({
  url: config.clickhouseUrl,
  username: config.clickhouseUser,
  password: config.clickhousePassword,
  max_open_connections: 40,
  clickhouse_settings: SETTINGS,
});

/**
 * Saving visits has its own connections, so a rush of dashboards can never hold up a visit reaching the
 * reports.
 */
const chSave = createClient({
  url: config.clickhouseUrl,
  username: config.clickhouseUser,
  password: config.clickhousePassword,
  max_open_connections: 4,
  clickhouse_settings: SETTINGS,
});

const DB = config.clickhouseDb;
/** Tables visits and their details are saved into, a batch at a time. */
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
];

/**
 * Every table and column, in the order they were added (seen.test.ts reads it to keep "What we can see"
 * true).
 */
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
  // v0.3: globe coordinates, tracked links, identified users
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS lat Float32 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS lon Float32 DEFAULT 0`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS link_id LowCardinality(String) DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS click_id String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS user_id String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS via LowCardinality(String) DEFAULT ''`,
  // Fast lookups for visitor profiles, revenue matching and user search.
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_visitor visitor_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_pageview pageview_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_user user_id TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_link link_id TYPE set(100) GRANULARITY 4`,
  `ALTER TABLE ${DB}.signals ADD INDEX IF NOT EXISTS idx_session session_id TYPE bloom_filter GRANULARITY 4`,
  // Looking at one page or one source of a big site reads only the blocks that hold it.
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_path path TYPE bloom_filter GRANULARITY 4`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_source source TYPE bloom_filter GRANULARITY 4`,
  /** Every click on a tracked link (from our redirect), including link previews by chat apps. */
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
  /**
   * Clicks for the live page view: which element, where on it, nothing else. No typed text, no mouse trail,
   * no recording. Kept six months, then dropped by ClickHouse on its own.
   */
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
  /** Google Search Console rows (kept forever: Google only keeps 16 months). */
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
  // AI reads: how a bot's read reached us (edge = the site's own server, script = it fetched the tag, pixel =
  // the noscript image).
  `ALTER TABLE ${DB}.bot_hits ADD COLUMN IF NOT EXISTS via LowCardinality(String) DEFAULT ''`,
  // Every hit's own id: a hit the visitor's browser sends again (we were out of reach) never counts twice
  // (ingest/dedup.ts).
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS eid String DEFAULT ''`,
  `ALTER TABLE ${DB}.events ADD INDEX IF NOT EXISTS idx_eid eid TYPE bloom_filter GRANULARITY 4`,
  /**
   * What other platforms say, per day. One row per site, platform, day and split (dim '' is the day's total).
   * Reading the same day again replaces it, so a sync that repeats itself or starts over can never count
   * anything twice.
   */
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
  /**
   * Google's own count of what its AI answers (AI Overviews and AI Mode) did for each page, per day. Page ''
   * is the day's total. Google gives no searches and no position here, so there is no column for them. These
   * clicks are already inside the ones in `gsc`: never add the two together.
   */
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
  /**
   * The same from Google's two other places that answer with AI: photo searches (Lens, Circle to Search) and
   * Discover. Google counts each apart from normal search, so these clicks are inside nothing else we hold.
   */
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
  /**
   * What each page of a site says and links to, for what gets a page into Google (getfound/gate.ts): how many
   * words, numbers made of an eighth of its five-word runs (never the words themselves), its links and what
   * its headings are about. One row a page, from the last time it was opened; a page not opened for 45 days
   * is forgotten.
   */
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
  /**
   * Sealed recordings (rec/rec.ts): each row is one locked box from a visitor's browser, base64. Only the
   * owner's key opens a box (packages/shared/src/seal.ts); here we know which visit and page it belongs to,
   * its size and when it came, nothing inside it. Kept 30 days, then dropped by ClickHouse on its own.
   */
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
  /**
   * The ingest ledger (ingest/ledger.ts): per site and per hour a hit arrived, how many came in and where
   * each went (refused and why, a repeat, a ping, saved, lost). Summed by ClickHouse, so a sale saved from
   * the disk a day later adds to the hour it first came in. Always read with sum(n). Kept 400 days.
   */
  `CREATE TABLE IF NOT EXISTS ${DB}.ingest_ledger (
    site_id LowCardinality(String),
    hour DateTime('UTC'),
    kind LowCardinality(String),
    n UInt64
  ) ENGINE = SummingMergeTree(n)
  PARTITION BY toYYYYMM(hour)
  ORDER BY (site_id, hour, kind)
  TTL hour + INTERVAL 400 DAY`,
  /**
   * The loss meter (ingest/loss.ts): every hit the tracker numbered (1, 2, 3… per page load) that this server
   * took. A number missing below the highest one of its load never arrived: retries that did arrive fill
   * their gap. Kept 35 days. Read with uniqExact(n) per load, never count().
   */
  `CREATE TABLE IF NOT EXISTS ${DB}.hit_numbers (
    site_id LowCardinality(String),
    ts DateTime64(3, 'UTC'),
    load_id String,
    n UInt32
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(ts)
  ORDER BY (site_id, ts, load_id)
  TTL toDateTime(ts) + INTERVAL 35 DAY`,
  /**
   * The flight recorder: for each visit, the inputs the code used to decide where it came from, what it
   * decided and which build decided it, so any day can be run again through any version. Never the browser
   * string or a referrer's query. Kept 35 days.
   */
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
  /**
   * Search Console rows say whether Google called their day final when we read it, and which read they came
   * from. Rows read before these columns existed were asked for without `dataState`, which Google's reference
   * says returns "only finalized data", so they are final (1). Their read is the same constant for all of
   * them (0), so a day read long ago still matches its own total row; a day read again gets a new stamp, and
   * its old rows stop counting (gsc/fresh.ts says how).
   */
  `ALTER TABLE ${DB}.gsc ADD COLUMN IF NOT EXISTS final UInt8 DEFAULT 1`,
  `ALTER TABLE ${DB}.gsc ADD COLUMN IF NOT EXISTS read_at DateTime64(3, 'UTC') DEFAULT toDateTime64(0, 3, 'UTC')`,
  /**
   * Each read of a day's Search Console totals, as Google gave them that time: so we learn how much a day
   * still grows after we first see it, and can say where yesterday will probably end. One small row per site,
   * day and read (about five reads a day while a day settles); 120 days kept, enough for the 60 latest pairs
   * the forecast uses and the days still settling, then dropped by ClickHouse on its own.
   */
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
  // The browser's word that a link on another website opened the page, though it hides which one (via =
  // 'sent').
  `ALTER TABLE ${DB}.arrivals ADD COLUMN IF NOT EXISTS sent UInt8 DEFAULT 0`,
  /**
   * A hand was felt on the page (a mouse that travels, a touch, a key): said by the tag when the page is
   * left.
   */
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS hand UInt8 DEFAULT 0`,
  /**
   * What the page's server answered when that was an error (404, 500). 0 for a page that opened, and when not
   * told.
   */
  `ALTER TABLE ${DB}.events ADD COLUMN IF NOT EXISTS status UInt16 DEFAULT 0`,
  /**
   * Visits found to be one robot under many names (robots/keepout.ts), taken out of the tables above row by
   * row, whole. `was` is the row as it stood, so putting a visit back puts back exactly what was there.
   */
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
  /**
   * The ledger takes a line below zero too, for a visit that moves from one of its lines to another. Without
   * a sign the database turned such a line away, and every other line of the same save with it.
   */
  `ALTER TABLE ${DB}.ingest_ledger MODIFY COLUMN n Int64`,
];

export async function migrate(): Promise<void> {
  for (const sql of SCHEMA) await ch.command({ query: sql });
  // A save tried again (it failed, or seemed to) can never count twice: each table remembers its last 1,000
  // saves and drops a repeat of one (InsertBuffer sends a repeat with the same token). Never stops the server
  // if it can't be set.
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
  /** the hit's own id from the tracker ('' for rows made on the server), so a repeat never counts twice */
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
  /** a hand was felt on the page; 0 also for "we weren't told" (an older tag) */
  hand?: number;
  /** 400 and up when the page's server said "not found" or worse; 0 otherwise */
  status?: number;
  lcp_ms: number;
  cls: number;
  inp_ms: number;
  lat: number;
  lon: number;
  link_id: string;
  click_id: string;
  user_id: string;
  /** browser language, e.g. "es" */
  lang?: string;
}

/** One numbered hit taken: its page load and its number there (ingest/loss.ts). */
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
  /** c = click, r = angry repeat clicks, d = nothing happened */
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

/** One locked box of a recording (see the recordings table). */
export interface RecordingRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  part: string;
  n: number;
  path: string;
  bytes: number;
  /** the box, base64: only the owner's key opens it */
  box: string;
}

export interface LinkClickRow {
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
  /** 1 when Google called the day final at this read, 0 while it still counts it */
  final?: number;
  /** the read this row came from ('YYYY-MM-DD hh:mm:ss.sss', UTC): every row of one read has the same */
  read_at?: string;
}

/** One read of a day's totals (see the gsc_reads table). */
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
  /** only in gsc_ai_places: 'lens' or 'discover' */
  place?: string;
  /** '' is the day's total */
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

/**
 * A quiet site's visit is saved this soon, so a burst (a page view and what follows it) still goes in
 * together.
 */
const FIRST_WAIT_MS = 50;
/** A busy site saves at most twice a second: many tiny inserts are expensive for ClickHouse. */
const MIN_GAP_MS = 500;
const AFTER_FAILURE_MS = 1000;

let whenSaved: (siteIds: Set<string>) => void = () => {};
/** Told which sites have new rows, right after ClickHouse has them. */
export function onSaved(fn: (siteIds: Set<string>) => void): void {
  whenSaved = fn;
}

type Insert = (table: string, values: unknown[], token?: string) => Promise<unknown>;
// We already group rows ourselves. Letting ClickHouse hold them back for its own grouping as well would only
// add waiting.
const insertInto: Insert = (table, values, token) =>
  chSave.insert({
    table: `${DB}.${table}`,
    values,
    format: 'JSONEachRow',
    clickhouse_settings: { async_insert: 0, ...(token ? { insert_deduplication_token: token } : {}) },
  });

/**
 * The database has its own server. If it can't be reached, visits wait on the app's disk: nothing is dropped,
 * even over a restart.
 */
const spool = new Spool(join(config.dataDir, 'spool'));
/** During an outage, past this many rows they move to the disk instead of filling memory. */
const MOST_IN_MEMORY = 20_000;
/** When the disk fails too, memory keeps at most this many per table; past it, rows are lost and counted. */
const MOST_KEPT = 50_000;
type Spill = (table: string, rows: unknown[], token?: string) => Promise<void>;

/**
 * A row on the disk carries the hour it arrived, for the ledger; it is taken off before ClickHouse sees the
 * row.
 */
const ARRIVED = '_h';

/**
 * Holds rows for a moment and saves them together, so a visit is in the reports within a second and
 * ClickHouse stays cheap.
 */
export class InsertBuffer<T extends { site_id: string }> {
  private rows: T[] = [];
  /** A save that failed, kept exactly as it was with its token, to go again before anything newer. */
  private again: { rows: T[]; token: string } | null = null;
  /** Rows on their way to ClickHouse or to the disk right now: still ours, still waiting, until we hear back. */
  private sending: T[] | null = null;
  private spilling: T[] | null = null;
  /**
   * The round of saving that runs now, and the one that waits for it. Never more than one at a time: two at
   * once would each keep their failed rows in `again`, and the second would overwrite the first's.
   */
  private running: Promise<boolean> | null = null;
  private next: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSave = 0;
  private notBefore = 0;
  /** How long the last save took, for the health check. */
  took = 0;
  /** Since when saves have been failing (0 while they work), for the health check. */
  failingSince = 0;
  /** Rows dropped since this server started because neither the database nor the disk would take them. */
  lost = 0;
  /** How many times rows started on their way to the disk (the ledger's check of an empty disk reads it). */
  spills = 0;
  /** Off until the server starts saving by itself. Tests that flush by hand leave no timers behind. */
  auto = false;
  constructor(
    private table: string,
    private maxRows = 5000,
    private insert: Insert = insertInto,
    private spill: Spill = (table, rows, token) => spool.add(table, rows, token),
    /** Where each row goes is written in this ledger (only visits' rows have one). */
    readonly ledger: Ledger | null = null,
  ) {}

  push(row: T): void {
    this.ledger?.rowIn(row, Date.now());
    this.rows.push(row);
    // After a failed save, a full buffer waits its moment too instead of trying again on every visit.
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

  /** Every row really in our hands now: waiting, failed, or on its way. The ledger counts what is here. */
  *held(): Generator<T> {
    yield* this.rows;
    if (this.again) yield* this.again.rows;
    if (this.sending) yield* this.sending;
    if (this.spilling) yield* this.spilling;
  }

  /** Whether rows are on their way to the disk at this moment. */
  get spillingNow(): boolean {
    return this.spilling !== null;
  }

  /** Catches rows a failed save left behind, without pushing a struggling ClickHouse. */
  retry(): void {
    if ((this.rows.length || this.again) && Date.now() >= this.notBefore) void this.flush();
  }

  stop(): void {
    this.auto = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Saves everything pushed before this call. True once it's all in ClickHouse; false when a save failed (the
   * rows are kept and go again). A call during a save joins the next round, which takes its rows too.
   */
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
    // A save that failed goes again first, exactly as it was and with the same token: if it did land after
    // all (the answer was lost, not the save), ClickHouse drops the repeat. Mixed with newer rows it would
    // count twice.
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

  /** One save. Whether it landed; a failed one is kept as it was, to go again first. */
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
    // In the same moment as they leave our hands, so the ledger never sees them in two places or in none.
    this.sending = null;
    this.ledger?.saved(batch);
    this.failingSince = 0;
    this.took = Date.now() - started;
    try {
      whenSaved(new Set(batch.map((r) => r.site_id)));
    } catch (err) {
      console.error('[clickhouse] after saving:', (err as Error).message);
    }
    return true;
  }

  /** Rows as the disk keeps them: a visit's row says the hour it arrived. */
  private forDisk(rows: T[]): unknown[] {
    const l = this.ledger;
    return l ? rows.map((r) => ({ ...r, [ARRIVED]: l.hourOfRow(r) })) : rows;
  }

  /**
   * Puts rows on the disk. Whether the disk took them. In the same moment as they leave our hands, the ledger
   * hears they are on the disk, or `giveBack` puts them back in memory: never a moment where they are in two
   * places or in none.
   */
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
    // The failed save goes to the disk on its own, with its token: if it did land after all, ClickHouse still
    // drops the repeat when it is sent from there. Mixed with other rows and saved without it, it would count
    // twice.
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

  /**
   * Nowhere to keep rows but memory. The failed save stays exactly as it was, with its token. Memory has a
   * ceiling, so past it the oldest of the rest go, and every one that goes is counted (lostRows() in
   * /api/health, and the ledger): a visit is never dropped without a number.
   */
  private trim(): void {
    const room = Math.max(0, MOST_KEPT - (this.again?.rows.length ?? 0));
    const drop = Math.max(0, this.rows.length - room);
    if (!drop) return;
    const gone = this.rows.slice(0, drop);
    this.rows = this.rows.slice(drop);
    this.lost += drop;
    this.ledger?.lost(gone);
    console.error(
      `[spool] LOST ${drop} rows for ${this.table}: the database and the disk are both failing (see "Visits lost" in docs/troubleshooting.md)`,
    );
  }

  /** On the way out: what the database didn't take goes to the disk, so a restart doesn't lose it. */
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
/** The numbers of the hits taken, for the loss meter (ingest/loss.ts). */
export const hitNumberBuffer = new InsertBuffer<HitNumberRow>('hit_numbers');
/** The flight recorder's tape: one line a visit (ingest/arrivals.ts). */
export const arrivalBuffer = new InsertBuffer<ArrivalRow>('arrivals');
/** Boxes are big (up to 512 KB), so they go in small batches; rec/rec.ts stops taking more while 32 wait. */
export const recordingBuffer = new InsertBuffer<RecordingRow>('recordings', 16);
/** The ledger's own lines, saved once an hour (with the same retries, tokens and disk as visits). */
const ledgerBuffer = new InsertBuffer<LedgerRow>('ingest_ledger');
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
];

/** Lines on the disk that could not be read since this server started (each a row lost). */
let unreadable = 0;
spool.onUnreadable = (table, n) => {
  unreadable += n;
  if (table === 'events') visitLedger.unreadable(n, Date.now());
};

/**
 * Whether every event we took is in ClickHouse. Ask before changing a saved event: while one still waits (in
 * memory, or on the disk after an outage), a DELETE misses it and it lands afterwards, next to the row that
 * replaced it.
 */
export async function eventsAreSaved(): Promise<boolean> {
  return (await eventBuffer.flush()) && !(await spool.waiting());
}

/** Takes the arrival hour off a row read back from the disk (older versions wrote none). */
function arrivedOf(row: unknown): number | undefined {
  const r = row as Record<string, unknown>;
  if (!(ARRIVED in r)) return undefined;
  const h = r[ARRIVED];
  delete r[ARRIVED];
  return typeof h === 'number' && Number.isFinite(h) ? h : undefined;
}

/**
 * How rows read back from the disk go in: the hour each arrived comes off, then they are saved, then the
 * ledger hears.
 */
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
/**
 * Hand over what waited on the disk. Never runs twice at once, and whatever doesn't arrive stays for the next
 * try.
 */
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

/**
 * The disk's own check of the ledger: when no file waits there, no visit can be waiting there either. Rows
 * the disk said it kept and doesn't have become unbalanced. Skipped while rows are on their way to the disk.
 */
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
      `[ledger] ${gone} visits the disk said it kept are not on it (see "Visits don't add up" in docs/troubleshooting.md)`,
    );
}

/** The ledger's lines since the last save go to ClickHouse (once an hour, and on the way out). */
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
    // Last, once every visit is saved or on the disk: what the ledger saw in this hour, then its own rows.
    saveLedger();
    await ledgerBuffer.flush();
    await ledgerBuffer.spillAll();
  };
}

/** Lines written into the ledger by hand: visits that waited and were let in. */
export function noteInLedger(rows: LedgerRow[]): void {
  for (const r of rows) ledgerBuffer.push(r);
}

/** The slowest of the latest saves, in milliseconds. */
export function lastSaveMs(): number {
  return Math.max(...buffers.map((b) => b.took));
}

/** How long visits have not been getting into the reports (0 while saves work). They wait safely meanwhile. */
export function savesStuckMs(now = Date.now()): number {
  return Math.max(0, ...buffers.map((b) => (b.failingSince ? now - b.failingSince : 0)));
}

export function pendingRows(): number {
  return buffers.reduce((n, b) => n + b.size, 0);
}

/**
 * Rows lost since this server started: the database and the disk both refused them. Anything above 0 is an
 * alarm.
 */
export function lostRows(): number {
  return buffers.reduce((n, b) => n + b.lost, 0) + unreadable;
}

let balanceCache: { at: number; value: Balance } | null = null;
/**
 * Every visit since this server started, accounted for (ingest/ledger.ts). `unbalanced` above or below 0 is
 * an alarm: a visit went somewhere nobody counted. Worked out at most every 5 seconds (it reads every row in
 * memory).
 */
export function visitBalance(now = Date.now()): Balance {
  if (!balanceCache || now - balanceCache.at >= 5_000)
    balanceCache = { at: now, value: visitLedger.balance(eventBuffer.held()) };
  return balanceCache.value;
}

/**
 * ClickHouse's codes for a query that can never work: a mistake in our SQL, not a busy or unreachable
 * database.
 */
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
/**
 * How many queries failed that way since this server started. A deploy that opens every report must leave
 * this at 0.
 */
export const sqlMistakes = (): number => mistakes;

/** Reads take turns at the database's door (db/line.ts). */
export const reads = makeLine(config.clickhouseReadsAtOnce, undefined, undefined, config.clickhouseReadsPerSite);

/**
 * A read never runs on by itself. Our client gives up after 30 seconds without an answer, and the database
 * used to keep working on a question nobody would read any more (both settings are off by default, checked on
 * 26.10). Now it stops at 28 seconds, and stops at once when we hang up. Background work may run longer:
 * nobody is waiting on it.
 */
const LIMITS = {
  now: { max_execution_time: 28, cancel_http_readonly_queries_on_client_close: 1 },
  soon: { max_execution_time: 28, cancel_http_readonly_queries_on_client_close: 1 },
  later: { max_execution_time: 300, cancel_http_readonly_queries_on_client_close: 1 },
} as const;

/** `inLine: false` only for the health check: one tiny question that must answer even while the line is long. */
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
    // The answer is read inside the turn: the connection stays busy until it is.
    return (await rs.json()) as T[];
  };
  try {
    return await (inLine ? reads.turn(ask) : ask());
  } catch (e) {
    // Many reports show nothing instead of an error when a query fails, so an empty card can hide a broken
    // query. Count them here.
    if (SQL_MISTAKES.has(String((e as { code?: unknown }).code))) {
      mistakes++;
      console.error('[query] a query that can never work:', (e as Error).message.slice(0, 500));
    }
    throw e;
  }
}

/** Insert a batch right away (imports such as Search Console; live traffic uses the buffers). */
export async function insertRows<T>(
  table: string,
  values: T[],
  token?: string,
  settings: ClickHouseSettings = {},
): Promise<void> {
  for (let i = 0; i < values.length; i += 20_000) {
    // With a token, the same save tried again counts once (REPEAT_PROOF tables remember their last saves).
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

/** How a command reaches the database. Tests put a stand-in here. */
export const changes = {
  run: async (sql: string, params: Record<string, unknown>): Promise<void> => {
    await ch.command({ query: sql, query_params: params });
  },
};

/**
 * The table a command changes saved rows in (DELETE FROM t, ALTER TABLE t DELETE / UPDATE), or null for
 * anything else. Adding a column or an index changes no saved row, so it needs no turn.
 */
export function changedTable(sql: string): string | null {
  const del = /^\s*DELETE\s+FROM\s+([\w.]+)/i.exec(sql);
  if (del) return del[1]!;
  const alter = /^\s*ALTER\s+TABLE\s+([\w.]+)\s+(?:ON\s+CLUSTER\s+\S+\s+)?(DELETE|UPDATE)\b/i.exec(sql);
  return alter ? alter[1]! : null;
}

/**
 * Changes to one table's saved rows take turns. On ClickHouse 26.8 (production's version), two DELETEs on one
 * table at the same moment sometimes leave a row one of them was meant to remove, although both report done:
 * the app's own insert, check, delete and insert again left the old row behind for 5 to 7 sales in 600, and
 * for none in 1,800 once the deletes took turns. A sale tied to its visit was then counted twice. Changes are
 * rare (a sale tied late, a visitor erased, a payment removed), so the wait is short.
 */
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
