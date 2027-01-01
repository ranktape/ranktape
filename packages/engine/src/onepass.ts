export interface Piece {
  is: 'words' | 'open' | 'close';
  tag: string;
  from: number;
  to: number;
}

const SILENT = new Set(['script', 'style', 'noscript', 'svg', 'template', 'textarea']);
const ALONE = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));

function endOf(html: string, from: number): number {
  const stop = /["'>]/g;
  for (stop.lastIndex = from; ; ) {
    const m = stop.exec(html);
    if (!m) return -1;
    if (m[0] === '>') return m.index;
    let before = m.index - 1;
    while (before > from && html.charCodeAt(before) <= 32) before--;
    if (html[before] !== '=') continue;
    const close = html.indexOf(m[0], m.index + 1);
    if (close < 0) return -1;
    stop.lastIndex = close + 1;
  }
}

export const hasInside = (html: string, p: Piece): boolean => !ALONE.has(p.tag) && html[p.to - 1] !== '/';

export function* onePass(html: string): Generator<Piece, void, undefined> {
  const never = new Set<string>();
  let tidy = true;
  const name = /[a-z][a-z0-9:-]*/iy;
  let at = 0;
  let said = 0;
  for (;;) {
    const lt = html.indexOf('<', at);
    if (lt < 0) break;
    const next = html.charCodeAt(lt + 1);
    if (next === 33 || next === 63) {
      if (lt > said) yield { is: 'words', tag: '', from: said, to: lt };
      const note = html.startsWith('!--', lt + 1);
      const end = note ? html.indexOf('-->', lt + 4) : html.indexOf('>', lt);
      if (end < 0) return;
      said = at = end + (note ? 3 : 1);
      continue;
    }
    const closes = next === 47;
    name.lastIndex = lt + (closes ? 2 : 1);
    const tag = name.exec(html)?.[0].toLowerCase();
    if (!tag) {
      at = lt + 1;
      continue;
    }
    const inside = name.lastIndex;
    let gt = tidy ? endOf(html, inside) : -1;
    if (gt < 0) {
      tidy = false;
      gt = html.indexOf('>', inside);
    }
    if (lt > said) yield { is: 'words', tag: '', from: said, to: lt };
    if (gt < 0) return;
    said = at = gt + 1;
    if (closes) {
      yield { is: 'close', tag, from: inside, to: gt };
      continue;
    }
    yield { is: 'open', tag, from: inside, to: gt };
    if ((tag !== 'title' && !SILENT.has(tag)) || html[gt - 1] === '/' || never.has(tag)) continue;
    const close = new RegExp(`</${tag}\\s*>`, 'gi');
    close.lastIndex = at;
    const end = close.exec(html);
    if (!end) {
      never.add(tag);
      continue;
    }
    if (tag === 'title' && end.index > at) yield { is: 'words', tag: '', from: at, to: end.index };
    said = at = end.index + end[0].length;
    yield { is: 'close', tag, from: said, to: said };
  }
  if (html.length > said) yield { is: 'words', tag: '', from: said, to: html.length };
}

export function wordsOn(html: string): number {
  const body = html.search(/<body\b/i);
  const page = body > 0 ? html.slice(body) : html;
  let n = 0;
  for (const p of onePass(page)) if (p.is === 'words') n += page.slice(p.from, p.to).match(/\S+/g)?.length ?? 0;
  return n;
}
