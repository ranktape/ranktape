/**
 * An AI's answer, cut into the few shapes a person sees: a heading, a line of a list, a paragraph, a row of a
 * table. Only shapes and plain text come out, never HTML: these are words from outside. Pictures are left out
 * (they would tell somebody else's server who is looking).
 */
export interface Bit {
  text: string;
  bold?: boolean;
  href?: string;
  /** the owner's own name */
  you?: boolean;
}
export interface Block {
  is: 'head' | 'item' | 'text' | 'row';
  /** "1." for a numbered line, '' for a dot */
  mark?: string;
  deep?: number;
  bits: Bit[];
  cells?: Bit[][];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (s: string) =>
  s
    .replace(/\\([\\`*_{}[\]()#+\-.!:|>~])/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

/** The owner's name, as one of its spellings, wherever it stands as a word of its own. */
function named(b: Bit, names: string[]): Bit[] {
  const known = names.filter((n) => n.trim().length > 1).sort((x, y) => y.length - x.length);
  if (!known.length) return [b];
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])(${known.map((n) => escape(n.trim()).replace(/\s+/g, '[\\s-]?')).join('|')})(?![\\p{L}\\p{N}])`,
    'giu',
  );
  return b.text.split(re).flatMap((t, i) => (t ? [{ ...b, text: t, ...(i % 2 ? { you: true } : {}) }] : []));
}

export function bits(raw: string, names: string[] = []): Bit[] {
  const out: Bit[] = [];
  const line = raw.replace(/!\[(?:[^\]\\]|\\.)*\]\([^)]*\)/g, '');
  // A link, then bold, then slanted (which is only plain text here).
  const re =
    /\[((?:[^\]\\]|\\.)+)\]\((https?:\/\/[^)\s]+)[^)]*\)|\*\*((?:[^*\\]|\\.|\*(?!\*))+)\*\*|__([^_]+)__|(?<![\p{L}\p{N}*])\*([^*\s][^*]*)\*/gu;
  let at = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > at) out.push({ text: plain(line.slice(at, m.index)) });
    if (m[1]) out.push({ text: plain(m[1].replace(/\*\*/g, '')), href: m[2] });
    else if (m[3] ?? m[4]) {
      const inner = (m[3] ?? m[4])!;
      const link = /^\[((?:[^\]\\]|\\.)+)\]\((https?:\/\/[^)\s]+)[^)]*\)$/.exec(inner);
      out.push(link ? { text: plain(link[1]!), href: link[2], bold: true } : { text: plain(inner), bold: true });
    } else out.push({ text: plain(m[5]!) });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: plain(line.slice(at)) });
  return out.flatMap((b) => named(b, names)).filter((b) => b.text);
}

export function blocks(markdown: string, names: string[] = [], most = 60): Block[] {
  const out: Block[] = [];
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    if (out.length >= most) break;
    const line = raw.trim();
    if (!line || /^([-*_]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
    const deep = Math.min(2, Math.floor((raw.length - raw.trimStart().length) / 2));
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^[-*•]\s+(.*)$/.exec(line);
    const number = /^(\d{1,2})[.)]\s+(.*)$/.exec(line);
    const put = (b: Block) => (b.bits.some((x) => x.text.trim()) || b.cells?.length) && out.push(b);
    if (head) put({ is: 'head', bits: bits(head[1]!, names) });
    else if (line.startsWith('|'))
      put({
        is: 'row',
        bits: [],
        cells: line
          .replace(/^\||\|$/g, '')
          .split(/(?<!\\)\|/)
          .map((c) => bits(c.trim(), names)),
      });
    else if (item) put({ is: 'item', mark: '', deep, bits: bits(item[1]!, names) });
    else if (number) put({ is: 'item', mark: `${number[1]}.`, deep, bits: bits(number[2]!, names) });
    else put({ is: 'text', bits: bits(line.replace(/^>\s?/, ''), names) });
  }
  return out;
}
