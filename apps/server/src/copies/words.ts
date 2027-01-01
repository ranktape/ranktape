import { decodeEntities } from '../attribution/posts';

export interface Line {
  as: 'h' | 'a' | 'p';
  text: string;
}
interface PageWords {
  title: string;
  description: string;
  robots: string;
  canonical: string;
  lang: string;
  lines: Line[];
  words: number;
  scripts: number;
  links: number;
  pictures: number;
  mute: number;
}

const SKIP = new Set(['script', 'style', 'template', 'svg', 'math', 'iframe', 'object', 'canvas', 'audio', 'video']);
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

export function countWords(text: string): number {
  const solid = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu)?.length ?? 0;
  const rest =
    text
      .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu, ' ')
      .match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-]*/gu)?.length ?? 0;
  return rest + Math.round(solid / 2);
}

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
      if (!closing && linked && linked >= line.replace(/\s/g, '').length * 0.9 && !heading) end();
      inLink = Math.max(0, inLink + (closing ? -1 : 1));
      if (closing && linked >= line.replace(/\s/g, '').length && !heading) line += ' ';
    }
  }
  end();
  out.robots = out.robots.trim();
  return out;
}
