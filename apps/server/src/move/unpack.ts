import { createReadStream, createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { MAX_TRACKED } from '@ranktape/engine';
import { watchQuestion } from '../aiwatch/watch';
import { config } from '../config';
import { db, getSite, kvGet, kvSet, reloadSites, updateSite, type Site } from '../db/app';
import { command, insertRows, query } from '../db/clickhouse';
import { pinPublic } from '../growth/safe-fetch';
import { loadLinks } from '../links/store';
import { peopleThere } from '../robots/keepout';
import { VERSION, type Header, type Line, type Row } from './pack';
import { settingsFrom } from './settings';
import { HOUSE_GOES, LIBRARY_GOES, ROWS_GO, ROWS_NUMBERED, type House } from './what';

const DB = config.clickhouseDb;
const told = (n: number) => n.toLocaleString('en-US');
const MOST_LINE = 128 * 1024 * 1024;

export class MoveError extends Error {}

export interface Brought {
  from: string;
  id: string;
  at: number;
  counts: Record<string, number>;
  here: Record<string, number>;
}
const doneKey = (site: string) => `brought:${site}`;
export const broughtBefore = (site: string): Promise<Brought | null> => kvGet<Brought>(doneKey(site));

export interface Progress {
  rows: number;
  of: number;
  [k: string]: unknown;
}

export function readLink(link: string): URL {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new MoveError('Paste the whole link the other RankTape gave you.');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || !/^\/api\/move\/[\w-]{43}$/.test(url.pathname))
    throw new MoveError("That isn't a moving link. In the other RankTape: Settings, Website, Take it along.");
  return new URL(url.origin + url.pathname);
}

async function openLink(url: URL, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const here = !config.isProd && url.hostname === 'localhost';
  const to = here
    ? { href: url.href }
    : await pinPublic(url, "That address isn't on the public internet.").catch((e: Error) => {
        throw new MoveError(/public/.test(e.message) ? e.message : `${url.hostname} can't be found.`);
      });
  const res = await fetch(to.href, {
    headers: 'host' in to && to.host ? { Host: to.host } : {},
    redirect: 'error',
    signal,
    decompress: false,
    ...('tls' in to && to.tls ? { tls: to.tls } : {}),
  } as RequestInit).catch((e: Error) => {
    throw new Error(`${url.hostname} didn't answer: ${e.message}`);
  });
  if (res.status === 404)
    throw new MoveError('That link has run out, or was typed wrong. Make a new one: it is good for a day.');
  if (!res.ok || !res.body) throw new Error(`${url.hostname} said ${res.status}.`);
  return res.body;
}

async function* linesOf(pieces: AsyncIterable<string>, most = Infinity): AsyncGenerator<string> {
  let parts: string[] = [];
  let size = 0;
  let all = 0;
  for await (const piece of pieces) {
    if ((all += piece.length) > most)
      throw new MoveError("That website is bigger than this plan keeps. Write to us and we'll bring it over together.");
    let from = 0;
    for (let at = piece.indexOf('\n'); at >= 0; at = piece.indexOf('\n', from)) {
      parts.push(piece.slice(from, at));
      from = at + 1;
      const line = parts.join('');
      parts = [];
      size = 0;
      if (line) yield line;
    }
    parts.push(piece.slice(from));
    size += piece.length - from;
    if (size > MOST_LINE) throw new MoveError("This isn't a website of RankTape.");
  }
  if (parts.join('').trim()) throw new Error('The line broke before the end.');
}

export async function* unpacked(body: ReadableStream<Uint8Array>, most = Infinity): AsyncGenerator<Line> {
  const text = body
    .pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>);
  for await (const line of linesOf(text as unknown as AsyncIterable<string>, most)) yield JSON.parse(line) as Line;
}

interface Column {
  name: string;
  list: boolean;
}
async function columnsOf(table: string): Promise<Column[]> {
  const rows = await db.all<{ name: string; type: string; by_itself: boolean }>(
    `SELECT column_name AS name, data_type AS type, (is_identity = 'YES' OR COALESCE(column_default, '') LIKE 'nextval(%') AS by_itself
       FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position`,
    table,
  );
  return rows.filter((r) => !r.by_itself).map((r) => ({ name: r.name, list: r.type === 'ARRAY' }));
}

const asValue = (v: unknown, c: Column): unknown =>
  v === undefined ? null : v !== null && typeof v === 'object' && !(c.list && Array.isArray(v)) ? JSON.stringify(v) : v;

function allowed(table: string, r: Row): boolean {
  if (typeof r.url === 'string' && r.url && !/^(https?:\/\/|\/)/i.test(r.url)) return false;
  return table !== 'grow_library' || LIBRARY_GOES.includes(String(r.doc));
}

async function putRows(table: string, rows: Row[], site: string, columns: Map<string, Column[]>): Promise<number> {
  const cols = columns.get(table) ?? (await columnsOf(table));
  columns.set(table, cols);
  const good = rows.filter((r) => r && typeof r === 'object' && allowed(table, r));
  if (table === 'grow_library')
    for (const r of good)
      if (r.doc === 'tracked')
        r.value = JSON.stringify((JSON.parse(String(r.value)) as unknown[]).slice(0, MAX_TRACKED));
  if (table === 'predictions') for (const r of good) r.born = r.born || r.site_id;
  const use = cols.filter((c) => good.some((r) => c.name in r));
  if (!use.length) return 0;
  return db.insertMany(
    table,
    use.map((c) => c.name),
    good.map((r) => use.map((c) => (c.name === 'site_id' ? site : asValue(r[c.name], c)))),
    ROWS_NUMBERED.includes(table) ? undefined : 'DO NOTHING',
  );
}

const beside = (site: string, table: string) => `${DB}.moving_${site.replace(/\W/g, '')}_${table}`;
const dropBeside = (site: string) =>
  Promise.all(HOUSE_GOES.map(({ table }) => command(`DROP TABLE IF EXISTS ${beside(site, table)} SYNC`)));

function waiting(site: string) {
  const dir = join(config.dataDir, 'moving');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${site.replace(/\W/g, '')}.ndjson`);
  const out = createWriteStream(file, { mode: 0o600 });
  let broke: Error | null = null;
  out.on('error', (e) => (broke = e));
  return {
    async put(line: { t: string; rows: Row[] }) {
      if (broke) throw broke;
      if (!out.write(`${JSON.stringify(line)}\n`)) await Promise.race([once(out, 'drain'), once(out, 'error')]);
    },
    async *read(): AsyncGenerator<{ t: string; rows: Row[] }> {
      await new Promise<void>((ok, no) => out.end((e?: Error | null) => (e || broke ? no(e ?? broke) : ok())));
      for await (const line of linesOf(createReadStream(file, 'utf8') as AsyncIterable<string>)) yield JSON.parse(line);
    },
    drop() {
      out.destroy();
      rmSync(file, { force: true });
    },
  };
}

async function most(site: Site): Promise<{ events: number; rows: number; bytes: number }> {
  return { events: Infinity, rows: Infinity, bytes: Infinity };
}

const literal = (s: string) => `'${s.replace(/\W/g, '')}'`;

async function sift(site: string, t: House): Promise<void> {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const out = [`toDate(${t.at}) < '2005-01-01'`, `toDate(${t.at}) > '${day(Date.now() + 86_400_000)}'`];
  if (!t.newest)
    for (const from of new Set([t.table, ...(t.visits ? ['events'] : [])]))
      out.push(
        `toStartOfHour(${t.at}) IN (SELECT DISTINCT toStartOfHour(ts) FROM ${DB}.${from} WHERE site_id = ${literal(site)})`,
      );
  await command(`ALTER TABLE ${beside(site, t.table)} DELETE WHERE ${out.join(' OR ')} SETTINGS mutations_sync = 2`);
}
const rowsIn = async (table: string): Promise<number> =>
  Number((await query<{ n: number | string }>(`SELECT count() AS n FROM ${table}`))[0]?.n ?? 0);

export async function unpack(
  site: Site,
  from: string,
  lines: AsyncGenerator<Line>,
  tell: (p: Progress) => void = () => {},
): Promise<Brought> {
  const before = await broughtBefore(site.id);
  if (before)
    throw new MoveError(
      `Everything from ${before.from} is here since ${new Date(before.at).toUTCString().slice(5, 16)}.`,
    );
  const notOurs = () => new MoveError("This isn't a website of RankTape.");
  const first = (await lines.next()).value as Header | undefined;
  if (!first || typeof first !== 'object' || !('ranktape' in first) || !first.site || typeof first.expect !== 'object')
    throw notOurs();
  if (first.ranktape > VERSION)
    throw new MoveError('The other RankTape is newer than this one. Update this one first.');
  if (first.site.domain !== site.domain)
    throw new MoveError(`That link is ${String(first.site.domain).slice(0, 100)}, and this website is ${site.domain}.`);
  const of = Object.values(first.expect).reduce((a, b) => a + Number(b), 0);
  const limit = await most(site);
  const tooMany = (n: number) =>
    new MoveError(
      `That website has ${told(n)} events, and this plan keeps ${told(limit.events)}. Write to us and we'll bring it over together.`,
    );
  if (Number(first.expect.events ?? 0) > limit.events) throw tooMany(Number(first.expect.events));

  const house = new Map(HOUSE_GOES.map((t) => [t.table, t]));
  const counts: Record<string, number> = {};
  const here: Record<string, number> = {};
  const made = new Set<string>();
  const rest = waiting(site.id);
  let questions: string[] = [];
  let rows = 0;
  let all = 0;
  let whole = false;
  try {
    await dropBeside(site.id);
    for await (const line of lines) {
      if (!line || typeof line !== 'object') throw notOurs();
      if ('end' in line) {
        const missing = Object.entries(line.counts ?? {}).find(([t, n]) => (counts[t] ?? 0) !== n);
        if (missing) throw new Error(`Of ${missing[0]}, ${counts[missing[0]] ?? 0} of ${missing[1]} came.`);
        whole = true;
        break;
      }
      if ('questions' in line && Array.isArray(line.questions)) {
        questions = line.questions.map(String).slice(0, 500);
        continue;
      }
      if (!('t' in line) || !Array.isArray(line.rows)) throw notOurs();
      counts[line.t] = (counts[line.t] ?? 0) + line.rows.length;
      if ((counts.events ?? 0) > limit.events) throw tooMany(counts.events!);
      if ((all += line.rows.length) > limit.rows)
        throw new MoveError(
          "That website is bigger than this plan keeps. Write to us and we'll bring it over together.",
        );
      if (ROWS_GO.includes(line.t)) {
        await rest.put(line);
        continue;
      }
      if (!house.has(line.t)) continue;
      if (!made.has(line.t)) {
        await command(`CREATE TABLE ${beside(site.id, line.t)} AS ${DB}.${line.t}`);
        made.add(line.t);
        await command(`SYSTEM STOP TTL MERGES ${beside(site.id, line.t)}`);
      }
      await insertRows(
        beside(site.id, line.t),
        line.rows.map((r) => ({ ...r, site_id: site.id })),
        undefined,
        { max_partitions_per_insert_block: '0', input_format_skip_unknown_fields: 1 },
      );
      rows += line.rows.length;
      tell({ rows, of });
    }
    if (!whole) throw new Error('The line broke before the end.');
    for (const t of HOUSE_GOES) {
      if (!made.has(t.table)) continue;
      const there = await rowsIn(beside(site.id, t.table));
      if (t.newest ? !there : there !== counts[t.table])
        throw new Error(`Of ${t.table}, ${there} of ${counts[t.table]} were saved.`);
    }
    for (const t of HOUSE_GOES) {
      if (!made.has(t.table)) continue;
      const table = beside(site.id, t.table);
      const had = await rowsIn(table);
      await sift(site.id, t);
      const left = had - (await rowsIn(table));
      if (left) here[t.table] = left;
      const [db_, name] = table.split('.') as [string, string];
      const parts = await query<{ id: string }>(
        'SELECT DISTINCT partition_id AS id FROM system.parts WHERE database = {db:String} AND table = {name:String} AND active AND rows > 0',
        { db: db_, name },
      );
      for (const { id } of parts)
        await command(`ALTER TABLE ${DB}.${t.table} ATTACH PARTITION ID '${id.replace(/\W/g, '')}' FROM ${table}`);
    }
    const now = getSite(site.id) ?? site;
    const created = Number(first.site.created_at);
    const brought: Brought = { from, id: String(first.id).slice(0, 40), at: Date.now(), counts, here };
    await db.tx(async () => {
      const people: string[] = [];
      const columns = new Map<string, Column[]>();
      for await (const line of rest.read()) {
        if (line.t === 'robots') people.push(...line.rows.filter((r) => r.state === 'people').map((r) => String(r.id)));
        const stayed = line.rows.length - (await putRows(line.t, line.rows, site.id, columns));
        if (stayed) here[line.t] = (here[line.t] ?? 0) + stayed;
      }
      await peopleThere(site.id, people);
      if (created > 0)
        await db.run('UPDATE sites SET created_at = ? WHERE id = ? AND created_at > ?', created, site.id, created);
      await updateSite(site.id, {
        name: String(first.site.name || now.name).slice(0, 80),
        ...(knownZone(first.site.timezone) ? { timezone: first.site.timezone } : {}),
        ...(/^[A-Z]{3}$/.test(first.site.currency) ? { currency: first.site.currency } : {}),
        settings: { ...settingsFrom(first.site.settings ?? {}, now), ...now.settings },
      });
      await kvSet(doneKey(site.id), brought);
    });
    for (const q of questions) {
      try {
        await watchQuestion(getSite(site.id) ?? site, q, true);
      } catch (e) {
        here.questions = (here.questions ?? 0) + 1;
        console.warn(`[move] ${site.domain}: a question stays out:`, (e as Error).message);
      }
    }
    if (here.questions) await kvSet(doneKey(site.id), brought);
    return brought;
  } finally {
    rest.drop();
    await dropBeside(site.id).catch((e: Error) => console.error('[move] clearing up:', e.message));
    await Promise.all([reloadSites(), loadLinks()]);
  }
}

const knownZone = (zone: unknown): boolean => {
  try {
    return typeof zone === 'string' && Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }));
  } catch {
    return false;
  }
};

export async function bring(
  site: Site,
  link: string,
  tell: (p: Progress) => void,
  signal: AbortSignal,
): Promise<Brought> {
  const url = readLink(link);
  if (url.origin === config.appOrigin) throw new MoveError('That link is from this same server.');
  return unpack(site, url.host, unpacked(await openLink(url, signal), (await most(site)).bytes), tell);
}
