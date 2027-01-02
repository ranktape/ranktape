import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { KEEP, LINKS_TOGETHER, packCount, packShare, Scale, TOGETHER, type Meta } from './book';
import { fileOf, lines, unpacked, type Options } from './read';

/**
 * Makes the book (book.ts) from Common Crawl's three files, on a small server: the memory it takes doesn't
 * grow with the map, and the 8 GB of room it sorts in are given back at the end.
 *
 *   1. names   the list of websites, packed as it streams by
 *   2. places  the ranks come in their own order, so they are dealt into about 250 heaps by name, and each heap is put in
 *              the map's order alone
 *   3. links   they come sorted by the website that gives them. Dealt by the one that gets them, then each heap is sorted
 *
 * Every finished step and every sorted heap is noted, so a program that was stopped goes on from there.
 * Nothing is used until the last file is whole.
 */

const TAB = 9;
const LINE = 10;
/**
 * Websites in one heap: 2^19, about half a million. With the 12 bits of what a link adds, a link fits in 4
 * bytes.
 */
const BITS = 19;

export interface BuildOptions extends Options {
  /** the folder the books are kept in */
  home: string;
  keep?: number;
  /** links put in order together (tests make it small) */
  sorted?: number;
  /** websites in a heap, as a power of two, 8 to 19 (tests make it small, to have several) */
  bits?: number;
  say?: (what: string) => void;
}

/**
 * Bytes gathered up and written in big pieces. `need` makes room; then the caller writes at `at` and moves it
 * on. No object is made for a write: a billion small ones took 1.8 GB of memory before the rubbish was
 * fetched.
 */
class Out {
  buf: Uint8Array;
  at = 0;
  private before = 0;
  private fd: number;
  /** `after`: go on from there in a file that was begun before, and forget what came later. */
  constructor(path: string, size = 1 << 20, after = 0) {
    this.fd = openSync(path, after ? 'r+' : 'w');
    if (after) ftruncateSync(this.fd, after);
    this.before = after;
    this.buf = new Uint8Array(size);
  }
  get written(): number {
    return this.before + this.at;
  }
  need(n: number): void {
    if (this.at + n > this.buf.length) this.flush();
    if (n > this.buf.length) this.buf = new Uint8Array(n);
  }
  put(b: Uint8Array): void {
    this.need(b.length);
    this.buf.set(b, this.at);
    this.at += b.length;
  }
  flush(): void {
    let done = 0;
    while (done < this.at) done += writeSync(this.fd, this.buf, done, this.at - done, this.before + done);
    this.before += this.at;
    this.at = 0;
  }
  close(): void {
    this.flush();
    closeSync(this.fd);
  }
}

class Grown {
  data = new Uint32Array(1 << 16);
  length = 0;
  push(n: number): void {
    if (this.length === this.data.length) {
      const more = new Uint32Array(this.data.length * 2);
      more.set(this.data);
      this.data = more;
    }
    this.data[this.length++] = n;
  }
}

/** Four bytes, smallest first. Written out: a DataView for each of a billion links is a minute of rubbish. */
function put4(b: Uint8Array, at: number, n: number): void {
  b[at] = n & 255;
  b[at + 1] = (n >>> 8) & 255;
  b[at + 2] = (n >>> 16) & 255;
  b[at + 3] = n >>> 24;
}
const get4 = (b: Uint8Array, at: number): number =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

const bytes = (a: Uint32Array | Float64Array | Uint16Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** Two hashes of a name, in one walk. Together 64 bits: two names of one heap never meet in practice. */
const hash = new Uint32Array(2);
function hashOf(b: Uint8Array, from: number, to: number): void {
  let h = 0x811c9dc5;
  let g = 0x9747b28c;
  for (let i = from; i < to; i++) {
    const c = b[i]!;
    h = Math.imul(h ^ c, 0x01000193);
    g = Math.imul(g + c, 0x5bd1e995) ^ (g >>> 13);
  }
  hash[0] = h;
  hash[1] = g ^ (g >>> 15);
}

/** How many websites, and the name each heap starts with. */
interface Shape {
  sites: number;
  heaps: string[];
}

async function writeNames(dir: string, map: string, o: BuildOptions): Promise<Shape> {
  const HEAP = 1 << (o.bits ?? BITS);
  const out = new Out(join(dir, 'names.bin'));
  const offsets = new Grown();
  const starts = new Grown();
  let firsts = new Uint8Array(1 << 20);
  let firstBytes = 0;
  const heaps: string[] = [];
  const block = new Uint8Array(TOGETHER * 260);
  const last = new Uint8Array(260);
  let lastLong = -1;
  let fill = 0;
  let held = 0;
  let id = 0;
  const pack = () => {
    offsets.push(out.written);
    // No line end after the last name of a block.
    out.put(Bun.deflateSync(block.subarray(0, fill - 1), { level: 6, library: 'libdeflate' }));
    fill = 0;
    held = 0;
  };
  for await (const b of lines(unpacked(fileOf(map, 'vertices', o), o))) {
    for (let i = 0; i < b.length; i++) {
      let n = 0;
      for (; b[i] !== TAB; i++) n = n * 10 + b[i]! - 48;
      const from = ++i;
      while (b[i] !== TAB && b[i] !== LINE) i++;
      const to = i;
      while (b[i] !== LINE) i++;
      if (n !== id) throw new Error(`the websites are not numbered in order: ${n} came after ${id - 1}`);
      if (to - from > 255 || to === from) throw new Error(`website ${id} has a name of ${to - from} letters`);
      // Found again by halving, so every name must come after the one before.
      let k = 0;
      const long = to - from;
      while (k < long && k < lastLong && b[from + k] === last[k]) k++;
      if (lastLong >= 0 && !(k === lastLong ? long > lastLong : k < long && b[from + k]! > last[k]!))
        throw new Error(`the names are not in order at ${id}`);
      for (; k < long; k++) last[k] = b[from + k]!;
      lastLong = long;
      if (!held) {
        starts.push(firstBytes);
        if (firstBytes + long > firsts.length) {
          const more = new Uint8Array(firsts.length * 2);
          more.set(firsts);
          firsts = more;
        }
        firsts.set(b.subarray(from, to), firstBytes);
        firstBytes += long;
        if (id % HEAP === 0) heaps.push(new TextDecoder('latin1').decode(b.subarray(from, to)));
      }
      for (let k = from; k < to; k++) block[fill++] = b[k]!;
      block[fill++] = LINE;
      id++;
      if (++held === TOGETHER) pack();
    }
  }
  if (held) pack();
  offsets.push(out.written);
  starts.push(firstBytes);
  out.close();
  if (!id) throw new Error('the list of websites came empty');
  if (out.written > 0xffffffff) throw new Error('the names take more than 4 GB: names.idx needs bigger numbers');
  const idx = new Out(join(dir, 'names.idx'));
  idx.put(bytes(offsets.data.subarray(0, offsets.length)));
  idx.put(bytes(starts.data.subarray(0, starts.length)));
  idx.put(firsts.subarray(0, firstBytes));
  idx.close();
  return { sites: id, heaps };
}

/**
 * The places worth writing down with their score: all of the first thousand, then one every thousandth part
 * further.
 */
function markPlaces(sites: number): Set<number> {
  const marks = new Set<number>([sites]);
  for (let p = 1; p <= sites; p = Math.max(p + 1, Math.floor(p * 1.001))) marks.add(p);
  return marks;
}

async function writePlaces(dir: string, map: string, shape: Shape, o: BuildOptions): Promise<Array<[number, number]>> {
  const HEAP = 1 << (o.bits ?? BITS);
  const enc = new TextEncoder();
  const doors = shape.heaps.map((h) => enc.encode(h));
  const outs = doors.map((_, h) => new Out(join(dir, `heap-${h}`), 1 << 16));
  const marks = markPlaces(shape.sites);
  const isMark = new Uint8Array((shape.sites >> 3) + 2);
  for (const p of marks) isMark[p >> 3]! |= 1 << (p & 7);
  const worth: Array<[number, number]> = [];
  const dec = new TextDecoder('latin1');
  let rows = 0;
  for await (const b of lines(unpacked(fileOf(map, 'ranks', o), o))) {
    for (let i = 0; i < b.length; i++) {
      const start = i;
      let tab = 0;
      let place = 0;
      let val = 0;
      let from = 0;
      let to = 0;
      for (; b[i] !== LINE; i++) {
        const c = b[i]!;
        if (c === TAB) {
          tab++;
          if (tab === 3) val = i + 1;
          else if (tab === 4) from = i + 1;
          else if (tab === 5) to = i;
        } else if (tab === 2) place = place * 10 + c - 48;
      }
      if (b[start] === 35) continue;
      if (!to) to = i;
      if (!from || !place || place > shape.sites)
        throw new Error(
          `a line of the ranks can't be read: ${dec.decode(b.subarray(start, Math.min(i, start + 120)))}`,
        );
      rows++;
      if (isMark[place >> 3]! & (1 << (place & 7))) worth.push([place, Number(dec.decode(b.subarray(val, from - 1)))]);
      // Which heap: the last door that isn't after this name.
      let lo = 0;
      let hi = doors.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        const d = doors[mid]!;
        let k = 0;
        while (k < d.length && from + k < to && d[k] === b[from + k]) k++;
        const after = k === d.length ? false : from + k === to ? true : d[k]! > b[from + k]!;
        if (after) hi = mid - 1;
        else lo = mid;
      }
      hashOf(b, from, to);
      const out = outs[lo]!;
      out.need(12);
      put4(out.buf, out.at, hash[0]!);
      put4(out.buf, out.at + 4, hash[1]!);
      put4(out.buf, out.at + 8, place);
      out.at += 12;
    }
  }
  for (const f of outs) f.close();
  if (rows !== shape.sites)
    throw new Error(`${rows} websites have a place and ${shape.sites} have a name: the files don't belong together`);
  o.say?.('places dealt');

  const idx = readFileSync(join(dir, 'names.idx'));
  const blocks = Math.ceil(shape.sites / TOGETHER);
  const offsets = new Uint32Array(idx.buffer.slice(idx.byteOffset, idx.byteOffset + (blocks + 1) * 4));
  const names = openSync(join(dir, 'names.bin'), 'r');
  const out = new Out(join(dir, 'place.bin'));
  const table = new Int32Array(HEAP * 2);
  for (let h = 0; h < outs.length; h++) {
    const path = join(dir, `heap-${h}`);
    const raw = readFileSync(path);
    const rec = new Uint32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const many = rec.length / 3;
    const here = Math.min(HEAP, shape.sites - h * HEAP);
    if (many !== here) throw new Error(`heap ${h} got ${many} places for ${here} websites`);
    table.fill(-1);
    const mask = table.length - 1;
    for (let r = 0; r < many; r++) {
      let s = rec[r * 3]! & mask;
      while (table[s]! >= 0) s = (s + 1) & mask;
      table[s] = r;
    }
    for (let n = (h * HEAP) / TOGETHER; n < Math.ceil((h * HEAP + here) / TOGETHER); n++) {
      const packed = new Uint8Array(offsets[n + 1]! - offsets[n]!);
      readSync(names, packed, 0, packed.length, offsets[n]!);
      const b = Bun.inflateSync(packed);
      for (let i = 0; i <= b.length; i++) {
        const from = i;
        while (i < b.length && b[i] !== LINE) i++;
        hashOf(b, from, i);
        let s = hash[0]! & mask;
        while (table[s]! >= 0 && (rec[table[s]! * 3] !== hash[0] || rec[table[s]! * 3 + 1] !== hash[1]))
          s = (s + 1) & mask;
        if (table[s]! < 0) throw new Error(`no place for ${new TextDecoder().decode(b.subarray(from, i))}`);
        out.need(4);
        put4(out.buf, out.at, rec[table[s]! * 3 + 2]!);
        out.at += 4;
      }
    }
    rmSync(path);
  }
  closeSync(names);
  out.close();
  return worth.sort((a, b) => a[0] - b[0]);
}

/** Deal every link to the heap of the website that gets it. */
async function dealLinks(dir: string, map: string, shape: Shape, scale: Scale, o: BuildOptions): Promise<number> {
  const bits = o.bits ?? BITS;
  const HEAP = 1 << bits;
  const heaps = shape.heaps.length;
  const outs = Array.from({ length: heaps }, (_, h) => new Out(join(dir, `heap-${h}`), 1 << 16));
  const lastFrom = new Uint32Array(heaps);
  const gives = new Out(join(dir, 'gives.bin'));
  const places = openSync(join(dir, 'place.bin'), 'r');
  const page = new Uint32Array(1 << 18);
  let pageAt = -1;
  const placeOf = (id: number) => {
    const n = id >>> 18;
    if (n !== pageAt) {
      readSync(places, bytes(page), 0, page.byteLength, n * page.byteLength);
      pageAt = n;
    }
    return page[id & (page.length - 1)]!;
  };
  let to = new Uint32Array(1 << 16);
  let many = 0;
  let from = 0;
  let next = 0;
  let links = 0;
  const countGiven = (id: number, count: number) => {
    for (; next < id; next++) {
      gives.need(2);
      gives.buf[gives.at++] = 0;
      gives.buf[gives.at++] = 0;
    }
    const p = packCount(count);
    gives.need(2);
    gives.buf[gives.at++] = p & 255;
    gives.buf[gives.at++] = p >> 8;
    next++;
  };
  /** One website's links have all come. */
  const settle = () => {
    if (!many) return;
    countGiven(from, many);
    const code = packShare(scale.scoreAt(placeOf(from)) / many);
    for (let k = 0; k < many; k++) {
      const t = to[k]!;
      const h = t >>> bits;
      const f = outs[h]!;
      f.need(9);
      const b = f.buf;
      let at = f.at;
      let d = from - lastFrom[h]!;
      while (d > 127) {
        b[at++] = (d & 127) | 128;
        d >>>= 7;
      }
      b[at++] = d;
      put4(b, at, ((t & (HEAP - 1)) << 12) | code);
      f.at = at + 4;
      lastFrom[h] = from;
    }
    links += many;
    many = 0;
  };
  let num = 0;
  let source = 0;
  let said = 0;
  for await (const b of unpacked(fileOf(map, 'edges', o), o)) {
    for (let i = 0; i < b.length; i++) {
      const c = b[i]!;
      if (c >= 48) num = num * 10 + c - 48;
      else if (c === TAB) {
        source = num;
        num = 0;
      } else if (c === LINE) {
        if (source !== from) {
          if (source < from) throw new Error('the links are not in order');
          settle();
          from = source;
        }
        if (num >= shape.sites || source >= shape.sites)
          throw new Error(`a link names website ${Math.max(num, source)} of ${shape.sites}`);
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
      o.say?.(`links ${links}`);
    }
  }
  settle();
  while (next < shape.sites) countGiven(next, 0);
  gives.close();
  closeSync(places);
  for (const f of outs) f.close();
  if (!links) throw new Error('the list of links came empty');
  return links;
}

/** Links read back together, and links put in order together: 64 MB of numbers, whatever a heap holds. */
const PIECE = 1 << 16;
const SORTED = 1 << 23;

/**
 * A heap read back a piece at a time. The biggest holds 59 million links (Google's), more than the server has
 * memory for.
 */
class Heap {
  readonly from = new Uint32Array(PIECE);
  readonly val = new Uint32Array(PIECE);
  private buf = new Uint8Array(PIECE * 9);
  private fd = -1;
  private left = 0;
  private last = 0;
  start(path: string): void {
    this.fd = openSync(path, 'r');
    this.left = 0;
    this.last = 0;
  }
  /** How many more are in `from` and `val`. None: the heap is read, and closed. */
  next(): number {
    const b = this.buf;
    let end = this.left;
    while (end < b.length) {
      const got = readSync(this.fd, b, end, b.length - end, null);
      if (!got) break;
      end += got;
    }
    let i = 0;
    let n = 0;
    while (n < PIECE && i < end) {
      let d = 0;
      let shift = 0;
      while (b[i]! > 127) {
        d |= (b[i++]! & 127) << shift;
        shift += 7;
      }
      d |= b[i++]! << shift;
      this.last += d >>> 0;
      this.from[n] = this.last;
      this.val[n++] = get4(b, i);
      i += 4;
    }
    if (i > end) throw new Error('a heap ends in the middle of a link');
    // A link takes nine bytes at most, so a full buffer always gives a whole piece and what is over waits for
    // the next.
    b.copyWithin(0, i, end);
    this.left = end - i;
    if (!n) closeSync(this.fd);
    return n;
  }
}

/** How many heaps are sorted, and how long links.bin and links.idx were after the last of them. */
interface Sorted {
  heaps: number;
  bytes: number;
  marks: number;
}

/** Sort each heap: for every website, who links to it, those that add most first. */
function sortLinks(
  dir: string,
  shape: Shape,
  keep: number,
  had: Sorted,
  note: (s: Sorted) => void,
  o: BuildOptions,
): void {
  const HEAP = 1 << (o.bits ?? BITS);
  const out = new Out(join(dir, 'links.bin'), 1 << 21, had.bytes);
  const idx = new Out(join(dir, 'links.idx'), 1 << 16, had.marks);
  const mark = new Float64Array(1);
  const count = new Uint32Array(HEAP);
  const at = new Uint32Array(HEAP);
  const giant = new Int32Array(HEAP);
  const most = o.sorted ?? SORTED;
  let list = new Float64Array(1 << 16);
  const heap = new Heap();
  const { from, val } = heap;
  const TOP = 2 ** 28;
  for (let h = had.heaps; h < shape.heaps.length; h++) {
    const path = join(dir, `heap-${h}`);
    const here = Math.min(HEAP, shape.sites - h * HEAP);
    count.fill(0);
    heap.start(path);
    for (let n; (n = heap.next()); ) for (let i = 0; i < n; i++) count[val[i]! >>> 12]!++;
    // Only giants have more than we keep. For them, the least a link must add to stay.
    giant.fill(-1);
    let giants = 0;
    for (let t = 0; t < here; t++) if (count[t]! > keep) giant[t] = giants++;
    const least = new Uint16Array(giants);
    const atLeast = new Uint32Array(giants);
    if (giants) {
      const hist = new Uint32Array(giants * 4096);
      heap.start(path);
      for (let n; (n = heap.next()); )
        for (let i = 0; i < n; i++) {
          const v = val[i]!;
          const g = giant[v >>> 12]!;
          if (g >= 0) hist[g * 4096 + (v & 4095)]!++;
        }
      for (let g = 0; g < giants; g++) {
        let room = keep;
        let c = 4095;
        while (hist[g * 4096 + c]! <= room) room -= hist[g * 4096 + c--]!;
        least[g] = c;
        atLeast[g] = room;
      }
    }
    // As many websites at a time as there is room for their links. Most heaps are done in one go.
    for (let lo = 0, hi = 0; lo < here; lo = hi) {
      let total = 0;
      for (; hi < here; hi++) {
        const n = Math.min(count[hi]!, keep);
        if (hi > lo && total + n > most) break;
        at[hi] = total;
        total += n;
      }
      if (total > list.length) list = new Float64Array(Math.max(total, Math.min(most, list.length * 2)));
      const filled = at.slice(lo, hi);
      heap.start(path);
      for (let n; (n = heap.next()); )
        for (let i = 0; i < n; i++) {
          const v = val[i]!;
          const t = v >>> 12;
          if (t < lo || t >= hi) continue;
          const code = v & 4095;
          const g = giant[t]!;
          if (g >= 0) {
            if (code < least[g]!) continue;
            if (code === least[g]!) {
              if (!atLeast[g]!) continue;
              atLeast[g]!--;
            }
          }
          // One number for each link: what it adds, then the smaller website number first. 40 bits, exact in
          // a double.
          list[filled[t - lo]!++] = code * TOP + (TOP - 1 - from[i]!);
        }
      for (let t = lo; t < hi; t++) {
        if ((h * HEAP + t) % LINKS_TOGETHER === 0) {
          mark[0] = out.written;
          idx.put(bytes(mark));
        }
        const s = at[t]!;
        const e = s + Math.min(count[t]!, keep);
        if (filled[t - lo] !== e)
          throw new Error(`website ${h * HEAP + t} got ${filled[t - lo]! - s} links of ${e - s}`);
        if (e - s > 24) list.subarray(s, e).sort();
        else
          for (let i = s + 1; i < e; i++) {
            const x = list[i]!;
            let j = i - 1;
            for (; j >= s && list[j]! > x; j--) list[j + 1] = list[j]!;
            list[j + 1] = x;
          }
        out.need(5 + (e - s) * 5);
        const w = out.buf;
        let k = out.at;
        let n = count[t]!;
        while (n > 127) {
          w[k++] = (n & 127) | 128;
          n >>>= 7;
        }
        w[k++] = n;
        for (let i = e - 1; i >= s; i--) {
          const code = Math.floor(list[i]! / TOP);
          const id = TOP - 1 - (list[i]! - code * TOP);
          w[k++] = code >> 4;
          w[k++] = ((code & 15) << 4) | (id >>> 24);
          w[k++] = (id >>> 16) & 255;
          w[k++] = (id >>> 8) & 255;
          w[k++] = id & 255;
        }
        out.at = k;
      }
    }
    out.flush();
    idx.flush();
    // Noted first, then the heap goes: a program stopped here (a new version of the app starts) loses one
    // heap's work.
    note({ heaps: h + 1, bytes: out.written, marks: idx.written });
    rmSync(path, { force: true });
    if (h % 16 === 0) o.say?.(`heap ${h} of ${shape.heaps.length}`);
  }
  mark[0] = out.written;
  // Twice, so the last mark always has one after it.
  idx.put(bytes(mark));
  idx.put(bytes(mark));
  out.close();
  idx.close();
}

export async function buildBook(map: string, o: BuildOptions): Promise<Meta> {
  const say = o.say ?? (() => {});
  const done = join(o.home, map);
  if (existsSync(join(done, 'meta.json'))) return JSON.parse(readFileSync(join(done, 'meta.json'), 'utf8')) as Meta;
  const dir = `${done}.making`;
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  // What is finished. A step that broke off starts again from its beginning, over what it left.
  const notes = join(dir, 'notes.json');
  type Notes = { shape?: Shape; marks?: Array<[number, number]>; links?: number; sorted?: Sorted; spent?: number };
  const had: Notes = existsSync(notes) ? (JSON.parse(readFileSync(notes, 'utf8')) as Notes) : {};
  let since = started;
  const note = (n: Notes) => {
    Object.assign(had, n, { spent: (had.spent ?? 0) + Date.now() - since });
    since = Date.now();
    writeFileSync(`${notes}.new`, JSON.stringify(had));
    renameSync(`${notes}.new`, notes);
  };
  if (!had.shape) note({ shape: await writeNames(dir, map, o) });
  say(`names ${had.shape!.sites}`);
  if (!had.marks) note({ marks: await writePlaces(dir, map, had.shape!, o) });
  say(`places ${had.marks!.length}`);
  const base = had.marks!.at(-1)![1];
  if (had.links === undefined)
    note({ links: await dealLinks(dir, map, had.shape!, new Scale(had.marks!, base, had.shape!.sites), o) });
  say(`links ${had.links}`);
  sortLinks(
    dir,
    had.shape!,
    o.keep ?? KEEP,
    had.sorted ?? { heaps: 0, bytes: 0, marks: 0 },
    (sorted) => note({ sorted }),
    o,
  );
  const meta: Meta = {
    v: 1,
    map,
    sites: had.shape!.sites,
    links: had.links!,
    keep: o.keep ?? KEEP,
    at: Date.now(),
    tookS: Math.round(((had.spent ?? 0) + Date.now() - since) / 1000),
    base,
    marks: had.marks!,
  };
  // Whole files, or no book: each is as long as the number of websites says.
  const long = (f: string) => statSync(join(dir, f)).size;
  if (long('place.bin') !== meta.sites * 4 || long('gives.bin') !== meta.sites * 2)
    throw new Error(`the book of ${map} came out short`);
  rmSync(notes, { force: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  renameSync(dir, done);
  return meta;
}
