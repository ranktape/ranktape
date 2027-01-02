import { closeSync, existsSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { open as openFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { fileOf, unpacked, type Options } from './read';

/**
 * The other half of the book (book.ts): for every website, which websites it links to. The book answers "who
 * links to you"; this answers "where does Hacker News lead", and with both of them the shortest road between
 * any two websites is found with a few small reads (road.ts).
 *
 *   out.bin   for each website: how many it links to, how many bytes that takes, and their numbers, each as the step
 *             from the one before. A step is small, so a link takes about two bytes and a half.
 *   out.idx   where every 64th website's list starts
 *
 * Common Crawl's list comes in this very order, so it is written as it streams by, with no sorting and no
 * room but its own.
 */
const OUT_TOGETHER = 64;
const OUT_PARTS = ['out.bin', 'out.idx'] as const;
export const hasOutward = (dir: string): boolean => OUT_PARTS.every((p) => existsSync(join(dir, p)));

/** Seven bits a byte, the last one without the high bit. */
export function putVar(b: Uint8Array, at: number, n: number): number {
  while (n > 127) {
    b[at++] = n % 128 | 128;
    n = Math.floor(n / 128);
  }
  b[at++] = n;
  return at;
}

export class OutWriter {
  private bin: number;
  private idx: number;
  private buf = new Uint8Array(1 << 22);
  private at = 0;
  private before = 0;
  private marks = new Float64Array(8192);
  private marked = 0;
  private next = 0;
  private list = new Uint8Array(1 << 16);

  constructor(private dir: string) {
    this.bin = openSync(join(dir, 'out.bin.making'), 'w');
    this.idx = openSync(join(dir, 'out.idx.making'), 'w');
  }
  private flush(): void {
    for (let done = 0; done < this.at; ) done += writeSync(this.bin, this.buf, done, this.at - done);
    this.before += this.at;
    this.at = 0;
  }
  private mark(): void {
    if (this.marked === this.marks.length) this.flushMarks();
    this.marks[this.marked++] = this.before + this.at;
  }
  private flushMarks(): void {
    const b = new Uint8Array(this.marks.buffer, 0, this.marked * 8);
    for (let done = 0; done < b.length; ) done += writeSync(this.idx, b, done, b.length - done);
    this.marked = 0;
  }
  private one(targets: Uint32Array, many: number): void {
    if (this.next % OUT_TOGETHER === 0) this.mark();
    if (this.list.length < many * 5) this.list = new Uint8Array(many * 5);
    let long = 0;
    let last = 0;
    for (let i = 0; i < many; i++) {
      const t = targets[i]!;
      if (i && t <= last) throw new Error('the links of a website are not in order');
      long = putVar(this.list, long, i ? t - last : t);
      last = t;
    }
    if (this.at + long + 16 > this.buf.length) {
      this.flush();
      if (long + 16 > this.buf.length) this.buf = new Uint8Array(long + 16);
    }
    this.at = putVar(this.buf, this.at, many);
    this.at = putVar(this.buf, this.at, long);
    this.buf.set(this.list.subarray(0, long), this.at);
    this.at += long;
    this.next++;
  }
  /** Websites come in order; one that links to nobody may be left out. */
  put(from: number, targets: Uint32Array, many: number): void {
    if (from < this.next) throw new Error('the links are not in order');
    while (this.next < from) this.one(targets, 0);
    this.one(targets, many);
  }
  /** Whole only now: until both files have their name nobody opens them. */
  end(sites: number): number {
    const none = new Uint32Array(0);
    while (this.next < sites) this.one(none, 0);
    this.mark();
    this.flush();
    this.flushMarks();
    closeSync(this.bin);
    closeSync(this.idx);
    for (const p of OUT_PARTS) renameSync(join(this.dir, `${p}.making`), join(this.dir, p));
    return this.before;
  }
  drop(): void {
    closeSync(this.bin);
    closeSync(this.idx);
    for (const p of OUT_PARTS) rmSync(join(this.dir, `${p}.making`), { force: true });
  }
}

/** Reads the public list of links once, from its first line to its last, and writes this half of the book. */
export async function buildOutward(
  dir: string,
  map: string,
  sites: number,
  o: Options,
  say?: (what: string) => void,
): Promise<{ links: number; bytes: number }> {
  const w = new OutWriter(dir);
  let to = new Uint32Array(1 << 16);
  let [many, from, num, source, links, said] = [0, -1, 0, 0, 0, 0];
  const settle = () => {
    if (from >= 0) w.put(from, to, many);
    links += many;
    many = 0;
  };
  try {
    for await (const b of unpacked(fileOf(map, 'edges', o), o)) {
      for (let i = 0; i < b.length; i++) {
        const c = b[i]!;
        if (c >= 48) num = num * 10 + c - 48;
        else if (c === 9) {
          source = num;
          num = 0;
        } else if (c === 10) {
          if (source !== from) {
            settle();
            from = source;
          }
          if (num >= sites || source >= sites)
            throw new Error(`a link names website ${Math.max(num, source)} of ${sites}`);
          if (many === to.length) {
            const more = new Uint32Array(to.length * 2);
            more.set(to);
            to = more;
          }
          to[many++] = num;
          num = 0;
        }
      }
      if (links - said > 1e8) {
        said = links;
        say?.(`links ${links}`);
      }
    }
    settle();
    if (!links) throw new Error('the list of links came empty');
    return { links, bytes: w.end(sites) };
  } catch (e) {
    w.drop();
    throw e;
  }
}

/** Where a website leads. */
export class Outward {
  private bin: Promise<FileHandle>;
  private idx: Promise<FileHandle>;
  constructor(dir: string) {
    this.bin = openFile(join(dir, 'out.bin'), 'r');
    this.idx = openFile(join(dir, 'out.idx'), 'r');
  }
  async close(): Promise<void> {
    await Promise.all([this.bin, this.idx].map(async (f) => (await f).close()));
  }
  private async read(file: Promise<FileHandle>, from: number, long: number, exact: boolean): Promise<Buffer> {
    const f = await file;
    const buf = Buffer.allocUnsafe(long);
    let at = 0;
    while (at < long) {
      const { bytesRead } = await f.read(buf, at, long - at, from + at);
      if (!bytesRead) {
        if (exact) throw new Error(`the outward book ends at ${from + at}, before ${from + long}`);
        break;
      }
      at += bytesRead;
    }
    return buf.subarray(0, at);
  }

  /**
   * The websites `id` links to, in their own order. `most`: a machine's list of millions is cut there, and
   * says so.
   */
  async links(id: number, most = 3_000_000): Promise<{ count: number; ids: Uint32Array }> {
    const mark = await this.read(this.idx, Math.floor(id / OUT_TOGETHER) * 8, 8, true);
    let from = mark.readDoubleLE(0);
    let b = await this.read(this.bin, from, 1 << 15, false);
    let at = 0;
    const num = (): number => {
      let n = 0;
      for (let by = 1; ; by *= 128) {
        const c = b[at++];
        if (c === undefined) throw new Error('a list ends too early');
        n += (c & 127) * by;
        if (c < 128) return n;
      }
    };
    for (let n = id - (id % OUT_TOGETHER); ; n++) {
      if (b.length - at < 20) {
        from += at;
        at = 0;
        b = await this.read(this.bin, from, 1 << 15, false);
      }
      const count = num();
      const long = num();
      if (n < id) {
        at += long;
        if (at > b.length) {
          from += at;
          at = 0;
          b = await this.read(this.bin, from, 1 << 15, false);
        }
        continue;
      }
      const kept = Math.min(count, most);
      // Five bytes a link at the most, so a cut list needs no more than that.
      const need = Math.min(long, kept * 5);
      if (at + need > b.length) {
        b = await this.read(this.bin, from + at, need, true);
        at = 0;
      }
      const ids = new Uint32Array(kept);
      let last = 0;
      for (let i = 0; i < kept; i++) ids[i] = last += num();
      return { count, ids };
    }
  }
}
