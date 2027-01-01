const colors = !process.env.NO_COLOR && (process.stdout.isTTY || process.env.FORCE_COLOR);
const wrap = (code: string) => (s: string | number) => (colors ? `\x1b[${code}m${s}\x1b[0m` : String(s));

export const bold = wrap('1');
export const dim = wrap('2');
export const red = wrap('31');
export const yellow = wrap('33');
export const green = wrap('32');

export const say = (s = '') => process.stdout.write(`${s}\n`);

let quiet = false;
export const beQuiet = (): void => {
  quiet = true;
};
export const note = (s = '') => {
  if (!quiet) process.stderr.write(`${s}\n`);
};
export const tell = (s = '') => process.stderr.write(`${s}\n`);

export const canAsk = () => Boolean(process.stdin.isTTY && process.stderr.isTTY);

export async function askHidden(question: string): Promise<string> {
  if (!canAsk()) return '';
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolve) => {
    let value = '';
    const finish = (v: string) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
      resolve(v.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(value);
        if (ch === '\u0003') {
          finish('');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

export function bar(score: number | null, width = 20): string {
  if (score === null) return dim('·'.repeat(width));
  const filled = Math.round((score / 100) * width);
  return `${'█'.repeat(filled)}${dim('░'.repeat(width - filled))}`;
}

export function progress(): {
  step: (s: string, detail?: string) => void;
  found: (n: { tone: 'good' | 'gap' | 'fact'; says: string; seen?: string[] }) => void;
  done: () => void;
} {
  const live = Boolean(process.stderr.isTTY);
  let last = '';
  return {
    step(s, detail) {
      if (quiet) return;
      if (live) {
        const line = `  ${s}${detail ? dim(`  ${detail}`) : ''}`.slice(0, (process.stderr.columns ?? 100) + 10);
        process.stderr.write(`\r\x1b[K${line}`);
      } else if (s !== last) {
        process.stderr.write(`  ${s}\n`);
      }
      last = s;
    },
    found(n) {
      if (quiet) return;
      const mark = n.tone === 'good' ? green('✓') : n.tone === 'gap' ? yellow('!') : dim('·');
      process.stderr.write(
        `${live ? '\r\x1b[K' : ''}  ${mark} ${n.says}${n.seen?.length ? ` ${dim(n.seen.join(', '))}` : ''}\n`,
      );
    },
    done() {
      if (live) process.stderr.write('\r\x1b[K');
    },
  };
}

export interface Args {
  _: string[];
  flags: Record<string, string | true>;
}

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          out.flags[a.slice(2)] = next;
          i++;
        } else out.flags[a.slice(2)] = true;
      }
    } else if (a.startsWith('-') && a.length === 2) {
      out.flags[a.slice(1)] = true;
    } else out._.push(a);
  }
  return out;
}

export const flag = (a: Args, name: string): string | undefined =>
  typeof a.flags[name] === 'string' ? (a.flags[name] as string) : undefined;
export const has = (a: Args, name: string): boolean => a.flags[name] !== undefined && a.flags[name] !== 'false';
export const list = (a: Args, name: string): string[] | undefined =>
  flag(a, name)
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export class CliError extends Error {}

export function plainPath(written: string): string {
  try {
    const plain = decodeURIComponent(written);
    return plain.startsWith('/') && !plain.startsWith('//') ? plain : written;
  } catch {
    return written;
  }
}

export function pagePath(typed: string): string {
  let p = typed.trim();
  if (/^https?:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {}
  }
  p = p.split(/[?#]/)[0] ?? '';
  if (!p.startsWith('/')) p = `/${p}`;
  return p.length > 1 ? p.replace(/\/+$/, '') || '/' : p;
}

export const onOneLine = (text: string): string =>
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();

export function pageWord(
  arg: string,
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  if (platform !== 'win32' || !/^[A-Za-z]:[\\/]/.test(arg)) return arg;
  const flat = arg.replace(/\\/g, '/');
  const root = (env.EXEPATH ?? '')
    .replace(/\\/g, '/')
    .replace(/\/((usr|mingw64|mingw32)\/)?bin\/?$/i, '')
    .replace(/\/$/, '');
  if (root && flat.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return flat.slice(root.length);
  const git = flat.toLowerCase().indexOf('/git/');
  if (git > 0) return flat.slice(git + 4);
  throw new CliError(
    `"${arg}" is a folder on this computer, not a page of the site: Git Bash rewrites words that start with "/". Write the page without the first slash, like: pricing`,
  );
}

export const forShell = (args: string[], platform: string = process.platform): string[] =>
  platform === 'win32' ? args.map((a) => (/^[\w./:=@,+-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`)) : args;
