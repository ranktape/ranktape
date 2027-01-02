/**
 * Opens what an export arrives in, with what every browser has built in: a ZIP, a .gz, or the plain file.
 * Nothing is held whole: each file inside is read as a stream.
 */
export interface Inside {
  name: string;
  bytes: () => ReadableStream<Uint8Array>;
}

const TEXT_LIMIT = 4_000_000_000;
const MOST_FILES = 5_000;
const u16 = (v: DataView, at: number) => v.getUint16(at, true);
const u32 = (v: DataView, at: number) => v.getUint32(at, true);
const view = async (b: Blob, from: number, to: number) => new DataView(await b.slice(from, to).arrayBuffer());

/** Bytes unpacked, with an end: a small file that opens into terabytes is somebody's joke. */
function opened(raw: Blob, how: 'gzip' | 'deflate-raw'): ReadableStream<Uint8Array> {
  let n = 0;
  return (raw.stream() as ReadableStream<Uint8Array>)
    .pipeThrough(new DecompressionStream(how) as unknown as TransformStream<Uint8Array, Uint8Array>)
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          n += chunk.length;
          if (n > TEXT_LIMIT) throw new Error('This file opens into more than we can read.');
          out.enqueue(chunk);
        },
      }),
    );
}

/** The files in a ZIP, from the list at its end. */
async function unzip(file: Blob): Promise<Inside[]> {
  // The list's address stands in the last 22 bytes, or a little earlier when the ZIP carries a comment.
  const tailAt = Math.max(0, file.size - 65_557);
  const tail = await view(file, tailAt, file.size);
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--)
    if (u32(tail, i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error('This ZIP is cut short. Download it again.');
  const count = u16(tail, end + 10);
  const size = u32(tail, end + 12);
  const start = u32(tail, end + 16);
  if (count > MOST_FILES || size > 20_000_000 || start + size > file.size) throw new Error("This ZIP can't be read.");
  const list = await view(file, start, start + size);
  const out: Inside[] = [];
  for (let at = 0, i = 0; i < count && at + 46 <= list.byteLength; i++) {
    if (u32(list, at) !== 0x02014b50) throw new Error("This ZIP can't be read.");
    const flags = u16(list, at + 8);
    const method = u16(list, at + 10);
    let packed = u32(list, at + 20);
    let whole = u32(list, at + 24);
    const [nameLen, extraLen, noteLen] = [u16(list, at + 28), u16(list, at + 30), u16(list, at + 32)];
    let head = u32(list, at + 42);
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, list.byteOffset + at + 46, nameLen));
    // Sizes over four gigabytes, or not known while it was written, stand in an extra field.
    for (let x = at + 46 + nameLen, stop = x + extraLen; x + 4 <= stop; x += 4 + u16(list, x + 2)) {
      if (u16(list, x) !== 1) continue;
      let p = x + 4;
      const big = () => ((p += 8), Number(list.getBigUint64(p - 8, true)));
      if (whole === 0xffffffff) whole = big();
      if (packed === 0xffffffff) packed = big();
      if (head === 0xffffffff) head = big();
    }
    at += 46 + nameLen + extraLen + noteLen;
    // Folders, and the shadow copies a Mac puts beside each file.
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\._/.test(name)) continue;
    out.push({
      name: name.split('/').pop()!,
      bytes: () => {
        let inner: ReadableStreamDefaultReader<Uint8Array> | null = null;
        return new ReadableStream<Uint8Array>({
          async pull(ctl) {
            if (!inner) {
              if (flags & 1) throw new Error('This ZIP has a password. Open it first, then bring the file inside.');
              if (method !== 0 && method !== 8)
                throw new Error("This ZIP is packed in a way we can't open. Unpack it first.");
              const h = await view(file, head, head + 30);
              const from = head + 30 + u16(h, 26) + u16(h, 28);
              const raw = file.slice(from, from + packed);
              inner = (
                method === 8 ? opened(raw, 'deflate-raw') : (raw.stream() as ReadableStream<Uint8Array>)
              ).getReader();
            }
            const r = await inner.read();
            if (r.done) ctl.close();
            else ctl.enqueue(r.value);
          },
          cancel: (why) => inner?.cancel(why),
        });
      },
    });
  }
  return out;
}

export async function unpack(file: Blob, name: string): Promise<Inside[]> {
  const b = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (b[0] === 0x50 && b[1] === 0x4b) return unzip(file);
  if (b[0] === 0x1f && b[1] === 0x8b) return [{ name: name.replace(/\.gz$/i, ''), bytes: () => opened(file, 'gzip') }];
  return [{ name, bytes: () => file.stream() as ReadableStream<Uint8Array> }];
}

/** The text in it, a piece at a time. Matomo writes for Excel, in 16-bit letters; everybody else in UTF-8. */
export async function* textOf(bytes: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const from = bytes.getReader();
  let dec: TextDecoder | null = null;
  let first: Uint8Array = new Uint8Array(0);
  try {
    for (;;) {
      const { done, value } = await from.read();
      if (!dec) {
        // Two letters tell which it is, and the first piece can be shorter than that.
        const both = new Uint8Array(first.length + (value?.length ?? 0));
        both.set(first);
        if (value) both.set(value, first.length);
        first = both;
        if (first.length < 2 && !done) continue;
        dec = new TextDecoder(
          first[0] === 0xff && first[1] === 0xfe
            ? 'utf-16le'
            : first[0] === 0xfe && first[1] === 0xff
              ? 'utf-16be'
              : 'utf-8',
        );
        yield dec.decode(first, { stream: !done });
      } else yield dec.decode(value ?? new Uint8Array(0), { stream: !done });
      if (done) return;
    }
  } finally {
    await from.cancel().catch(() => undefined);
  }
}
