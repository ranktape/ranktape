export interface Rule {
  path: string;
  line: number;
  from: string;
  to: string;
  text: string;
  all: boolean;
}
export interface Asleep extends Rule {
  under: Rule;
}

export const isList = (path: string): boolean => /(^|\/)_redirects$/.test(path);
export const isToml = (path: string): boolean => /(^|\/)netlify\.toml$/.test(path);
const folder = (path: string): string => path.replace(/[^/]*$/, '');

export function rulesIn(path: string, text: string): Rule[] {
  const out: Rule[] = [];
  const lines = text.split('\n');
  if (isList(path)) {
    lines.forEach((l, i) => {
      const words = l
        .replace(/(^|\s)#.*$/, '')
        .trim()
        .split(/\s+/);
      if (!/^(\/|https?:\/\/)/.test(words[0] ?? '') || words.length < 2) return;
      const asks = words.slice(1).filter((w) => /^[\w-]+=/.test(w));
      const to = words.slice(1).find((w) => /^(\/|https?:\/\/)/.test(w));
      if (to)
        out.push({
          path,
          line: i + 1,
          from: words[0]!,
          to,
          text: words.join(' '),
          all: words[0] === '/*' && !asks.length,
        });
    });
  } else if (isToml(path)) {
    let at = -1;
    const close = (end: number) => {
      if (at < 0) return;
      const block = lines
        .slice(at, end)
        .filter((l) => !/^\s*#/.test(l))
        .join('\n');
      const get = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*["']?([^"'\\n]+)`, 'm').exec(block)?.[1]?.trim();
      const [from, to, status] = [get('from'), get('to'), get('status')];
      if (from && to)
        out.push({
          path,
          line: at + 1,
          from,
          to,
          text: `${from} ${to}${status ? ` ${status}` : ''}`,
          all: from === '/*' && !/^\s*(conditions|query|signed)\s*=|\[redirects\.(conditions|query)\]/m.test(block),
        });
      at = -1;
    };
    lines.forEach((l, i) => {
      if (!/^\s*\[/.test(l) || /^\s*\[redirects\./.test(l)) return;
      close(i);
      if (/^\s*\[\[\s*redirects\s*\]\]/.test(l)) at = i;
    });
    close(lines.length);
  }
  return out;
}

export function neverRuns(files: Array<{ path: string; text: string }>): Asleep[] {
  const out: Asleep[] = [];
  const lists = files.filter((f) => isList(f.path)).map((f) => ({ path: f.path, rules: rulesIn(f.path, f.text) }));
  const under = (rules: Rule[], first: Rule | undefined) => {
    let taker = first;
    for (const r of rules) {
      if (taker) out.push({ ...r, under: taker });
      else if (r.all) taker = r;
    }
  };
  for (const l of lists) under(l.rules, undefined);
  for (const f of files) {
    if (!isToml(f.path)) continue;
    const mine = lists.filter((l) => l.path.startsWith(folder(f.path)));
    under(rulesIn(f.path, f.text), mine.length === 1 ? mine[0]!.rules.find((r) => r.all) : undefined);
  }
  return out.filter((r) => !r.all);
}
