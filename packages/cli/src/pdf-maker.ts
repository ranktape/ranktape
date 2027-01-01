import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { homeDir } from './project';
import { forShell, note } from './ui';
import { orElse, tell } from '@ranktape/engine';

export async function pdfMaker(): Promise<any> {
  const local = await import('pdfkit').catch(orElse(null, '[pdf] the PDF maker next to this CLI', 'this computer'));
  if (local) return local.default;
  const dir = join(homeDir(), 'pdf');
  const require_ = createRequire(join(dir, 'package.json'));
  const load = () => {
    const m = require_('pdfkit');
    return m.default ?? m;
  };
  try {
    return load();
  } catch (e) {
    tell('[pdf] the PDF maker fetched before', dir, e);
  }
  note('  Getting the PDF maker. First time only, about 15 seconds…');
  mkdirSync(dir, { recursive: true });
  const r = spawnSync(
    'npm',
    forShell(['install', 'pdfkit@^0.20.2', '--prefix', dir, '--no-audit', '--no-fund', '--silent']),
    { stdio: 'ignore', shell: process.platform === 'win32', timeout: 180_000 },
  );
  if (r.status !== 0) throw new Error("Couldn't download the PDF maker (is npm online?)");
  return load();
}
