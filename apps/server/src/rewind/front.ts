import { asMeant, hasInside, NOT_SAID, onePass } from '@ranktape/engine';
import { A_SAYING, elsewhere, headed, madeBy, named, priceIn, said, sells } from './asks';
import { kindOf, pageOf, type Kind, type Page } from './kinds';

export interface Front {
  title: string;
  big: string;
  links: Page[];
  says: Array<[Kind, string]>;
}

export const READER = 4;

const MOST_LINKS = 200;
const MOST_TRIED = 5_000;
const SPELLED = 4;
const LONG_LINE = 4_000;
const A_BREATH = 4_000;
const A_LOOK = 6_000;
const A_NAME = 80;
const A_LIST = 3;

const attribute = (name: string) =>
  new RegExp(`(?:^|[\\s"'/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
const HREF = attribute('href');
const LABEL = attribute('aria-label');
const HIDDEN = attribute('aria-hidden');
const ID = attribute('id');
const valueOf = (inside: string, which: RegExp): string => {
  const m = which.exec(inside);
  return m?.[1] ?? m?.[2] ?? m?.[3] ?? '';
};

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  dollar: '$',
  middot: '·',
  bull: '•',
  shy: '',
};
const letters = (text: string): string =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(
          Math.min(0x10ffff, e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) || 32,
        )
      : (ENTITIES[e.toLowerCase()] ?? m),
  );
const tidied = (text: string): string =>
  text
    .replace(/[\u200b\u2060\ufeff\u00ad]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const plain = (text: string): string => tidied(letters(text));

function sentence(pieces: string[]): string {
  const out: string[] = [];
  let run: string[] = [];
  const end = () => {
    const spelled = run.filter((p) => p.trim()).length;
    const gaps = run.length - spelled;
    if (spelled >= SPELLED) out.push(run.map((p) => (p.trim() ? p : gaps >= spelled - 1 ? '' : ' ')).join(''));
    else out.push(...run);
    run = [];
  };
  for (const p of pieces.map(letters)) {
    const long = [...p.trim().slice(0, 9)].length;
    if (long === 1 || (long === 0 && run.length)) run.push(p);
    else if (long) {
      end();
      out.push(p);
    }
  }
  end();
  return tidied(out.join(' ')).replace(/ (?=[.,!?;:…](?: |$))/g, '');
}

interface Line {
  tag: string;
  told: string;
  heard: string[];
  all: string[];
  long: number;
  hides: string;
  deep: number;
  linked: boolean;
}

const HEADING = /^h[1-6]$/;
const ENTRY = new Set(['summary', 'dt']);

interface Door {
  tag: string;
  told: string;
  words: string;
  to: string;
  maker: boolean;
}
const FOR_WHOM =
  /^for (?!(more|example|free|sale|rent|the|your|a|an|every|all|any|only|just|now|each|us|you|me|ios|iphone|ipad|android|mac|macos|windows|linux|desktop|mobile|web|chrome|firefox|safari|slack|figma)\b)[\p{L}\p{N}]/iu;

export function* readFront(html: string, site: string): Generator<undefined, Front, undefined> {
  const links = new Map<string, Page>();
  const says = new Map<Kind, string>();
  const questions = new Set<string>();
  const forWhom = new Set<string>();
  let title: string | null = null;
  let titled = false;
  let big = '';
  let line: Line | null = null;
  let door: Door | null = null;
  let linked = false;
  let text = '';
  let last = '';
  let price: string | null = null;
  let buy = false;
  let tried = 0;
  let doors = 0;
  let n = 0;

  const found = (kind: Kind | null, words: string) => {
    if (kind && !says.has(kind)) says.set(kind, words.slice(0, A_SAYING).trim());
  };
  const lookThrough = () => {
    const now = tidied(letters(text));
    for (const [kind, words] of said(now, (k) => says.has(k))) found(kind, words);
    price ??= priceIn(now);
    text = text.slice(-A_SAYING);
  };
  const stands = (words: string, inLink: boolean) => {
    found(inLink ? named(words, site) : headed(words, site), words);
    if (inLink || words.length > 120) return;
    if (questions.size < A_LIST && /\?$/.test(words)) questions.add(words);
    else if (forWhom.size < 2 && FOR_WHOM.test(words) && words.split(' ').length <= 4) forWhom.add(words);
  };
  const shut = () => {
    if (!door) return;
    const words = plain(door.words).slice(0, A_NAME) || door.told;
    if (door.maker) found('about', `by ${words}`);
    if (ENTRY.has(door.tag)) stands(words, false);
    else {
      found(named(words, site, door.to), words);
      buy ||= sells(words);
      if (door.tag === 'button' && /\?$/.test(words)) stands(words, false);
    }
    door = null;
  };

  for (const p of onePass(html)) {
    if (++n % A_BREATH === 0) yield;
    if (p.is === 'words') {
      if (titled) {
        title ??= plain(html.slice(p.from, p.to));
        continue;
      }
      for (let from = p.from; from < p.to; from += A_LOOK) {
        text += `${from === p.from ? ' ' : ''}${html.slice(from, Math.min(p.to, from + A_LOOK))}`;
        if (text.length < A_LOOK) continue;
        lookThrough();
        yield;
      }
      if (/\S/.test(html.slice(p.from, Math.min(p.to, p.from + 40))))
        last = html.slice(Math.max(p.from, p.to - 40), p.to);
      if (door && door.words.length < A_NAME) door.words += ` ${html.slice(p.from, Math.min(p.to, p.from + A_NAME))}`;
      if (!line || line.long > LONG_LINE) continue;
      const words = html.slice(p.from, Math.min(p.to, p.from + LONG_LINE));
      line.long += words.length;
      line.all.push(words);
      if (!line.deep) line.heard.push(words);
      continue;
    }
    titled = p.tag === 'title' && p.is === 'open';
    const heading = HEADING.test(p.tag);
    if (line && (p.is === 'close' ? p.tag === line.tag : heading)) {
      const words = asMeant(line.told, sentence(line.heard), sentence(line.all));
      if (line.tag === 'h1') big ||= words;
      stands(words, linked || line.linked);
      line = null;
    }
    const isDoor = p.tag === 'a' || p.tag === 'button' || ENTRY.has(p.tag);
    if (door && (isDoor || p.tag === 'dd')) shut();
    if (p.is === 'close') {
      if (p.tag === 'a') linked = false;
      if (line?.deep && p.tag === line.hides) line.deep--;
      continue;
    }
    const inside: string = isDoor || p.tag === 'section' || heading || line ? html.slice(p.from, p.to) : '';
    let maker = false;
    let href = '';
    if (p.tag === 'a') {
      href = valueOf(inside, HREF);
      linked = true;
      if (line) line.linked = true;
      maker = !says.has('about') && /\b(by|of)(\s|&nbsp;|&#160;)*$/i.test(last) && madeBy(plain(text.slice(-240)));
      if (links.size < MOST_LINKS && tried++ < MOST_TRIED) {
        const to = linkOf(href, site);
        if (typeof to === 'string') found(to, hostIn(href));
        else if (to) links.set(`${to.door}:${to.path.toLowerCase()}`, to);
      }
    }
    if (isDoor && doors++ < MOST_TRIED)
      door = { tag: p.tag, told: plain(valueOf(inside, LABEL)), words: '', to: href, maker };
    if (heading || p.tag === 'section') {
      const id = valueOf(inside, ID);
      if (id) found(kindOf({ door: '', path: `/#${id.slice(0, 60)}` }, site), `#${id.slice(0, 60)}`);
    }
    if (heading)
      line = {
        tag: p.tag,
        told: plain(valueOf(inside, LABEL)),
        heard: [],
        all: [],
        long: 0,
        hides: '',
        deep: 0,
        linked,
      };
    else if (line && hasInside(html, p)) {
      if (line.deep) line.deep += p.tag === line.hides ? 1 : 0;
      else if (NOT_SAID.has(p.tag) || valueOf(inside, HIDDEN).toLowerCase() === 'true')
        [line.hides, line.deep] = [p.tag, 1];
    }
  }
  shut();
  lookThrough();
  if (buy && price) found('prices', price);
  if (questions.size >= A_LIST) found('docs', [...questions][0]!);
  if (forWhom.size > 1) found('uses', [...forWhom][0]!);
  return { title: (title ?? '').slice(0, 160), big: big.slice(0, 160), links: [...links.values()], says: [...says] };
}

function linkOf(href: string, site: string): Page | Kind | null {
  if (!href) return null;
  let to: URL;
  try {
    to = new URL(plain(href), `https://${site}/`);
  } catch {
    return null;
  }
  const p = pageOf(to.href, site);
  if (!p) return elsewhere(to, site);
  if (p.door || p.path) return p;
  const part = { door: '', path: `/${to.hash}`.slice(0, 60) };
  return to.hash.length > 1 && kindOf(part, site) ? part : null;
}

const hostIn = (href: string): string =>
  plain(href)
    .replace(/^https?:\/\/(www\.)?/i, '')
    .replace(/[?#].*$/, '');
