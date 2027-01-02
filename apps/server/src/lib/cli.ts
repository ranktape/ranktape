import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { tell } from './fellback';
import { config } from '../config';

let cached = { mtime: -1, version: '' };

/**
 * A short fingerprint of the CLI this server hands out. It goes in the download address because npx keeps
 * whatever it once fetched from an address: a new address is the only way an AI gets a newer CLI.
 */
function cliVersion(): string {
  try {
    const mtime = statSync(config.cliTarball).mtimeMs;
    if (mtime !== cached.mtime)
      cached = {
        mtime,
        version: createHash('sha256').update(readFileSync(config.cliTarball)).digest('hex').slice(0, 10),
      };
    return cached.version;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      tell('[cli] reading the command-line download', config.cliTarball, e);
    return '';
  }
}

/** The download address names this: ranktape.tgz, or ranktape-<fingerprint>.tgz. */
export const CLI_FILE = /^ranktape(-[a-f0-9]{6,40})?\.tgz$/;

/**
 * The command that runs our CLI from this server, for copy-a-line boxes and advice to AIs. `ranktape` isn't
 * on npm until CLI_ON_NPM=1, so until then a bare `npx ranktape` fails with an npm error: the server hands
 * out its own copy instead.
 */
export function cliCommand(): string {
  const app = config.appUrl;
  if (config.cliOnNpm) return app === 'https://app.ranktape.com' ? 'npx ranktape' : `RANKTAPE_URL=${app} npx ranktape`;
  const v = cliVersion();
  // Each version has its own address, so the copy npm already saved is always the right one. Without this
  // flag npx downloads the whole CLI again for every command: slow, and an AI running a few in a row gets its
  // computer blocked.
  return v ? `npx --yes --prefer-offline ${app}/cli/ranktape-${v}.tgz` : `npx --yes ${app}/cli/ranktape.tgz`;
}

/**
 * Does a line need `--app` to find its server? A copy downloaded from an https address knows where it came
 * from: npx writes that address in its cache, next to the copy (`"ranktape": "<the .tgz address>"`, read by
 * the CLI's npxSource in project.ts).
 */
export const needsAppFlag = (line: string, app: string): boolean =>
  line.includes('.tgz') && !app.startsWith('https://');

/** A full line, ready to run. */
export function cliRun(args: string): string {
  const cli = cliCommand();
  return `${cli} ${args}${needsAppFlag(cli, config.appUrl) ? ` --app ${config.appUrl}` : ''}`;
}

const exact = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Words saved before we moved, as we would say them today: the name we have now, this address, and today's
 * download. Old lines still run, but a job that names an address and a product the owner never heard of reads
 * like somebody else's.
 */
export function saidToday(text: string): string {
  const homes = [config.appUrl, ...config.oldOrigins].map(exact).join('|');
  let out = text.replace(
    new RegExp(`npx --yes (?:--prefer-offline )?(?:${homes})/cli/ranktape(?:-[a-f0-9]{6,40})?\\.tgz`, 'g'),
    () => cliCommand(),
  );
  for (const old of config.oldOrigins) out = out.replaceAll(old, config.appUrl);
  return out;
}
