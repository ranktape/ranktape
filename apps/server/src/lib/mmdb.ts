/**
 * Reads a MaxMind DB file (".mmdb", format 2.0: https://maxmind.github.io/MaxMind-DB/), the shape free lists
 * of "which addresses are where" come in. The file is mapped, not loaded: 125 MB on disk costs a few MB of
 * memory, because only the pages a lookup touches are read, and the computer may drop them again whenever it
 * needs the room.
 */
export type Value = string | number | boolean | bigint | Uint8Array | null | Value[] | { [key: string]: Value };

const MARK = new Uint8Array([0xab, 0xcd, 0xef, ...new TextEncoder().encode('MaxMind.com')]);
const text = new TextDecoder();

export class Mmdb {
  readonly nodes: number;
  readonly bits: number;
  readonly version: number;
  readonly built: number;
  readonly kind: string;
  /** where the values start: the tree, then 16 empty bytes */
  private readonly data: number;
  private readonly v4: number;

  constructor(private readonly file: Uint8Array) {
    const at = lastMark(file);
    if (at < 0) throw new Error('not a MaxMind DB file');
    const meta = this.read(at + MARK.length, at + MARK.length)[0] as Record<string, Value>;
    this.nodes = Number(meta.node_count);
    this.bits = Number(meta.record_size);
    this.version = Number(meta.ip_version);
    this.built = Number(meta.build_epoch) * 1000;
    this.kind = String(meta.database_type ?? '');
    if (![24, 28, 32].includes(this.bits) || !(this.nodes > 0) || ![4, 6].includes(this.version))
      throw new Error('a MaxMind DB file of a kind this cannot read');
    this.data = (this.nodes * this.bits) / 4 + 16;
    if (this.data > at) throw new Error('a MaxMind DB file that was cut short');
    // In a list of the new long addresses, the old short ones live 96 zeros down.
    let n = 0;
    if (this.version === 6) for (let i = 0; i < 96 && n < this.nodes; i++) n = this.step(n, 0);
    this.v4 = n;
  }

  /** What the list says about an address, or null when it isn't in it (or isn't an address). */
  get(ip: string): Value | null {
    const b = bytesOf(ip);
    if (!b || (b.length === 16 && this.version === 4)) return null;
    let n = b.length === 4 ? this.v4 : 0;
    for (let i = 0; i < b.length * 8 && n < this.nodes; i++) n = this.step(n, (b[i >> 3]! >> (7 - (i & 7))) & 1);
    if (n <= this.nodes) return null;
    return this.read(this.data + (n - this.nodes) - 16, this.data)[0];
  }

  /** One turn in the tree: left on a 0, right on a 1. */
  private step(node: number, right: number): number {
    const f = this.file;
    const at = (node * this.bits) / 4;
    if (this.bits === 24) {
      const o = at + right * 3;
      return f[o]! * 65536 + f[o + 1]! * 256 + f[o + 2]!;
    }
    if (this.bits === 28) {
      const high = right ? f[at + 3]! & 15 : f[at + 3]! >> 4;
      const o = at + right * 4;
      return high * 16777216 + f[o]! * 65536 + f[o + 1]! * 256 + f[o + 2]!;
    }
    const o = at + right * 4;
    return f[o]! * 16777216 + f[o + 1]! * 65536 + f[o + 2]! * 256 + f[o + 3]!;
  }

  /** The value at `at`, and where the next one starts. Pointers count from `base`. */
  private read(at: number, base: number, deep = 0): [Value, number] {
    if (deep > 12) throw new Error('a MaxMind DB value nested too deep');
    const f = this.file;
    const control = f[at++]!;
    let type = control >> 5;
    if (type === 1) {
      const size = (control >> 3) & 3;
      let to = size === 3 ? 0 : control & 7;
      for (let i = 0; i <= size; i++) to = to * 256 + f[at++]!;
      to += size === 1 ? 2048 : size === 2 ? 526336 : 0;
      return [this.read(base + to, base, deep + 1)[0], at];
    }
    if (type === 0) type = 7 + f[at++]!;
    let size = control & 31;
    if (size > 28) {
      const more = size - 28;
      let n = 0;
      for (let i = 0; i < more; i++) n = n * 256 + f[at++]!;
      size = n + (more === 1 ? 29 : more === 2 ? 285 : 65821);
    }
    const end = at + size;
    if (type !== 7 && type !== 11 && type !== 14 && end > f.length)
      throw new Error('a MaxMind DB value past the end of the file');
    switch (type) {
      case 2:
        return [text.decode(f.subarray(at, end)), end];
      case 3:
        return [new DataView(f.buffer, f.byteOffset + at, 8).getFloat64(0), end];
      case 4:
        return [f.slice(at, end), end];
      case 5:
      case 6: {
        let n = 0;
        for (let i = at; i < end; i++) n = n * 256 + f[i]!;
        return [n, end];
      }
      case 7: {
        const map: Record<string, Value> = {};
        for (let i = 0; i < size; i++) {
          const [key, after] = this.read(at, base, deep + 1);
          const [value, next] = this.read(after, base, deep + 1);
          map[String(key)] = value;
          at = next;
        }
        return [map, at];
      }
      case 8: {
        let n = 0;
        for (let i = at; i < end; i++) n = n * 256 + f[i]!;
        return [size === 4 ? n | 0 : n, end];
      }
      case 9:
      case 10: {
        let n = 0n;
        for (let i = at; i < end; i++) n = n * 256n + BigInt(f[i]!);
        return [n, end];
      }
      case 11: {
        const list: Value[] = [];
        for (let i = 0; i < size; i++) {
          const [value, next] = this.read(at, base, deep + 1);
          list.push(value);
          at = next;
        }
        return [list, at];
      }
      case 14:
        return [size !== 0, at];
      case 15:
        return [new DataView(f.buffer, f.byteOffset + at, 4).getFloat32(0), end];
      default:
        throw new Error(`a MaxMind DB value of kind ${type}`);
    }
  }
}

/**
 * The description sits at the very end, after a mark: looked for backwards, in the last 128 KB as the format
 * says.
 */
function lastMark(f: Uint8Array): number {
  for (let i = f.length - MARK.length; i >= Math.max(0, f.length - 131_072); i--)
    if (MARK.every((b, k) => f[i + k] === b)) return i;
  return -1;
}

/** An address as its 4 or 16 bytes. An old one written the new way (::ffff:1.2.3.4) is the old one. */
export function bytesOf(ip: string): Uint8Array | null {
  const four = (s: string): number[] | null => {
    const p = s.split('.');
    return p.length === 4 && p.every((x) => /^\d{1,3}$/.test(x) && Number(x) < 256) ? p.map(Number) : null;
  };
  const s = ip.trim().replace(/%.*$/, '');
  if (!s.includes(':')) {
    const b = four(s);
    return b && new Uint8Array(b);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const words = (h: string): number[] | null => {
    const out: number[] = [];
    if (!h) return out;
    const parts = h.split(':');
    for (const [i, p] of parts.entries()) {
      const tail = i === parts.length - 1 && p.includes('.') ? four(p) : null;
      if (tail) out.push(tail[0]! * 256 + tail[1]!, tail[2]! * 256 + tail[3]!);
      else if (/^[0-9a-f]{1,4}$/i.test(p)) out.push(parseInt(p, 16));
      else return null;
    }
    return out;
  };
  const [a, b] = [words(halves[0]!), words(halves[1] ?? '')];
  if (!a || !b) return null;
  const gap = 8 - a.length - b.length;
  if (halves.length === 1 ? gap !== 0 : gap < 1) return null;
  const all = [...a, ...new Array<number>(gap).fill(0), ...b];
  const out = new Uint8Array(all.flatMap((w) => [w >> 8, w & 255]));
  return all.slice(0, 5).every((w) => w === 0) && all[5] === 0xffff ? out.slice(12) : out;
}
