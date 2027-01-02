/**
 * Builds the `ranktape` CLI and packs it as an npm tarball the server hands out at /cli/ranktape.tgz, so `npx
 * --yes https://<server>/cli/ranktape.tgz setup` works without anything being published on npm.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(import.meta.dir, '../packages/cli');
const run = (cmd: string[], cwd = dir) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd.join(' ')} failed`);
  return r.stdout;
};
run(['bun', 'run', 'scripts/build.ts']);
for (const f of readdirSync(dir)) if (f.endsWith('.tgz')) rmSync(join(dir, f));
run(['bun', 'pm', 'pack', '--quiet', '--ignore-scripts']);
const tgz = readdirSync(dir).find((f) => f.endsWith('.tgz'));
if (!tgz) throw new Error('packing made no tarball');
renameSync(join(dir, tgz), join(dir, 'ranktape-cli.tgz'));
console.log(`Packed ${join(dir, 'ranktape-cli.tgz')}`);
