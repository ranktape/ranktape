interface BoughtAnswer {
  markdown: string;
  sources: Array<{ url: string; domain?: string; title?: string }>;
  /** brand names the supplier found in the answer, in its order */
  brands: string[];
}

export interface Who {
  /** the site's own names (its brand and how it's written) */
  names: string[];
  /** the site's own domain, like clipfen.com */
  domain: string;
  /** known rivals by name */
  rivals: string[];
}

export interface Reading {
  named: boolean;
  recommended: boolean;
  /** 1 = the first product the answer names */
  position: number | null;
  /** every other product named, in the answer's order */
  others: string[];
  sources: string[];
}

const MAX_OTHERS = 20;
const MAX_SOURCES = 30;

/** Letters and digits only, lower case: "Clip-Fen" and "clipfen" are the same product. */
export const squashName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a name first appears as a whole word or phrase, or -1. "Arc" is not found in "search". */
export function firstAt(text: string, name: string): number {
  const n = name.trim();
  if (n.length < 2) return -1;
  // "ClipFen" is two words too, so "Clip-Fen" and "Clip Fen" find it.
  const words = n
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[\s\-_.]+/)
    .filter(Boolean)
    .map(escape);
  // Words may be joined by a space, a dash, a dot or nothing ("Clip Fen", "Clip-Fen", "ClipFen").
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[\\s\\-_.]?')}(?![\\p{L}\\p{N}])`, 'iu');
  const m = re.exec(text);
  return m ? m.index : -1;
}

/** Text that reads as a product name, not a sentence or a heading like "Pricing" or "Conclusion". */
const NOT_A_PRODUCT =
  /^(overview|summary|conclusion|pricing|price|features?|pros|cons|verdict|why|how|what|which|best|top|other|others|alternatives?|options?|tips?|notes?|sources?|references?|bottom line|final thoughts|key features|recommendation|recommendations|comparison|quick comparison|free|paid|open source|step \d+|the|a|an)$/i;

function cleanName(raw: string): string | null {
  let s = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#]/g, '')
    // ChatGPT writes "Ditto\:" and "1\. Ditto".
    .replace(/\\(?=[^\p{L}\p{N}\s])/gu, '')
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/:\s*$/, '')
    .trim();
  // "What does Ditto do?" is a heading, not somebody's product.
  if (s.endsWith('?') || /^(?:useful links|official (?:website|site)|getting started|key features)$/i.test(s))
    return null;
  // "Ditto: a fast clipboard manager" / "Maccy - free" / "Paste (paid)" → the name before the explanation.
  s = s.split(/\s[–—-]\s|:\s|\s\(|,\s/)[0]!.trim();
  if (s.length < 2 || s.length > 40) return null;
  if (s.split(/\s+/).length > 4) return null;
  if (NOT_A_PRODUCT.test(s)) return null;
  if (!/\p{L}/u.test(s)) return null;
  return s;
}

/** The names list items and small headings start with, in order. */
export function listedNames(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split('\n')) {
    let m =
      /^\s*(?:\d+[.)]|[-*•])\s+\*\*([^*]{2,80})\*\*/.exec(line) ??
      /^\s*(?:\d+[.)]|[-*•])\s+\[([^\]]{2,80})\]\(/.exec(line);
    if (!m) m = /^\s{0,3}#{2,4}\s+(.{2,80})$/.exec(line);
    if (!m) m = /^\s*\*\*(?:\d+[.)]\s*)?([^*]{2,60})\*\*\s*$/.exec(line);
    if (!m) continue;
    const name = cleanName(m[1]!);
    if (name) out.push(name);
  }
  return out;
}

const RECOMMENDS =
  /\b(i(?:'d| would)? recommend|recommended|my (?:top )?pick|top pick|best (?:choice|pick|option|overall)|go with|winner|the one to (?:get|pick|choose))\b/i;

/** The sentence around a place in the text. */
function sentenceAt(text: string, at: number): string {
  const start = Math.max(text.lastIndexOf('.', at), text.lastIndexOf('\n', at)) + 1;
  const ends = [text.indexOf('.', at), text.indexOf('\n', at)].filter((i) => i >= 0);
  const end = ends.length ? Math.min(...ends) : text.length;
  return text.slice(start, end);
}

export function readAnswer(answer: BoughtAnswer, who: Who): Reading {
  const text = answer.markdown;
  const own = new Set(who.names.map(squashName).filter((n) => n.length >= 3));
  const domain = who.domain.replace(/^www\./, '').toLowerCase();
  const isOwn = (name: string) =>
    own.has(squashName(name)) || (domain && squashName(name) === squashName(domain.split('.')[0] ?? ''));

  // Every product the answer names, with where it first appears; ones never found in the text go last, in
  // list order.
  const found = new Map<string, { name: string; at: number }>();
  const add = (name: string, fallback: number) => {
    const key = squashName(name);
    if (key.length < 2 || found.has(key)) return;
    const at = firstAt(text, name);
    found.set(key, { name, at: at >= 0 ? at : fallback });
  };
  answer.brands.forEach((b, i) => {
    const n = cleanName(b);
    if (n) add(n, text.length + i);
  });
  listedNames(text).forEach((n, i) => add(n, text.length + 1000 + i));
  for (const n of [...who.names, ...who.rivals]) if (firstAt(text, n) >= 0) add(n, 0);

  const sources = [...new Set(answer.sources.map((s) => s.url).filter((u) => /^https?:\/\//i.test(u)))].slice(
    0,
    MAX_SOURCES,
  );

  const ordered = [...found.values()].sort((a, b) => a.at - b.at);
  const mine = ordered.filter((p) => isOwn(p.name));
  const theirs = ordered.filter((p) => !isOwn(p.name));
  const ownAt = mine.length ? Math.min(...mine.map((p) => p.at)) : -1;
  const inText = mine.some((p) => p.at < text.length);
  // Named: the text says it. An answer that only cites a page of the site, without saying the name, didn't
  // name it.
  const named = inText;
  const products = named ? [...theirs, { name: '\u0000you', at: ownAt }].sort((a, b) => a.at - b.at) : theirs;
  const position = named ? products.findIndex((p) => p.name === '\u0000you') + 1 : null;
  const recommended = named && ((position === 1 && products.length >= 2) || RECOMMENDS.test(sentenceAt(text, ownAt)));

  return {
    named,
    recommended,
    position,
    others: theirs.map((p) => p.name).slice(0, MAX_OTHERS),
    sources,
  };
}
