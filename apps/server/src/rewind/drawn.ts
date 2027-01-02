/**
 * Many sites made with AI come as an empty page and one file of code that draws it in the browser. People see
 * a page there; a reader sees nothing. This turns the code back into the page, without running a line of it:
 *
 *   e.jsx("h2",{className:"text-3xl",children:"Simple pricing"})   is   <h2>Simple pricing</h2>
 *
 * The code holds every page of the site, and often the app behind the login too. So it starts where the
 * drawing starts, at `render(`, and follows only what that uses, past the doors to other pages
 * (`path:"/settings"`). What comes out is read by the reader of every other page (front.ts).
 *
 * It is a guess made of patterns, so what it can't follow is left out, never invented. One pass over the
 * code, with others getting a turn in between; a file made to be hard costs what any other file of its size
 * does.
 */

import { onePass } from '@ranktape/engine';

/** Letters of code looked at before the others get a turn. */
const A_BREATH = 60_000;
/** No first page is made of more parts than this. */
const MOST_PARTS = 600;
/** Files of code opened for one page. */
const FILES = 2;
/** Letters of one text worth keeping. */
const LONG = 400;
/**
 * Nobody writes code this deep, with this much in it, or with texts that never end. Such a file is not read
 * any further.
 */
const DEEPEST = 3000;
const BRACKETS = 700_000;
const PIECES = 100_000;
const NAMES = 400_000;
const UNENDED = 4;
/**
 * Places where drawing may start; the site's own is the last one, the others are in the code it was made
 * with.
 */
const STARTS = 30;

/**
 * Drawing goes by a name of its own, jsx("h2",{…}), or by whatever letter a packer gave it. Then the tag
 * tells: I("h2",{…}). What stands behind the props is inside the element, except with jsx, where that is only
 * its key.
 */
const DRAWS = /(?:^|[^\w$])(?:(jsxs?|jsxDEV)|createElement)\)?$/;
const A_TAG =
  /^\(\s*["'`](h[1-6]|p|a|b|i|div|span|strong|em|small|button|ul|ol|li|dl|dt|dd|section|main|header|footer|nav|article|aside|details|summary|form|label|input|img|br|hr|table|thead|tbody|tr|td|th|blockquote|figure|figcaption|svg|video)["'`]\s*,/;
const WHAT = /^\(\s*(?:["'`]([\w-]+)["'`]|([\w$.]+))/;
/** Letters that draw, in one file: one for an element, one for an element with many inside. */
const DRAWERS = 8;

interface Frame {
  /** "(", "[" or "{", and where it stands */
  is: number;
  at: number;
  /** drawing an element: its tag, or '' for a part with a name of its own */
  tag?: string;
  /** what stands behind its props is inside it */
  kids?: boolean;
  /** the drawing starts here: `render(` */
  root?: true;
  /** the props of the element drawn by the frame before this one */
  props?: boolean;
  /** what stands in the tag: href, id, aria-label */
  attrs?: string;
  href?: boolean;
  /** pressing it does something */
  press?: boolean;
  /** its tag is written, and what follows is inside it */
  open?: boolean;
  /** a door to a page of the site: where it leads */
  path?: string;
  /** a thing with a name, in a list */
  named?: boolean;
  /** a gap in a text, `${price} a month`: what that text is there for */
  gap?: string;
}

/** Round brackets that draw nothing: there are more of these than of all others, and nothing is known of any. */
const ROUND: Frame = Object.freeze({ is: 40, at: 0 });

/** Values that are never words on the page. */
const NOT_WORDS =
  /^(class(Name)?|style|d|points|viewBox|fill|stroke\w*|xmlns|type|variant|size|key|ref|src\w*|rel|target|role|method|name|value|htmlFor|for|placeholder|alt|loading|decoding|as|side|align\w*|color|bg\w*|background\w*|icon|image|img|logo|avatar|gradient|accent|theme|mode|width|height|transition|ease|initial|animate|exit|data-[\w-]+|aria-(?!label$)[\w-]+|displayName|mutationKey|queryKey|storageKey|lang|dir|charset|content|property|crossOrigin|referrerPolicy|autoComplete|inputMode|from|table|schema|event\w*|status|code|slug|date|time|locale|currency|timeZone)$/;
/** A line that stands by itself, wherever it is kept: a heading, a question, the name of a part. */
const A_LINE = /^(title|heading|headline|question|q|label|name|text)$/;
const A_DOOR = /^(href|to|url|link)$/;
/** "/settings", "settings/:id" or "*", not the line of an icon: "M12 2v4". */
const A_PATH = /^(?![Mm]-?[\d.])[\w./:*?()$@-]*$/;

const unescaped = (s: string): string =>
  s.includes('\\')
    ? s.replace(
        /\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2})|([\s\S]))/gi,
        (_, a?: string, b?: string, c?: string, one?: string) =>
          one
            ? one === 'n' || one === 't' || one === 'r'
              ? ' '
              : one
            : String.fromCodePoint(Math.min(0x10ffff, parseInt((a ?? b ?? c)!, 16))),
      )
    : s;
const safe = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const SRC = /(?:^|[\s"'/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/**
 * The files of code an empty page draws itself with: the site's own ones, not what it takes from others. A
 * page built today names one, as a "module"; the older kind names a few, its own words in the last.
 */
export function codeOf(page: string, at: string): string[] {
  const home = new URL(at);
  const modules = new Set<string>();
  const plain = new Set<string>();
  for (const p of onePass(page)) {
    if (p.is !== 'open' || p.tag !== 'script') continue;
    const tag = page.slice(p.from, Math.min(p.to, p.from + 2000));
    const m = SRC.exec(tag);
    const url = m && URL.parse((m[1] ?? m[2] ?? m[3]!).trim(), home);
    if (url && url.host === home.host && /^https?:$/.test(url.protocol))
      (/\btype\s*=\s*["']?module/i.test(tag) ? modules : plain).add(url.href);
    if (modules.size >= FILES) break;
  }
  return modules.size ? [...modules] : [...plain].slice(-FILES);
}

export interface Drawn {
  /** the first page, as far as the code tells */
  html: string;
  /** words that surely stand on it, not only in a list somewhere */
  words: number;
  /** files it loads the first page from, when that isn't in this one: "./Index-B7Prerlx.js" */
  later: string[];
}

export function* undraw(code: string): Generator<undefined, Drawn, undefined> {
  /** pieces of the page, each with the place in the code it comes from */
  const at: number[] = [];
  const said: string[] = [];
  const sure: number[] = [];
  const put = (i: number, html: string, words = 0) => {
    at.push(i);
    said.push(html);
    sure.push(words);
  };
  /** what has a name at the top of the file: where it starts */
  const names = new Map<string, number>();
  const starts: number[] = [];
  /** doors to other pages of the site */
  const elsewhere: Array<[from: number, to: number]> = [];
  const renders: Array<[from: number, to: number]> = [];
  /** letters a packer gave to what draws */
  const drawers = new Set<string>();
  let unended = 0;
  let brackets = 0;
  let inProps = 0;

  const stack: Frame[] = [];
  const top = () => stack[stack.length - 1];
  const word = /[\w$]+/y;
  const quiet = /[^\w$"'`/()[\]{}]+/y;
  let declares = false;
  let before = '';
  let next = A_BREATH;
  let i = 0;

  const openTag = (f: Frame, asLine: boolean): string => {
    const tag = f.tag || (f.href ? 'a' : f.press ? 'button' : asLine ? 'dt' : 'div');
    f.tag = tag;
    f.open = true;
    return `<${tag}${f.attrs ?? ''}>`;
  };
  /**
   * The end of a text that starts at i, or -1. Letter by letter, once: a search for each next mark took four
   * times as long on a file of nothing but marks.
   */
  const endOfText = (mark: string): number => {
    const end = mark.charCodeAt(0);
    for (let j = i + 1; j < code.length; j++) {
      const c = code.charCodeAt(j);
      if (c === 92) j++;
      else if (c === end) return j;
    }
    return -1;
  };
  /**
   * A text with gaps in it, from i on: up to its next gap, or to its end. What is in a gap is code, with
   * texts of its own.
   */
  const stop = /[`\\]|\$\{/g;
  const upToGap = (key: string) => {
    const from = i;
    for (stop.lastIndex = i; ; ) {
      const m = stop.exec(code);
      if (!m) return void (i = code.length);
      if (m[0] === '\\') {
        stop.lastIndex = m.index + 2;
        continue;
      }
      text(from, code.slice(from, m.index), key);
      i = m.index + m[0].length;
      before = '"';
      if (m[0] !== '`') {
        stack.push({ is: 123, at: i, gap: key });
        before = '{';
      }
      return;
    }
  };
  /** What a text is there for, told by the word before it: `href:"/pricing"`, `children:"Prices"`. */
  const keyBefore = (from: number): string =>
    /([\w$-]+)["'`]?\s*:\s*$/.exec(code.slice(Math.max(0, from - 40), from))?.[1] ?? '';

  const text = (from: number, value: string, key: string) => {
    const f = top();
    if (!f || !value || f === ROUND) return;
    const words = unescaped(value.slice(0, LONG));
    const many = () => words.split(/\s+/).filter(Boolean).length;
    const drawing = f.props ? stack[stack.length - 2]! : null;
    if (key === 'path') {
      if (A_PATH.test(words)) f.path ??= words;
      return;
    }
    if (drawing && !drawing.open) {
      if (key === 'children') return void put(from, `${openTag(drawing, true)}${safe(words)}`, many());
      if ((drawing.attrs?.length ?? 0) > 3 * LONG) return;
      if (A_DOOR.test(key)) {
        drawing.href = true;
        drawing.attrs = `${drawing.attrs ?? ''} href="${safe(words)}"`;
        return;
      }
      if (key === 'id' || key === 'aria-label') {
        drawing.attrs = `${drawing.attrs ?? ''} ${key}="${safe(words)}"`;
        return;
      }
      // The props of a part made by hand say things too: title:"Simple pricing". Those of a plain tag don't.
      if (drawing.tag) return;
    }
    if (f.is === 40) {
      if (!f.kids) return;
      return void put(from, f.open ? ` ${safe(words)}` : `${openTag(f, true)}${safe(words)}`, many());
    }
    if (NOT_WORDS.test(key) && key !== 'name') return;
    // In the middle of the code: typeof x=="string". Words on a page stand in a list, or have a name.
    if (!key && f.is === 123 && !f.props && f.gap === undefined) return;
    if (A_DOOR.test(key) && !f.props)
      return void (/^([/#]|https?:)/.test(words) && put(from, `<a href="${safe(words)}"></a>`));
    if (A_LINE.test(key)) {
      f.named = true;
      return put(from, `<dt>${safe(words)}</dt>`, many());
    }
    put(from, ` ${safe(words)}`, inProps ? many() : 0);
  };

  while (i < code.length && stack.length < DEEPEST && brackets < BRACKETS && at.length < PIECES && unended < UNENDED) {
    if (i > next) {
      next = i + A_BREATH;
      yield;
    }
    quiet.lastIndex = i;
    const skip = quiet.exec(code);
    if (skip) {
      const sign = skip[0].trimEnd();
      if (sign) before = sign[sign.length - 1]!;
      if (!stack.length && sign.includes(';')) declares = false;
      i += skip[0].length;
      if (i >= code.length) break;
    }
    const c = code.charCodeAt(i);
    const f = top();
    if (c === 96) {
      const key = before === ':' ? keyBefore(i) : '';
      i++;
      upToGap(key);
    } else if (c === 34 || c === 39) {
      const end = endOfText(code[i]!);
      if (end < 0) {
        unended++;
        i++;
        continue;
      }
      text(i, code.slice(i + 1, end), before === ':' ? keyBefore(i) : '');
      i = end + 1;
      before = '"';
    } else if (c === 47) {
      const after = code[i + 1];
      if (after === '/' || after === '*') {
        const end = after === '/' ? code.indexOf('\n', i) : code.indexOf('*/', i + 2);
        if (end < 0) break;
        i = end + (after === '/' ? 1 : 2);
      } else if (
        !before ||
        /^[(,=:[!&|?{};+\-*%~^<>]$|^(return|typeof|case|in|of|delete|void|throw|new|do|else)$/.test(before)
      ) {
        // A pattern, not a division: marks inside it are no texts.
        let j = i + 1;
        for (let inSet = false; j < code.length && j < i + 5000; j++) {
          const x = code[j];
          if (x === '\\') j++;
          else if (x === '[') inSet = true;
          else if (x === ']') inSet = false;
          else if (x === '\n' || (x === '/' && !inSet)) break;
        }
        i = j + 1;
        before = ')';
      } else {
        i++;
        before = '/';
      }
    } else if (c === 40 || c === 91 || c === 123) {
      brackets++;
      let g = ROUND;
      if (c === 40) {
        const by = DRAWS.exec(code.slice(Math.max(0, i - 16), i));
        const start = code.slice(i, i + 80);
        const a = by ? null : A_TAG.exec(start);
        if (a && drawers.size < DRAWERS && /^[\w$]+$/.test(before)) drawers.add(before);
        if (by || a || (drawers.has(before) && /^\(\s*[\w$.]+\s*,\s*(?:\{|null\b)/.test(start))) {
          const what = WHAT.exec(start);
          if (f?.kids && !f.open) put(i, openTag(f, false));
          stack.push({ is: 40, at: i, tag: what?.[1] ?? '', attrs: '', kids: !by?.[1] });
          i += what ? what[0].length : 1;
          before = '"';
          continue;
        }
        if (/^(render|hydrateRoot|hydrate)$/.test(before)) g = { is: 40, at: i, root: true };
      } else g = { is: c, at: i };
      if (c === 91 && f?.kids && !f.open && before === ',') put(i, openTag(f, false));
      if (c === 123 && f?.is === 40 && f.attrs !== undefined && !f.open && before === ',') {
        g.props = true;
        inProps++;
      }
      stack.push(g);
      i++;
      before = code[i - 1]!;
    } else if (c === 41 || c === 93 || c === 125) {
      const g = stack.pop();
      if (g?.props) inProps--;
      if (g?.root) renders.push([g.at, i]);
      if (g?.is === 40 && g.attrs !== undefined) put(i, g.open ? `</${g.tag}>` : `${openTag(g, false)}</${g.tag}>`);
      if (g?.path !== undefined && g.path !== '/' && g.path !== '') {
        elsewhere.push([g.at, i]);
        if (g.named && g.path[0] === '/') put(i, `<a href="${safe(g.path)}"></a>`);
      }
      i++;
      before = ')';
      if (g?.gap !== undefined) upToGap(g.gap);
    } else {
      word.lastIndex = i;
      const w = word.exec(code)![0];
      const end = i + w.length;
      if (!stack.length) {
        if (w === 'const' || w === 'let' || w === 'var') declares = true;
        else if (
          before === 'function' ||
          before === 'class' ||
          (declares &&
            /^\s?=(?!=)/.test(code.slice(end, end + 3)) &&
            (before === ',' || before === 'const' || before === 'let' || before === 'var'))
        ) {
          names.set(w, i);
          starts.push(i);
          if (before === 'function' || before === 'class') declares = false;
        }
      }
      if (f?.props && code[end] === ':') {
        const drawing = stack[stack.length - 2]!;
        if (w === 'onClick') drawing.press = true;
        else if (w === 'children') {
          drawing.kids = false;
          if (!drawing.open && !/^:\s*["'`]/.test(code.slice(end, end + 3))) put(i, openTag(drawing, false));
        }
      }
      before = w;
      i = end;
    }
  }

  // what the first page uses
  const endOf = (from: number): number => {
    let [lo, hi] = [0, starts.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! <= from) lo = mid + 1;
      else hi = mid;
    }
    return starts[lo] ?? code.length;
  };
  const first = (from: number): number => {
    let [lo, hi] = [0, at.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid]! < from) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // Doors within doors are one, so a place is looked up at once however many there are.
  elsewhere.sort((a, b) => a[0] - b[0]);
  const doors: Array<[from: number, to: number]> = [];
  for (const [a, b] of elsewhere) {
    const last = doors[doors.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else doors.push([a, b]);
  }
  const isElsewhere = (p: number): boolean => {
    let [lo, hi] = [0, doors.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (doors[mid]![0] < p) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && p < doors[lo - 1]![1];
  };
  const seen = new Set<string>();
  const later = new Set<string>();
  // Where it starts, then every part that uses.
  const line: Array<string | [from: number, to: number]> = renders.slice(-STARTS);
  const html: string[] = [];
  let words = 0;
  let n = 0;
  // jsx(Hero,{…}), or handed over by name: {path:"/",component:Home}
  const used = new RegExp(
    `((?:\\bcomponent\\s*:\\s*|\\bComponent\\s*:\\s*)|(?:jsxs?|jsxDEV|createElement${[...drawers].map((d) => `|(?<![\\w$.])${d.replace(/\$/g, '\\$')}`).join('')})\\)?\\(\\s*)?(?<![\\w$.])([A-Za-z_$][\\w$]*)(?![\\w$]|\\s*:)`,
    'g',
  );
  for (let k = 0; k < line.length; k++) {
    const part = line[k]!;
    const root = typeof part !== 'string';
    const from = root ? part[0] : names.get(part)!;
    const end = root ? part[1] : endOf(from);
    const own = code.slice(from, end);
    for (let j = first(from); j < at.length && at[j]! < end; j++) {
      if (isElsewhere(at[j]!)) continue;
      html.push(said[j]!);
      words += sure[j]!;
    }
    for (const m of own.matchAll(/\bimport\(\s*["'`](\.[^"'`]{1,200}\.js)["'`]/g))
      if (!isElsewhere(from + m.index)) later.add(m[1]!);
    // Parts it draws, lists it reads from, and what it is only another name for.
    const small = !root && own.length < 400;
    for (const m of own.matchAll(used)) {
      if (++n > NAMES || seen.size >= MOST_PARTS) break;
      if (n % 5000 === 0) yield;
      const to = m[2]!;
      const def = names.get(to);
      if (def === undefined || seen.has(to) || isElsewhere(from + m.index)) continue;
      const listed = /^[\w$]+\s?=\s*[[{]/.test(code.slice(def, def + 60));
      if (!m[1] && !small && !listed) continue;
      seen.add(to);
      line.push(to);
    }
  }
  // Nothing to follow (another way to pack the code): all of it, which may say a little too much.
  if (!seen.size && words < 20) {
    const all = at.map((p, j) => (isElsewhere(p) ? -1 : j)).filter((j) => j >= 0);
    return {
      html: all.map((j) => said[j]).join(''),
      words: all.reduce((sum, j) => sum + sure[j]!, 0),
      later: [...later],
    };
  }
  return { html: html.join(''), words, later: [...later] };
}
