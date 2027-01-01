import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { tell } from './fellback';
import { config } from '../config';

let cached = { mtime: -1, version: '' };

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

export const CLI_FILE = /^(?:ranktape|ranktape)(-[a-f0-9]{6,40})?\.tgz$/;

export function cliCommand(): string {
  const app = config.appUrl;
  if (config.cliOnNpm) return app === 'https://app.ranktape.com' ? 'npx ranktape' : `RANKTAPE_URL=${app} npx ranktape`;
  const v = cliVersion();
  return v ? `npx --yes --prefer-offline ${app}/cli/ranktape-${v}.tgz` : `npx --yes ${app}/cli/ranktape.tgz`;
}

export const oldCliCommand = (): string => {
  const v = cliVersion();
  return v
    ? `npx --yes --prefer-offline ${config.appUrl}/cli/ranktape-${v}.tgz`
    : `npx --yes ${config.appUrl}/cli/ranktape.tgz`;
};

export const needsAppFlag = (line: string, app: string): boolean =>
  line.includes('.tgz') && !app.startsWith('https://');

export function cliRun(args: string): string {
  const cli = cliCommand();
  return `${cli} ${args}${needsAppFlag(cli, config.appUrl) ? ` --app ${config.appUrl}` : ''}`;
}

const exact = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function saidToday(text: string): string {
  const homes = [config.appUrl, ...config.oldOrigins].map(exact).join('|');
  let out = text.replace(
    new RegExp(`npx --yes (?:--prefer-offline )?(?:${homes})/cli/(?:ranktape|ranktape)(?:-[a-f0-9]{6,40})?\\.tgz`, 'g'),
    () => cliCommand(),
  );
  for (const old of config.oldOrigins) out = out.replaceAll(old, config.appUrl);
  return out.replace(/\bOmHuman\b/g, 'RankTape').replace(/\bomhuman(?= [a-z]|`)/g, 'ranktape');
}
