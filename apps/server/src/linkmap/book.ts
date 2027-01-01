import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { open as openFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { backwards } from './read';

export const TOGETHER = 256;
export const LINKS_TOGETHER = 64;
export const KEEP = 10_000;
export const DAMPING = 0.85;
export const PARTS = [
  'names.bin',
  'names.idx',
  'place.bin',
  'gives.bin',
  'links.bin',
  'links.idx',
  'meta.json',
] as const;

export interface Meta {
  v: 1;
  map: string;
  sites: number;
  links: number;
  keep: number;
  at: number;
  tookS: number;
  base: number;
  marks: Array<[number, number]>;
}

export function packCount(n: number): number {
  let e = 0;
  while (n > 4095) {
    n = Math.round(n / 2);
    e++;
  }
  return (e << 12) | n;
}
const unpackCount = (p: number): number => (p & 4095) * 2 ** (p >> 12);

const LOW = -54;
const STEPS = 4095 / 50;
export const packShare = (share: number): number =>
  share > 0 ? Math.max(0, Math.min(4095, Math.round((Math.log2(share) - LOW) * STEPS))) : 0;
const unpackShare = (code: number): number => 2 ** (LOW + code / STEPS);

export class Scale {
  constructor(
    private marks: Array<[number, number]>,
    readonly base: number,
    readonly sites: number,
  ) {}

  scoreAt(place: number): number {
    const m = this.marks;
    if (place <= m[0]![0]) return m[0]![1];
    let lo = 0;
    let hi = m.length - 1;
    if (place >= m[hi]![0]) return m[hi]![1];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (m[mid]![0] <= place) lo = mid;
      else hi = mid;
    }
    const [p0, s0] = m[lo]!;
    const [p1, s1] = m[hi]!;
    const t = Math.log(place / p0) / Math.log(p1 / p0);
    return s0 * (s1 / s0) ** t;
  }

  placeAt(score: number): number {
    const m = this.marks;
    if (score >= m[0]![1]) return m[0]![0];
    let lo = 0;
    let hi = m.length - 1;
    if (score <= m[hi]![1]) return m[hi]![0];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (m[mid]![1] >= score) lo = mid;
      else hi = mid;
    }
    const [p0, s0] = m[lo]!;
    const [p1, s1] = m[hi]!;
    if (s0 === s1) return p0;
    const t = Math.log(score / s0) / Math.log(s1 / s0);
    return Math.max(1, Math.round(p0 * (p1 / p0) ** t));
  }

  strengthOf(place: number): number {
    return Math.round(1000 * (1 - Math.log10(Math.max(1, place)) / Math.log10(this.sites))) / 10;
  }
}

export interface Link {
  id: number;
  share: number;
}

const byBytes = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b);

export class Book {
  readonly scale: Scale;
  private files = new Map<string, Promise<FileHandle>>();

  private constructor(
    readonly dir: string,
    readonly meta: Meta,
    private offsets: Uint32Array,
    private starts: Uint32Array,
    private firsts: Uint8Array,
  ) {
    this.scale = new Scale(meta.marks, meta.base, meta.sites);
  }

  static open(dir: string): Book {
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta;
    const idx = readFileSync(join(dir, 'names.idx'));
    const blocks = Math.ceil(meta.sites / TOGETHER);
    const numbers = new Uint32Array(idx.buffer.slice(idx.byteOffset, idx.byteOffset + (blocks + 1) * 8));
    return new Book(
      dir,
      meta,
      numbers.subarray(0, blocks + 1),
      numbers.subarray(blocks + 1),
      new Uint8Array(idx.subarray((blocks + 1) * 8)),
    );
  }

  private file(name: string): Promise<FileHandle> {
    let f = this.files.get(name);
    if (!f) this.files.set(name, (f = openFile(join(this.dir, name), 'r')));
    return f;
  }

  async close(): Promise<void> {
    const all = [...this.files.values()];
    this.files.clear();
    await Promise.all(all.map(async (f) => (await f).close()));
  }

  private async read(name: string, from: number, long: number): Promise<Uint8Array> {
    const f = await this.file(name);
    const buf = Buffer.allocUnsafe(long);
    let at = 0;
    while (at < long) {
      const { bytesRead } = await f.read(buf, at, long - at, from + at);
      if (!bytesRead) throw new Error(`${name} ends at ${from + at}, before ${from + long}`);
      at += bytesRead;
    }
    return buf;
  }

  private first(block: number): Uint8Array {
    return this.firsts.subarray(this.starts[block], this.starts[block + 1]);
  }

  private async block(n: number): Promise<string[]> {
    const from = this.offsets[n]!;
    return new TextDecoder()
      .decode(
        Bun.inflateSync((await this.read('names.bin', from, this.offsets[n + 1]! - from)) as Uint8Array<ArrayBuffer>),
      )
      .split('\n');
  }

  async find(host: string): Promise<number | null> {
    const name = backwards(host);
    const b = new TextEncoder().encode(name);
    let lo = 0;
    let hi = this.offsets.length - 2;
    if (hi < 0 || byBytes(b, this.first(0)) < 0) return null;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (byBytes(this.first(mid), b) <= 0) lo = mid;
      else hi = mid - 1;
    }
    const at = (await this.block(lo)).indexOf(name);
    return at < 0 ? null : lo * TOGETHER + at;
  }

  async names(ids: number[]): Promise<Map<number, string>> {
    const blocks = new Map<number, number[]>();
    for (const id of ids) {
      const n = Math.floor(id / TOGETHER);
      blocks.set(n, [...(blocks.get(n) ?? []), id]);
    }
    const out = new Map<number, string>();
    const list = [...blocks];
    for (let i = 0; i < list.length; i += 8)
      await Promise.all(
        list.slice(i, i + 8).map(async ([n, want]) => {
          const names = await this.block(n);
          for (const id of want) out.set(id, backwards(names[id % TOGETHER]!));
        }),
      );
    return out;
  }

  private async numbers(name: string, width: 2 | 4, ids: number[]): Promise<Map<number, number>> {
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    const out = new Map<number, number>();
    const NEAR = 16_384;
    const MOST = 1 << 20;
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      const from = sorted[i]! * width;
      while (
        j + 1 < sorted.length &&
        (sorted[j + 1]! - sorted[j]!) * width <= NEAR &&
        (sorted[j + 1]! + 1) * width - from <= MOST
      )
        j++;
      const b = await this.read(name, from, (sorted[j]! + 1) * width - from);
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      for (; i <= j; i++) {
        const at = sorted[i]! * width - from;
        out.set(sorted[i]!, width === 4 ? v.getUint32(at, true) : unpackCount(v.getUint16(at, true)));
      }
    }
    return out;
  }

  places = (ids: number[]) => this.numbers('place.bin', 4, ids);
  gives = (ids: number[]) => this.numbers('gives.bin', 2, ids);

  async links(id: number): Promise<{ count: number; kept: Link[] }> {
    const mark = Math.floor(id / LINKS_TOGETHER);
    const at = new Float64Array((await this.read('links.idx', mark * 8, 16)).slice().buffer);
    const b = await this.read('links.bin', at[0]!, at[1]! - at[0]!);
    let i = 0;
    for (let n = mark * LINKS_TOGETHER; ; n++) {
      let count = 0;
      for (let shift = 1; ; shift *= 128) {
        const c = b[i++]!;
        count += (c & 127) * shift;
        if (c < 128) break;
      }
      const long = Math.min(count, this.meta.keep);
      if (n < id) {
        i += long * 5;
        continue;
      }
      const kept: Link[] = [];
      for (let k = 0; k < long; k++, i += 5) {
        const high = (b[i]! << 4) | (b[i + 1]! >> 4);
        const low = (((b[i + 1]! & 15) << 24) | (b[i + 2]! << 16) | (b[i + 3]! << 8) | b[i + 4]!) >>> 0;
        kept.push({ id: low, share: unpackShare(high) });
      }
      return { count, kept };
    }
  }
}

const bookHome = (): string => process.env.LINKBOOK_DIR || join(process.env.DATA_DIR || '.data', 'linkbook');

function booksIn(home = bookHome()): Array<{ dir: string; meta: Meta }> {
  if (!existsSync(home)) return [];
  const out: Array<{ dir: string; meta: Meta }> = [];
  for (const name of readdirSync(home)) {
    const dir = join(home, name);
    if (name.endsWith('.making') || !PARTS.every((p) => existsSync(join(dir, p)))) continue;
    out.push({ dir, meta: JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta });
  }
  return out.sort((a, b) => b.meta.at - a.meta.at);
}

let current: Book | null = null;
let looked = 0;

export function theBook(now = Date.now()): Book | null {
  if (current && now - looked < 60_000) return current;
  if (!current && looked && now - looked < 5_000) return null;
  looked = now;
  const newest = booksIn()[0];
  if (newest && newest.dir !== current?.dir) {
    const old = current;
    current = Book.open(newest.dir);
    if (old)
      setTimeout(
        () => void old.close().catch((e) => console.error('[linkbook] closing the old book', (e as Error).message)),
        60_000,
      );
  }
  return newest ? current : (current = null);
}

export function bookAge(now = Date.now()): { map: string; days: number } | null {
  try {
    const book = theBook(now);
    return book && { map: book.meta.map, days: Math.floor((now - book.meta.at) / 86_400_000) };
  } catch (e) {
    console.error('[linkbook] the book did not open', (e as Error).message);
    return null;
  }
}
