import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config';
import { db, getSite, kvGet, kvSet, type Site } from '../db/app';
import { query } from '../db/clickhouse';
import { randomId } from '../lib/crypto';
import { HOUSE_GOES, LIBRARY_GOES, ROWS_GO, ROWS_IN_ORDER, SETTINGS_STAY } from './what';

/**
 * Takes a website along, whole: one link, good for a day, that the other RankTape reads. What it gets is
 * lines of JSON, packed: who it is, then the rows, a few thousand at a time, then how many there were, so the
 * other side knows when something is missing.
 */
export const VERSION = 1;
const DB = config.clickhouseDb;
const GOOD_FOR = 24 * 3_600_000;

interface Ticket {
  /** the move itself: the same at every try, so the other side knows what it has of it */
  id: string;
  site: string;
  until: number;
  by: string;
}
const keyOf = (token: string) => `move:${createHash('sha256').update(token).digest('hex')}`;

export async function makeTicket(site: Site, by: string, now = Date.now()): Promise<{ link: string; until: number }> {
  const token = randomBytes(32).toString('base64url');
  const until = now + GOOD_FOR;
  await kvSet(keyOf(token), { id: randomId(16), site: site.id, until, by } satisfies Ticket);
  return { link: `${config.appUrl}/api/move/${token}`, until };
}

export async function readTicket(token: string, now = Date.now()): Promise<{ id: string; site: Site } | null> {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const t = await kvGet<Ticket>(keyOf(token));
  const site = t && t.until > now ? getSite(t.site) : undefined;
  return t && site ? { id: t.id, site } : null;
}

export async function purgeTickets(now = Date.now()): Promise<void> {
  await db.run("DELETE FROM kv WHERE k LIKE 'move:%' AND updated_at < ?", now - 2 * GOOD_FOR);
}

export type Row = Record<string, unknown>;
export interface Header {
  ranktape: number;
  id: string;
  made: number;
  site: { domain: string; name: string; timezone: string; currency: string; created_at: number; settings: Row };
  /** how many rows each table of visits has, for a bar that moves */
  expect: Record<string, number>;
}
export type Line =
  | Header
  | { t: string; rows: Row[] }
  | { questions: string[] }
  | { end: true; counts: Record<string, number> };

/** Hours put together until a piece is full. An hour that is too full by itself is cut by numbers. */
export function windows(
  hours: Array<{ at: string; n: number }>,
  most: number,
): Array<{ from: string; to: string; n: number }> {
  const out: Array<{ from: string; to: string; n: number }> = [];
  for (const h of hours) {
    const last = out.at(-1);
    if (last && last.n + h.n <= most) {
      last.to = h.at;
      last.n += h.n;
    } else out.push({ from: h.at, to: h.at, n: h.n });
  }
  return out;
}

async function* houseRows(site: string, t: (typeof HOUSE_GOES)[number]): AsyncGenerator<Row[]> {
  const bucket = t.day ? t.at : `toStartOfHour(${t.at})`;
  const hours = await query<{ h: string; n: number | string }>(
    `SELECT toString(${bucket}) AS h, count() AS n FROM ${DB}.${t.table} WHERE site_id = {site:String} GROUP BY h ORDER BY h`,
    { site },
  );
  for (const w of windows(
    hours.map((h) => ({ at: h.h, n: Number(h.n) })),
    t.piece,
  ))
    for (let skip = 0; skip < w.n; skip += t.piece) {
      const rows = await query<Row>(
        `SELECT * FROM ${DB}.${t.table} WHERE site_id = {site:String} AND toString(${bucket}) >= {from:String} AND toString(${bucket}) <= {to:String}
          ${w.n > t.piece ? `ORDER BY ${t.at}, cityHash64(*) LIMIT ${t.piece} OFFSET ${skip}` : ''}`,
        { site, from: w.from, to: w.to },
      );
      if (rows.length) yield rows;
    }
}

const PAGE = 2_000;
async function* accountRows(site: string, table: string): AsyncGenerator<Row[]> {
  // A chain is read in the order it was made. Anything else, as it lies.
  const [by, as, start] = ROWS_IN_ORDER.includes(table) ? ['seq', 'bigint', '0'] : ['ctid', 'tid', '(0,0)'];
  let after = start!;
  const only = table === 'grow_library' ? `AND doc = ANY(?::text[])` : '';
  for (;;) {
    const rows = await db.all<Row & { at_row: string }>(
      `SELECT *, ${by}::text AS at_row FROM ${table} WHERE site_id = ? ${only} AND ${by} > ?::${as} ORDER BY ${by} LIMIT ${PAGE}`,
      ...(only ? [site, LIBRARY_GOES, after] : [site, after]),
    );
    if (!rows.length) return;
    after = rows.at(-1)!.at_row;
    yield rows.map(({ at_row: _, ...r }) => r);
    if (rows.length < PAGE) return;
  }
}

/** Everything, line by line. */
export async function* pack(site: Site, id = randomId(16), now = Date.now()): AsyncGenerator<Line> {
  const expect: Record<string, number> = {};
  await Promise.all(
    HOUSE_GOES.map(async ({ table }) => {
      const [r] = await query<{ n: number | string }>(
        `SELECT count() AS n FROM ${DB}.${table} WHERE site_id = {site:String}`,
        { site: site.id },
      );
      expect[table] = Number(r?.n ?? 0);
    }),
  );
  const settings = Object.fromEntries(Object.entries(site.settings).filter(([k]) => !SETTINGS_STAY.includes(k)));
  yield {
    ranktape: VERSION,
    id,
    made: now,
    site: {
      domain: site.domain,
      name: site.name,
      timezone: site.timezone,
      currency: site.currency,
      created_at: site.created_at,
      settings,
    },
    expect,
  };
  const counts: Record<string, number> = {};
  const count = (t: string, rows: Row[]): Line => {
    counts[t] = (counts[t] ?? 0) + rows.length;
    return { t, rows };
  };
  for (const table of ROWS_GO) for await (const rows of accountRows(site.id, table)) yield count(table, rows);
  const asked = await db.all<{ question: string }>(
    'SELECT DISTINCT q.question FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id WHERE w.site_id = ? ORDER BY 1',
    site.id,
  );
  if (asked.length) yield { questions: asked.map((q) => q.question) };
  for (const t of HOUSE_GOES) for await (const rows of houseRows(site.id, t)) yield count(t.table, rows);
  yield { end: true, counts };
}

/** The same as bytes, packed with gzip while they are read: a big website never stands in memory. */
export function packed(lines: AsyncGenerator<Line>, first: Line[] = []): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const plain = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(out) {
      try {
        const ready = first.shift();
        const { value, done } = ready ? { value: ready, done: false } : await lines.next();
        if (done) out.close();
        else out.enqueue(enc.encode(`${JSON.stringify(value)}\n`));
      } catch (e) {
        console.error('[move] packing a website:', (e as Error).message);
        out.error(e);
      }
    },
    async cancel() {
      await lines.return(undefined);
    },
  });
  return plain.pipeThrough(new CompressionStream('gzip'));
}
