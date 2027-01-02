import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { config } from '../config';

/**
 * The WordPress plugin as the zip WordPress's own "Upload Plugin" button takes. It's made here, from the
 * plugin's files, so it already points at this server: an owner uploads it, presses Activate, and the tag is
 * on every page. Nothing in it is secret (this server's address; the site's domain comes from WordPress
 * itself).
 */

const DIR = [
  join(import.meta.dir, '../../../../plugins/wordpress/ranktape'),
  join(process.cwd(), 'plugins/wordpress/ranktape'),
].find((d) => existsSync(d));

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A plain zip (deflate, no encryption, no zip64): small files only, which is all a plugin is. */
export function zipFiles(files: Array<{ name: string; data: Uint8Array }>, when = new Date()): Uint8Array {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
  const date = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const packed = new Uint8Array(deflateRawSync(f.data, { level: 9 }));
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true);
    l.setUint16(8, 8, true);
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, packed.length, true);
    l.setUint32(22, f.data.length, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 8, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, packed.length, true);
    c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, packed);
    centrals.push(central);
    offset += local.length + packed.length;
  }
  const dirSize = centrals.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, dirSize, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + end.length);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

let made: { server: string; zip: Uint8Array } | null = null;

/** The plugin, pointed at this server. Null if this copy of RankTape was installed without the plugin's files. */
export function wordpressZip(server = config.appUrl): Uint8Array | null {
  if (made?.server === server) return made.zip;
  if (!DIR) return null;
  const files = readdirSync(DIR)
    .filter((f) => /\.(php|txt)$/.test(f))
    .sort()
    .map((f) => ({
      name: `ranktape/${f}`,
      data: new TextEncoder().encode(readFileSync(join(DIR, f), 'utf8').replaceAll('https://app.ranktape.com', server)),
    }));
  made = { server, zip: zipFiles(files) };
  return made.zip;
}
