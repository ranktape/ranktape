import { urlOf } from './hosts';
import type { Fetcher, FetchResult } from './http';

export const SHELL_WORDS = 50;

export interface CopySeen {
  words: number;
  had: number;
}

const WORD = /[\p{L}\p{N}]/u;
const SOLID = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const NO_WORDS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'title', 'head']);

export function countTo(text: string, most: number): number {
  let n = 0;
  let solid = 0;
  let inside = false;
  for (const c of text) {
    if (SOLID.test(c)) {
      inside = false;
      if (++solid % 2 === 0) n++;
    } else if (WORD.test(c)) {
      if (!inside) n++;
      inside = true;
    } else if (inside && c !== "'" && c !== '’' && c !== '.' && c !== '-') inside = false;
    if (n >= most) return most;
  }
  return n;
}

export function wordsUpTo(html: string, most: number): number {
  let n = 0;
  let at = 0;
  while (at < html.length && n < most) {
    const open = html.indexOf('<', at);
    n += countTo(html.slice(at, open < 0 ? html.length : open), most - n);
    if (open < 0) break;
    const name = /^<([a-z][a-z0-9]*)/i.exec(html.slice(open, open + 24))?.[1]?.toLowerCase();
    const close = html.startsWith('<!--', open) ? html.indexOf('-->', open + 4) : html.indexOf('>', open);
    if (close < 0) break;
    at = close + 1;
    if (!name || !NO_WORDS.has(name) || html[close - 1] === '/') continue;
    const end = new RegExp(`</${name}\\s*>`, 'gi');
    end.lastIndex = at;
    const over = end.exec(html);
    if (!over) break;
    at = end.lastIndex;
  }
  return n;
}

export function copyKeeper(html: string, host = ''): 'Lovable' | 'Base44' | null {
  if (/lovable|cdn\.gpteng\.co/i.test(html) || /\.lovable\.app$/i.test(host)) return 'Lovable';
  return /base44/i.test(html) || /\.base44\.app$/i.test(host) ? 'Base44' : null;
}

export function lovableKind(html: string, host = ''): 'older' | 'newer' | null {
  if (copyKeeper(html, host) !== 'Lovable') return null;
  if (/\$_TSR|__TSR|\btsr-|tanstack/i.test(html)) return 'newer';
  return /<div\b[^>]{0,200}\bid=["']root["']/i.test(html) ? 'older' : null;
}

export const LOVABLE_UPGRADE = {
  what: 'Move this app to Lovable’s newer kind, which sends everyone the full page',
  how: 'In your project’s chat, type / and choose "Migrate to TanStack Start". Lovable says most cost 10 to 35 credits, your design stays, and your live site only changes when you publish.',
};

const safe = (s: string) =>
  s
    .replace(/&(?!(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,30});)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const plain = (s: string) =>
  safe(
    s
      .replace(/\*\*|__|`/g, '')
      .replace(/(^|[\s(])([*_])([^*_\s][^*_\n]{0,200})\2(?=[\s).,!?:;]|$)/g, '$1$3')
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~<])/g, '$1'),
  );

const MOST_TEXT = 800;
const MOST_ADDRESS = 2100;
const DEEPEST = 20;

function linkAt(text: string, bracket: number): { words: string; to: string; end: number } | null {
  let depth = 0;
  let i = bracket;
  const far = Math.min(text.length, bracket + MOST_TEXT);
  for (; i < far; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') {
      if (++depth > DEEPEST) return null;
    } else if (text[i] === ']' && --depth === 0) break;
  }
  if (i >= far || text[i + 1] !== '(') return null;
  const from = i + 2;
  let round = 1;
  let j = from;
  const end = Math.min(text.length, from + MOST_ADDRESS);
  for (; j < end; j++) {
    if (text[j] === '(') {
      if (++round > DEEPEST) return null;
    } else if (text[j] === ')' && --round === 0) break;
  }
  if (j >= end) return null;
  return {
    words: text.slice(bracket + 1, i),
    to: text.slice(from, j).trim().split(/\s/)[0]!.replace(/^<|>$/g, ''),
    end: j + 1,
  };
}

function inline(text: string, inLink = false): string {
  let out = '';
  let from = 0;
  for (let i = text.indexOf('['); i >= 0; i = text.indexOf('[', i)) {
    const picture = text[i - 1] === '!';
    const link = text[i - 1] !== '\\' && (picture || !inLink) ? linkAt(text, i) : null;
    if (!link) {
      i++;
      continue;
    }
    out += plain(text.slice(from, picture ? i - 1 : i));
    out += picture
      ? `<img src="${safe(link.to)}" alt="${safe(link.words)}">`
      : `<a href="${safe(link.to)}">${inline(link.words, true)}</a>`;
    from = i = link.end;
  }
  return out + plain(text.slice(from));
}

const BADGE = 'utm_source=lovable-badge';
const onlyLinks = (block: string) =>
  (block.match(/\]\(/g)?.length ?? 0) >= 2 && !/<p>[^<]*[\p{L}\p{N}]{3}/u.test(block);

export function htmlOf(markdown: string): string {
  const out: string[] = [];
  let list = '';
  let words: string[] = [];
  let table = false;
  let code: string[] | null = null;
  let headed = false;
  const shut = () => {
    if (words.length) {
      const block = words.join(' ');
      out.push(!headed && onlyLinks(block) ? `<nav>${inline(block)}</nav>` : `<p>${inline(block)}</p>`);
    }
    if (list) out.push(`</${list}>`);
    if (table) out.push('</table>');
    words = [];
    list = '';
    table = false;
  };
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      if (code) out.push(`<pre>${safe(code.join('\n'))}</pre>`);
      else shut();
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    if (!line || line.includes(BADGE)) {
      shut();
      continue;
    }
    const heading = /^(#{1,6}) +(\S.*)$/.exec(line);
    if (heading) {
      shut();
      headed = true;
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      continue;
    }
    const item = /^(?:([-*+])|\d{1,4}[.)]) +(\S.*)$/.exec(line);
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      if (list !== kind) {
        shut();
        list = kind;
        out.push(`<${kind}>`);
      }
      out.push(`<li>${inline(item[2]!)}</li>`);
      continue;
    }
    if (line.startsWith('|')) {
      if (!table) {
        shut();
        table = true;
        out.push('<table>');
      }
      if (/[^|\-:\s]/.test(line))
        out.push(
          `<tr>${line
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((c) => `<td>${inline(c.trim())}</td>`)
            .join('')}</tr>`,
        );
      continue;
    }
    if (/^([-*_])(?: *\1){2,}$/.test(line)) {
      shut();
      continue;
    }
    if (list || table) shut();
    words.push(line.replace(/^(?:> ?)+/, ''));
  }
  if (code) out.push(`<pre>${safe(code.join('\n'))}</pre>`);
  shut();
  return out.join('\n');
}

const valueOf = (s: string): string => {
  const v = s.trim();
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.replace(/^"|"$/g, '');
    }
  }
  return v.replace(/^'([\s\S]*)'$/, '$1').replace(/''/g, "'");
};

export function headOf(markdown: string): { title: string; metas: Map<string, string>; rest: string } {
  const metas = new Map<string, string>();
  if (!markdown.startsWith('---\n')) return { title: '', metas, rest: markdown };
  const end = markdown.indexOf('\n---', 3);
  if (end < 0) return { title: '', metas, rest: markdown };
  let title = '';
  for (const line of markdown.slice(4, end).split('\n')) {
    const m = /^( *)(?:"([^"]+)"|([\w:.-]+?)): +(\S.*)$/.exec(line);
    if (!m) continue;
    const key = (m[2] ?? m[3]!).toLowerCase();
    if (key === 'title' && !m[1]) title = valueOf(m[4]!);
    else metas.set(key, valueOf(m[4]!));
  }
  const after = markdown.indexOf('\n', end + 1);
  return { title, metas, rest: after < 0 ? '' : markdown.slice(after + 1) };
}

const FILLED = 'data-from="plain-copy"';
export function putBack(html: string, markdown: string): string {
  const { title, metas, rest } = headOf(markdown.replace(/\r\n?/g, '\n').replace(/^\ufeff/, ''));
  let page = title ? html.replace(/<title\b[^>]*>[^<]*<\/title>/i, '') : html;
  if (metas.size)
    page = page.replace(/<meta\b[^>]*>/gi, (tag) => {
      const name = /\b(?:name|property)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase();
      return name && metas.has(name) ? '' : tag;
    });
  const head = `${title ? `<title>${safe(title)}</title>` : ''}${[...metas].map(([k, v]) => `<meta ${k.startsWith('og:') ? 'property' : 'name'}="${safe(k)}" content="${safe(v)}">`).join('')}`;
  const words = `<main ${FILLED}>\n${htmlOf(rest)}\n</main>`;
  const put = (text: string, after: RegExp, what: string) => {
    const m = after.exec(text);
    return m ? text.slice(0, m.index + m[0].length) + what + text.slice(m.index + m[0].length) : null;
  };
  page = put(page, /<head\b[^>]*>/i, head) ?? head + page;
  return put(page, /<body\b[^>]*>/i, words) ?? page + words;
}

const isMarkdown = (r: Pick<FetchResult, 'headers' | 'text'>) =>
  /\bmarkdown\b/i.test(r.headers.get('content-type') ?? '') && !/^\s*<(!doctype|html)/i.test(r.text);

export function shellWords(r: Pick<FetchResult, 'status' | 'headers' | 'text'>): number | null {
  if (r.status !== 200 || !/html/i.test(r.headers.get('content-type') ?? '') || !/<script\b/i.test(r.text)) return null;
  const n = wordsUpTo(r.text, SHELL_WORDS);
  return n < SHELL_WORDS ? n : null;
}

const EMPTY_BOX = /<div\b[^>]{0,200}\bid=["']?(?:root|app|__next|__nuxt|svelte|q-app)["']?[^>]{0,200}>\s*<\/div>/i;
const HIDDEN_SUMMARY = /\bid=["']seo-snapshot["']/i;

export const drawsItself = (html: string): boolean =>
  html.includes(FILLED) || EMPTY_BOX.test(html) || HIDDEN_SUMMARY.test(html);

export function neverDrawn(r: Pick<FetchResult, 'status' | 'headers' | 'text'>): boolean {
  if (r.status === 200 && HIDDEN_SUMMARY.test(r.text)) return true;
  const n = shellWords(r);
  return n !== null && (EMPTY_BOX.test(r.text) || (n < 10 && !/<h1\b/i.test(r.text)));
}

type Answer = Pick<FetchResult, 'status' | 'headers' | 'text'>;

const without = new Map<string, number>();
const giving = new Set<string>();
const A_FILE = /\.(?!html?$)[a-z][a-z\d]{1,8}$/i;
const FORGET_MS = 10 * 60_000;
const MOST_HOSTS = 2000;

export async function fillFromCopy<T extends Answer & { url: string; copy?: CopySeen }>(
  res: T,
  ask: (accept: string) => Promise<Answer>,
  now = Date.now(),
): Promise<T> {
  const had = shellWords(res);
  if (had === null) return res;
  const at = urlOf(res.url);
  const host = at?.host ?? '';
  if (A_FILE.test(at?.pathname ?? '') || (without.get(host) ?? 0) > now) return res;
  const md = await ask('text/markdown, text/html;q=0.5');
  if (md.status !== 200 || !isMarkdown(md)) {
    if (md.status === 200 && !giving.has(host)) {
      if (without.size >= MOST_HOSTS) without.clear();
      without.set(host, now + FORGET_MS);
    }
    return res;
  }
  if (giving.size >= MOST_HOSTS) giving.clear();
  giving.add(host);
  const words = wordsUpTo(htmlOf(headOf(md.text.replace(/\r\n?/g, '\n')).rest), 1_000_000);
  return { ...res, copy: { words, had }, ...(words > had ? { text: putBack(res.text, md.text) } : {}) };
}

export function withCopies(fetcher: Fetcher): Fetcher {
  return async (url, opts = {}) => {
    const res = await fetcher(url, opts);
    const accept = Object.entries(opts.headers ?? {}).find(([k]) => k.toLowerCase() === 'accept')?.[1];
    if (opts.asIs || opts.manual || opts.method === 'HEAD' || (accept && !/html/i.test(accept))) return res;
    return fillFromCopy(res, (want) =>
      fetcher(res.url || url, {
        ...opts,
        timeoutMs: Math.min(opts.timeoutMs ?? 9000, 9000),
        headers: { ...opts.headers, Accept: want },
      }),
    );
  };
}
