import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

/**
 * Packs every built file once, as small as it gets, right after the build. The server then hands out the
 * packed copy (serveStatic's `precompressed` in apps/server/src/app.ts) instead of packing it again for each
 * person.
 *
 *   bun apps/dashboard/pack.ts [folder]
 */
const folder = process.argv[2] ?? join(import.meta.dir, 'dist/assets');
const TEXT = /\.(js|css|svg|json|html|txt|wasm)$/;
/** Below this the packed copy saves less than one network packet. */
const SMALL = 1_000;
const pack = promisify(brotliCompress);

const names = (await readdir(folder, { recursive: true })).filter((n) => TEXT.test(n));
let before = 0;
let after = 0;
let packed = 0;
// Four at a time: the work runs beside the program, on as many cores as there are helpers for it.
const line = [...names];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let name = line.pop(); name; name = line.pop()) {
      const raw = await readFile(join(folder, name));
      if (raw.length < SMALL) continue;
      const small = await pack(raw, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length },
      });
      if (small.length > raw.length * 0.95) continue;
      await writeFile(join(folder, `${name}.br`), small);
      before += raw.length;
      after += small.length;
      packed++;
    }
  }),
);
console.log(`packed ${packed} files: ${(before / 1e6).toFixed(1)} MB to ${(after / 1e6).toFixed(1)} MB`);
