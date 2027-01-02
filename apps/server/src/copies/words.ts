import { decodeEntities } from '../attribution/posts';

/**
 * A page's words in the order they stand in its HTML: what is left for a reader that opens the page once and
 * runs none of its JavaScript. One walk from the first letter to the last, never back, so a page made to be
 * slow to read isn't.
 */

export interface Line {
  /** h: a heading, a: a link or a button on its own, p: everything else */
  as: 'h' | 'a' | 'p';
  text: string;
}
interface PageWords {
  title: string;
  description: string;
  /** the page's own robots tag */
  robots: string;
  canonical: string;
  lang: string;
  lines: Line[];
  words: number;
  /** programs the page loads or carries: without one, what is in the HTML is all there is */
  scripts: number;
  links: number;
  pictures: number;
  /** pictures without a word about what they show */
  mute: number;
}

/** What is inside these is code or a drawing, not words. */
const SKIP = new Set(['script', 'style', 'template', 'svg', 'math', 'iframe', 'object', 'canvas', 'audio', 'video']);
/** These sit inside a sentence. Every other tag ends the line it is in. */
const INLINE = new Set([
  'a',
  'span',
  'b',
  'i',
  'em',
  'strong',
  'u',
  's',
  'small',
  'sub',
  'sup',
  'code',
  'kbd',
  'mark',
  'abbr',
  'cite',
  'q',
  'font',
  'time',
  'bdi',
  'bdo',
  'data',
  'var',
  'wbr',
  'ins',
  'del',
  'tt',
  'img',
  'picture',
  'source',
  'button',
  'label',
]);
const MOST_LINES = 4000;

/**
 * Words as people count them. Chinese, Japanese and Thai put no spaces between theirs: two letters are about
 * one.
 */
export function countWords(text: string): number {
  const solid = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu)?.length ?? 0;
  const rest =
    text
      .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu, ' ')
      .match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-]*/gu)?.length ?? 0;
  return rest + Math.round(solid / 2);
}

/** The end of a tag that starts at `from`: the first > that isn't inside quotes. */
function tagEnd(html: string, from: number): number {
  let quote = '';
  for (let i = from; i < html.length; i++) {
    const c = html[i]!;
    if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  return html.length;
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return decodeEntities((m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim());
}

const tidy = (s: string) =>
  decodeEntities(s)
    .replace(/[\s\u200b\ufeff]+/g, ' ')
    .trim();

export function wordsOf(html: string): PageWords {
  const low = html.toLowerCase();
  const out: PageWords = {
    title: '',
    description: '',
    robots: '',
    canonical: '',
    lang: '',
    lines: [],
    words: 0,
    scripts: 0,
    links: 0,
    pictures: 0,
    mute: 0,
  };
  let line = '';
  let linked = 0;
  let inLink = 0;
  let heading = false;
  const end = () => {
    const text = tidy(line);
    if (/[\p{L}\p{N}]/u.test(text) && out.lines.length < MOST_LINES) {
      out.lines.push({ as: heading ? 'h' : linked >= line.replace(/\s/g, '').length * 0.9 ? 'a' : 'p', text });
      out.words += countWords(text);
    }
    line = '';
    linked = 0;
  };
  const say = (text: string) => {
    line += text;
    if (inLink) linked += text.replace(/\s/g, '').length;
  };

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      say(html.slice(at));
      break;
    }
    if (open > at) say(html.slice(at, open));
    if (low.startsWith('<!--', open)) {
      const close = low.indexOf('-->', open + 4);
      at = close < 0 ? html.length : close + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9-]*)/.exec(low.slice(open, open + 40))?.[1];
    if (!name) {
      // "a < b" is words; "<!doctype" and "<?xml" are not.
      if (/^<[!?/]/.test(low.slice(open, open + 2))) at = tagEnd(html, open) + 1;
      else {
        say('<');
        at = open + 1;
      }
      continue;
    }
    const closing = low[open + 1] === '/';
    const stop = tagEnd(html, open);
    const tag = html.slice(open, stop + 1);
    at = stop + 1;
    if (!closing && (SKIP.has(name) || name === 'title')) {
      if (name === 'script' && !/\btype\s*=\s*["']?application\/(ld\+)?json/i.test(tag)) out.scripts++;
      if (name === 'title' && !out.title) {
        const close = low.indexOf('</title', at);
        out.title = tidy(html.slice(at, close < 0 ? at + 500 : close)).slice(0, 300);
      }
      if (!tag.endsWith('/>')) {
        const close = low.indexOf(`</${name}`, at);
        at = close < 0 ? html.length : tagEnd(html, close) + 1;
      }
      continue;
    }
    if (!closing) {
      if (name === 'html') out.lang = attr(tag, 'lang');
      else if (name === 'meta') {
        const which = (attr(tag, 'name') || attr(tag, 'property')).toLowerCase();
        if (which === 'description' && !out.description) out.description = tidy(attr(tag, 'content')).slice(0, 500);
        if (which === 'robots' || which === 'googlebot') out.robots += ` ${attr(tag, 'content').toLowerCase()}`;
      } else if (name === 'link' && /\bcanonical\b/i.test(attr(tag, 'rel'))) out.canonical ||= attr(tag, 'href');
      else if (name === 'a' && attr(tag, 'href')) out.links++;
      else if (name === 'img') {
        out.pictures++;
        if (!attr(tag, 'alt')) out.mute++;
      }
    }
    const h = /^h[1-6]$/.test(name);
    if (!INLINE.has(name)) end();
    if (h) heading = !closing;
    if (name === 'a' || name === 'button') {
      // Links next to each other are each a line of their own, as in a menu.
      if (!closing && linked && linked >= line.replace(/\s/g, '').length * 0.9 && !heading) end();
      inLink = Math.max(0, inLink + (closing ? -1 : 1));
      if (closing && linked >= line.replace(/\s/g, '').length && !heading) line += ' ';
    }
  }
  end();
  out.robots = out.robots.trim();
  return out;
}

const PICTURE = /!\[([^[\]]*)\]\([^()\s]*(?:\s+"[^"]*")?\)/g;
const LINK = /\[([^[\]]*)\]\([^()\s]*(?:\s+"[^"]*")?\)/g;

/**
 * The same for a page's plain copy (Markdown), which some hosts hand to AI readers in place of the page
 * itself.
 */
export function markdownWords(text: string): PageWords {
  const out: PageWords = {
    title: '',
    description: '',
    robots: '',
    canonical: '',
    lang: '',
    lines: [],
    words: 0,
    scripts: 0,
    links: 0,
    pictures: 0,
    mute: 0,
  };
  const rows = text.replace(/^\ufeff/, '').split(/\r?\n/, 20_000);
  let at = 0;
  if (rows[0]?.trim() === '---') {
    // What it says about itself, before the page: "title: …" and "description: …".
    const close = rows.findIndex((r, i) => i > 0 && r.trim() === '---');
    for (const r of rows.slice(1, Math.max(1, close))) {
      const [, name, value] = /^\s*"?(title|description)"?:\s*(.+)$/.exec(r) ?? [];
      if (name)
        out[name as 'title' | 'description'] ||= value!
          .trim()
          .replace(/^(["'])(.*)\1$/, '$2')
          .slice(0, 500);
    }
    if (close > 0) at = close + 1;
  }
  const add = (as: Line['as'], words: string) => {
    const said = tidy(words.replace(/\*\*|__|`/g, ''));
    if (!/[\p{L}\p{N}]/u.test(said) || out.lines.length >= MOST_LINES) return;
    out.lines.push({ as, text: said });
    out.words += countWords(said);
  };
  for (const row of rows.slice(at)) {
    const line = row.slice(0, 20_000).replace(PICTURE, (_, alt: string) => {
      out.pictures++;
      if (!alt.trim()) out.mute++;
      return ' ';
    });
    if (/^\s*(```|~~~|\|?[\s:|-]+$)/.test(line)) continue;
    const head = /^\s*#{1,6}\s+/.exec(line);
    const body = line
      .slice(head?.[0].length ?? 0)
      .replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d{1,3}[.)]\s+)?/, '')
      .replace(/\|/g, ' ');
    const links = [...body.matchAll(LINK)].map((m) => m[1]!);
    out.links += links.length;
    if (head) add('h', body.replace(LINK, '$1'));
    else if (links.length && !/[\p{L}\p{N}]/u.test(body.replace(LINK, ''))) for (const l of links) add('a', l);
    else add('p', body.replace(LINK, '$1'));
  }
  return out;
}
