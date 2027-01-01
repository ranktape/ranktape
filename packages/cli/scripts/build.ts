import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const repo = join(root, '../..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const open = !(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { private?: boolean }).private;
const out = await Bun.build({
  entrypoints: [join(root, 'src/main.ts')],
  target: 'node',
  format: 'esm',
  outdir: dist,
  naming: 'ranktape.js',
  external: ['pdfkit'],
  minify: true,
  define: { 'process.env.RANKTAPE_FROM_NPM': JSON.stringify(open ? '1' : '') },
});
if (!out.success) {
  for (const log of out.logs) console.error(log);
  process.exit(1);
}
const file = join(dist, 'ranktape.js');
const code = readFileSync(file, 'utf8').replace(/^#!.*\n/, '');
writeFileSync(file, `#!/usr/bin/env node\n${code}`);
chmodSync(file, 0o755);

cpSync(join(repo, 'packages/report/fonts'), join(dist, 'fonts'), { recursive: true });
rmSync(join(root, 'skills'), { recursive: true, force: true });
cpSync(join(repo, 'skills'), join(root, 'skills'), { recursive: true });
for (const name of ['seo-brain', 'ranktape-grow']) {
  rmSync(join(repo, 'brain/skills', name), { recursive: true, force: true });
  cpSync(join(repo, 'skills', name), join(repo, 'brain/skills', name), { recursive: true });
}
const notice = [join(repo, 'packages/engine/NOTICE'), join(repo, 'NOTICE')].find((f) => existsSync(f));
if (notice) cpSync(notice, join(root, 'NOTICE'));
console.log(`Built ${file}`);
