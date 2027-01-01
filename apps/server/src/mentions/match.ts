export type Strength = 'link' | 'cased' | 'plain';

export interface Said {
  name: string;
  strength: Strength;
  quote: string;
}

const MIN_NAME = 4;
const MAX_NAMES = 3;
const QUOTE = 220;

export function cleanName(raw: string): string | null {
  const s = raw
    .normalize('NFKC')
    .replace(/[\s_]+/g, ' ')
    .trim();
  if (s.length < MIN_NAME || s.length > 60) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'+-]*$/u.test(s)) return null;
  const parts = parts_(s);
  if (!parts.length || parts.length > 6 || parts.join('').length < MIN_NAME) return null;
  return s;
}

function parts_(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[\s.&'+-]+/)
    .map((p) => p.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const reCache = new Map<string, RegExp>();

function nameRe(name: string): RegExp {
  let re = reCache.get(name);
  if (!re) {
    const p = parts_(name);
    const body = p.map(escapeRe).join('[\\s.\\-_]?');
    re = new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
    if (reCache.size > 2000) reCache.clear();
    reCache.set(name, re);
  }
  re.lastIndex = 0;
  return re;
}

function quoteAround(text: string, start: number, end: number): string {
  const before = text.slice(Math.max(0, start - 400), start);
  const after = text.slice(end, end + 400);
  const sStart = Math.max(
    before.lastIndexOf('. '),
    before.lastIndexOf('! '),
    before.lastIndexOf('? '),
    before.lastIndexOf('\n'),
  );
  let from = sStart >= 0 ? before.length - sStart - 1 : before.length;
  const m = /[.!?](\s|$)|\n/.exec(after);
  let to = m ? m.index + 1 : after.length;
  const half = Math.floor((QUOTE - (end - start)) / 2);
  const cutBefore = from > half;
  const cutAfter = to > half;
  from = Math.min(from, half);
  to = Math.min(to, half);
  const s = text
    .slice(start - from, end + to)
    .replace(/\s+/g, ' ')
    .trim();
  return `${cutBefore ? '…' : ''}${s}${cutAfter ? '…' : ''}`;
}

function strengthOf(text: string, start: number, matched: string): Strength {
  const letters = matched.replace(/[^\p{L}]/gu, '');
  if (!/\p{Lu}/u.test(letters)) return 'plain';
  if (/\p{Lu}/u.test(letters.slice(1)) && letters.length > 1) return 'cased';
  const atTextStart = /^[\s"'(\[]*$/.test(text.slice(0, start));
  const afterStop = /[.!?:\n][\s"'(\[]*$/.test(text.slice(Math.max(0, start - 6), start));
  return atTextStart || afterStop ? 'plain' : 'cased';
}

export function findName(text: string, names: string[], domain: string): Said | null {
  if (!text) return null;
  const t = text.slice(0, 200_000);
  const host = domain.toLowerCase().replace(/^www\./, '');
  const lower = t.toLowerCase();
  if (host) {
    let i = lower.indexOf(host);
    while (i >= 0) {
      const before = i > 0 ? lower[i - 1]! : ' ';
      const after = lower[i + host.length] ?? ' ';
      if (!/[a-z0-9-]/.test(before) && !/[a-z0-9-]/.test(after))
        return { name: host, strength: 'link', quote: quoteAround(t, i, i + host.length) };
      i = lower.indexOf(host, i + 1);
    }
  }
  let best: Said | null = null;
  for (const name of names.slice(0, MAX_NAMES)) {
    for (const m of t.matchAll(nameRe(name))) {
      const strength = strengthOf(t, m.index!, m[0]);
      if (!best || (strength === 'cased' && best.strength === 'plain'))
        best = { name, strength, quote: quoteAround(t, m.index!, m.index! + m[0].length) };
      if (best.strength === 'cased') return best;
    }
  }
  return best;
}

export function namesFor(input: {
  owner: string[];
  brand?: string | null;
  siteName?: string | null;
  domain: string;
}): string[] {
  const out: string[] = [];
  const add = (raw: string | null | undefined) => {
    const word = raw && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(raw.trim()) ? addressWord(raw.trim()) : raw;
    const n = word ? cleanName(word) : null;
    if (n && !out.some((o) => parts_(o).join('') === parts_(n).join(''))) out.push(n);
  };
  if (input.owner.length) input.owner.forEach(add);
  else {
    add(input.brand);
    add(input.siteName);
    add(addressWord(input.domain));
  }
  return out.slice(0, MAX_NAMES);
}

function addressWord(domain: string): string {
  const labels = domain
    .toLowerCase()
    .replace(/^www\./, '')
    .split('.')
    .filter(Boolean);
  if (labels.length < 2) return '';
  const tld = labels[labels.length - 1]!;
  const second = labels[labels.length - 2]!;
  const twoPart = labels.length >= 3 && tld.length === 2 && /^(co|com|net|org|gov|ac|edu|ne|or)$/.test(second);
  const word = twoPart ? labels[labels.length - 3]! : second;
  return word.replace(/-/g, ' ');
}

export const COMMON_HITS = 3000;

export function keeps(strength: Strength, common: boolean): boolean {
  return !common || strength !== 'plain';
}
