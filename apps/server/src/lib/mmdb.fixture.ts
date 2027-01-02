import type { Value } from './mmdb';

/** Writes a small MaxMind DB file, for tests: the format's own description, followed the other way round. */
const utf8 = new TextEncoder();
const bytes = (n: number, size: number) =>
  Array.from({ length: size }, (_, i) => Math.floor(n / 256 ** (size - 1 - i)) % 256);
const head = (type: number, size: number): number[] => {
  const [low, more] = size < 29 ? [size, []] : size < 285 ? [29, [size - 29]] : [30, bytes(size - 285, 2)];
  return type < 8 ? [(type << 5) | low, ...more] : [low, type - 7, ...more];
};
function write(v: Value): number[] {
  if (typeof v === 'string') return [...head(2, utf8.encode(v).length), ...utf8.encode(v)];
  if (typeof v === 'boolean') return head(14, v ? 1 : 0);
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 0) {
      const size = v === 0 ? 0 : Math.ceil(Math.log2(v + 1) / 8);
      return [...head(6, size), ...bytes(v, size)];
    }
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v);
    return [...head(3, 8), ...b];
  }
  if (Array.isArray(v)) return [...head(11, v.length), ...v.flatMap(write)];
  const map = Object.entries(v as Record<string, Value>);
  return [...head(7, map.length), ...map.flatMap(([k, x]) => [...write(k), ...write(x)])];
}

/**
 * `nets`: "8.8.8.0/24" or "2405:201::/32" (as 32 hex digits and a length), each with its value. The same
 * value twice is a pointer.
 */
export function mmdbOf(nets: Array<{ bits: string; value: Value }>, record: 24 | 28 | 32 = 28): Uint8Array {
  type Node = [number, number];
  const EMPTY = -1;
  const tree: Node[] = [[EMPTY, EMPTY]];
  const data: number[] = [];
  const at = new Map<string, number>();
  const leaves: Array<[number, number, number]> = [];
  for (const { bits, value } of nets) {
    const key = JSON.stringify(value);
    if (!at.has(key)) {
      at.set(key, data.length);
      data.push(...write(value));
    }
    let n = 0;
    for (const [i, bit] of [...bits].entries()) {
      const side = Number(bit) as 0 | 1;
      if (i === bits.length - 1) leaves.push([n, side, at.get(key)!]);
      else {
        if (tree[n]![side] === EMPTY) {
          tree.push([EMPTY, EMPTY]);
          tree[n]![side] = tree.length - 1;
        }
        n = tree[n]![side]!;
      }
    }
  }
  const count = tree.length;
  for (const node of tree) for (const s of [0, 1] as const) if (node[s] === EMPTY) node[s] = count;
  for (const [n, side, off] of leaves) tree[n]![side] = count + 16 + off;
  const out = tree.flatMap(([l, r]) =>
    record === 28
      ? [...bytes(l % 2 ** 24, 3), (Math.floor(l / 2 ** 24) << 4) | Math.floor(r / 2 ** 24), ...bytes(r % 2 ** 24, 3)]
      : [...bytes(l, record / 8), ...bytes(r, record / 8)],
  );
  const about = write({
    node_count: count,
    record_size: record,
    ip_version: 6,
    build_epoch: 1_796_083_200,
    database_type: 'Test',
    binary_format_major_version: 2,
  });
  return new Uint8Array([
    ...out,
    ...new Array<number>(16).fill(0),
    ...data,
    0xab,
    0xcd,
    0xef,
    ...utf8.encode('MaxMind.com'),
    ...about,
  ]);
}

/** An old address and its length, as the bits it has in a list of the new ones (96 zeros first). */
export const v4 = (net: string): string => {
  const [ip, len] = net.split('/');
  return (
    '0'.repeat(96) +
    ip!
      .split('.')
      .map((x) => Number(x).toString(2).padStart(8, '0'))
      .join('')
      .slice(0, Number(len))
  );
};
export const v6 = (hex: string, len: number): string =>
  [...hex]
    .map((h) => parseInt(h, 16).toString(2).padStart(4, '0'))
    .join('')
    .padEnd(128, '0')
    .slice(0, len);
