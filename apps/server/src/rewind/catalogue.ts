import { Database } from 'bun:sqlite';
import { deflateSync, inflateSync } from 'node:zlib';

/**
 * Where every website sits in every old copy of the web.
 *
 * Common Crawl keeps about 130 copies of the web, 2008 to last month (https://commoncrawl.org). Each has a
 * sorted index of the pages it holds, cut into blocks of 3,000 lines, and one file (`cluster.idx`, about 120
 * MB) that names the first line of every block. We read that file once per copy, whole, and keep only what
 * finds a block again: about 15 MB. From then on, one website's lines in one copy cost one small read,
 * instead of a search with a dozen.
 *
 * Old copies never change, so nothing here is ever read twice.
 */

export const copyNo = (id: string): number => Number(id.replace(/^CC-MAIN-(\d{4})-(\d{2})$/, '$1$2'));
export const copyId = (no: number): string => `CC-MAIN-${Math.floor(no / 100)}-${String(no % 100).padStart(2, '0')}`;

export interface Block {
  /** the first line's address, turned round ("com,example)/blog"), which is how the index is sorted */
  key: string;
  file: string;
  from: number;
  long: number;
}

/** Blocks kept together. One lookup unpacks one or two of these. */
const TOGETHER = 256;
/** An address longer than this is cut: only the start is ever compared. */
const KEY = 100;

export function openCatalogue(path: string): Database {
  const db = new Database(path, { create: true });
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -4000; PRAGMA busy_timeout = 5000;',
  );
  db.exec(`CREATE TABLE IF NOT EXISTS copy (no INTEGER PRIMARY KEY, blocks INTEGER NOT NULL, read_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS part (no INTEGER NOT NULL, first TEXT NOT NULL, body BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS part_by ON part (no, first);`);
  return db;
}

/** The copies that can be looked in, oldest first. */
export const copiesIn = (db: Database): number[] =>
  (db.query('SELECT no FROM copy ORDER BY no').all() as { no: number }[]).map((r) => r.no);

/**
 * Keep one copy's catalogue from its `cluster.idx`, read as it streams in. A copy that broke off halfway
 * leaves nothing.
 */
export async function addCopy(db: Database, no: number, index: AsyncIterable<Uint8Array>): Promise<number> {
  db.query('DELETE FROM part WHERE no = ?').run(no);
  const put = db.query('INSERT INTO part (no, first, body) VALUES (?, ?, ?)');
  const ready: Array<[string, Uint8Array]> = [];
  const save = db.transaction(() => {
    for (const [first, body] of ready) put.run(no, first, body);
    ready.length = 0;
  });
  let lines: string[] = [];
  let first = '';
  let file = '';
  let next = -1;
  let blocks = 0;
  const close = () => {
    if (!lines.length) return;
    ready.push([first, deflateSync(lines.join('\n'))]);
    lines = [];
    if (ready.length >= 200) save();
  };
  const one = (line: string) => {
    // "com,example)/blog 20241201120000<TAB>cdx-00012.gz<TAB>offset<TAB>length<TAB>number"
    const [head, name, from, long] = line.split('\t');
    if (!name || !long) throw new Error(`the index of ${no} has a line we can't read: ${line.slice(0, 80)}`);
    const key = head!.slice(0, head!.lastIndexOf(' ')).slice(0, KEY);
    if (lines.length >= TOGETHER || name !== file || Number(from) !== next) {
      close();
      first = key;
      file = name;
      lines.push(`${name} ${from}`);
    }
    lines.push(`${long} ${key}`);
    next = Number(from) + Number(long);
    blocks++;
  };
  const dec = new TextDecoder('latin1');
  let rest = '';
  for await (const piece of index) {
    const all = (rest + dec.decode(piece, { stream: true })).split('\n');
    rest = all.pop()!;
    for (const l of all) if (l) one(l);
  }
  if (rest) one(rest);
  close();
  save();
  db.query('INSERT OR REPLACE INTO copy (no, blocks, read_at) VALUES (?, ?, ?)').run(no, blocks, Date.now());
  return blocks;
}

function unpack(body: Uint8Array): Block[] {
  const [head, ...rows] = inflateSync(body).toString('latin1').split('\n');
  const [file, start] = head!.split(' ');
  let from = Number(start);
  return rows.map((r) => {
    const cut = r.indexOf(' ');
    const long = Number(r.slice(0, cut));
    const b = { key: r.slice(cut + 1), file: file!, from, long };
    from += long;
    return b;
  });
}

/**
 * Parts read for one site in one copy: about 2,000 blocks, 6 million pages. A bigger site is counted, not
 * listed.
 */
const PARTS = 8;

/**
 * The blocks that can hold addresses from `lo` up to, not including, `hi`: the one that starts just before
 * `lo`, and all that start in between. `more` says how many blocks were left out because the site is
 * enormous.
 */
export function find(db: Database, no: number, lo: string, hi: string): { blocks: Block[]; more: number } {
  const before = db
    .query('SELECT body FROM part WHERE no = ? AND first < ? ORDER BY first DESC LIMIT 1')
    .get(no, lo) as { body: Uint8Array } | null;
  const inside = db
    .query(`SELECT body FROM part WHERE no = ? AND first >= ? AND first < ? ORDER BY first LIMIT ${PARTS}`)
    .all(no, lo, hi) as { body: Uint8Array }[];
  const all = [...(before ? [before] : []), ...inside].flatMap((r) => unpack(r.body));
  let start = 0;
  for (let i = 0; i < all.length && all[i]!.key < lo; i++) start = i;
  const blocks = all.slice(start).filter((b, i) => i === 0 || b.key < hi);
  if (inside.length < PARTS) return { blocks, more: 0 };
  const parts = (
    db.query('SELECT count(*) AS n FROM part WHERE no = ? AND first >= ? AND first < ?').get(no, lo, hi) as {
      n: number;
    }
  ).n;
  return { blocks, more: (parts - PARTS) * TOGETHER };
}
