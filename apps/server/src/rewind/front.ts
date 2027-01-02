import { asMeant, hasInside, NOT_SAID, onePass } from '@ranktape/engine';
import { A_SAYING, elsewhere, headed, madeBy, named, priceIn, said, sells } from './asks';
import { kindOf, pageOf, type Kind, type Page } from './kinds';

/**
 * The home page as it was that day: what it called itself, its big words, and what it led to.
 *
 * The old copies hold every kind of page there ever was, broken ones and traps among them, and this server
 * does one thing at a time. So a page is read once, from its first letter to its last (the engine's
 * onepass.ts), and others get a turn in between.
 */
export interface Front {
  title: string;
  /** the big words on it */
  big: string;
  links: Page[];
  /**
   * What it says itself, each with its words: a price in the middle of a text ("$9 a month"), a part with a
   * heading ("Simple pricing"), a button ("Pricing"), or a door at somebody else's address (its Discord).
   */
  says: Array<[Kind, string]>;
}

/**
 * One more when a first page is read in another way, by this file, asks.ts or kinds.ts. What was read before,
 * in old copies and on today's pages, is then read again.
 */
export const READER = 4;

const MOST_LINKS = 200;
/** Addresses looked at to find those: a page may repeat one link a hundred thousand times. */
const MOST_TRIED = 5_000;
/** This many letters in a row, each in a tag of its own, are a word spelled out. */
const SPELLED = 4;
/** Letters of a headline worth keeping. One that is never closed would go on to the end of the page. */
const LONG_LINE = 4_000;
/** Pieces read before the others get a turn. */
const A_BREATH = 4_000;
/** Text is looked through this many letters at a time. */
const A_LOOK = 6_000;
/** The words on a link or a button that are looked at. A longer one is a card, not a name. */
const A_NAME = 80;
/** This many questions with a heading each are a list of questions, whatever stands above them. */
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
/** Without the marks nobody sees, and with one space where there were many. */
const tidied = (text: string): string =>
  text
    .replace(/[\u200b\u2060\ufeff\u00ad]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const plain = (text: string): string => tidied(letters(text));

/**
 * The words of a headline, from the pieces it is written in. A word often stands in a tag of its own, so
 * pieces are kept apart; but where each letter does ("w", "o", "r", "d", to move them one by one), they are a
 * word again.
 */
function sentence(pieces: string[]): string {
  const out: string[] = [];
  let run: string[] = [];
  const end = () => {
    const spelled = run.filter((p) => p.trim()).length;
    const gaps = run.length - spelled;
    // A gap after every letter is only how the page was typed; a gap now and then is between two words.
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

/** A heading while it is being read. */
interface Line {
  tag: string;
  /** its name for people who listen to the page */
  told: string;
  heard: string[];
  all: string[];
  long: number;
  /** inside something the page hides from listeners: which tag, and how many of them deep */
  hides: string;
  deep: number;
  /** a link, or with a link in it: the title of an article, more often than not */
  linked: boolean;
}

const HEADING = /^h[1-6]$/;
/** What else can hold a question of a list of questions. */
const ENTRY = new Set(['summary', 'dt']);

/** A link, a button, or one entry of a list while its words are being read. */
interface Door {
  tag: string;
  /** its name for people who listen to the page */
  told: string;
  words: string;
  /** where a link leads, as it is written there */
  to: string;
  /** "made by" stands right before it */
  maker: boolean;
}
/** "For freelancers" is who it is for. "For free", "For Android" and "For example" are not. */
const FOR_WHOM =
  /^for (?!(more|example|free|sale|rent|the|your|a|an|every|all|any|only|just|now|each|us|you|me|ios|iphone|ipad|android|mac|macos|windows|linux|desktop|mobile|web|chrome|firefox|safari|slack|figma)\b)[\p{L}\p{N}]/iu;

export function* readFront(html: string, site: string): Generator<undefined, Front, undefined> {
  const links = new Map<string, Page>();
  const says = new Map<Kind, string>();
  /** questions that stand as a heading, and parts called "For freelancers" */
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
  /**
   * One line that stands by itself: a heading, or an entry of a list. The title of an article is a link, and
   * asks nobody.
   */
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
      // An entry that opens when it is pressed is a button.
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
        // Two pieces are two words. One long piece, cut to be looked through, is not.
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
    // A heading that was never closed ends where the next one starts, as it does in a browser.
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
      // Looked at only where it can be: "by" right before the link.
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

/**
 * Where a link leads: a page of the site, a part of this one that says what it is ("#pricing"), or its
 * Discord.
 */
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

/** "discord.gg/abc" in "https://discord.gg/abc?x=1". */
const hostIn = (href: string): string =>
  plain(href)
    .replace(/^https?:\/\/(www\.)?/i, '')
    .replace(/[?#].*$/, '');
