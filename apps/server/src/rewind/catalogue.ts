import { Database } from 'bun:sqlite';
import { deflateSync, inflateSync } from 'node:zlib';

export const copyNo = (id: string): number => Number(id.replace(/^CC-MAIN-(\d{4})-(\d{2})$/, '$1$2'));
export const copyId = (no: number): string => `CC-MAIN-${Math.floor(no / 100)}-${String(no % 100).padStart(2, '0')}`;

export interface Block {
  key: string;
  file: string;
  from: number;
  long: number;
}

const TOGETHER = 256;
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

export const copiesIn = (db: Database): number[] =>
  (db.query('SELECT no FROM copy ORDER BY no').all() as { no: number }[]).map((r) => r.no);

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

const PARTS = 8;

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
