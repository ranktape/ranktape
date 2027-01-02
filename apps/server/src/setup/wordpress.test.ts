import { describe, expect, test } from 'bun:test';
import { inflateRawSync } from 'node:zlib';
import { crc32, wordpressZip, zipFiles } from './wordpress';

/** Reads a zip back the way any unzip tool does: from the directory at the end, then each file. */
function unzip(zip: Uint8Array): Map<string, string> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const size = v.getUint32(at + 20, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = new Uint8Array(inflateRawSync(zip.subarray(start, start + size)));
    expect(crc32(data)).toBe(v.getUint32(at + 16, true));
    out.set(name, new TextDecoder().decode(data));
    at += 46 + nameLen;
  }
  return out;
}

describe('the WordPress plugin download', () => {
  test('a zip any unzip tool reads back exactly', () => {
    const files = unzip(
      zipFiles([
        { name: 'a/one.txt', data: new TextEncoder().encode('hello ✓') },
        { name: 'a/two.php', data: new TextEncoder().encode('<?php echo 1;'.repeat(50)) },
      ]),
    );
    expect(files.get('a/one.txt')).toBe('hello ✓');
    expect(files.get('a/two.php')).toBe('<?php echo 1;'.repeat(50));
  });

  test('is one folder WordPress can install, already pointed at this server', () => {
    const zip = wordpressZip('https://rt.example');
    expect(zip).not.toBeNull();
    const files = unzip(zip!);
    expect([...files.keys()].every((n) => n.startsWith('ranktape/'))).toBe(true);
    const main = files.get('ranktape/ranktape.php')!;
    expect(main).toContain('Plugin Name:');
    expect(main).toContain("'server'       => 'https://rt.example'");
    expect(main).not.toContain('app.ranktape.com');
  });
});
