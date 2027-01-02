import { wordsOn } from '@ranktape/engine';
import { openPage, ROBOT_NAMES, safeFetch, type FetchResult } from '../growth/safe-fetch';
import { isAllowed, parseRobots } from '../growth/robots';
import { gently } from '../lib/gently';
import { hostOf } from './ask';
import { proofOf } from './asks';
import { codeOf, undraw, type Drawn } from './drawn';
import { READER, readFront } from './front';
import type { Kind } from './kinds';
import { askedFor, theShelf } from './shelf';

/**
 * What a website's first page answers today, read exactly the way the old copies are (front.ts). So a site
 * that is a week old, and in no copy yet, can be laid beside launches that were a year in.
 */
export interface Today {
  /** when it was read */
  at: number;
  /** the questions it answers, each with what answers it: “$9 a month”, or "/pricing" */
  answers: Partial<Record<Kind, string>>;
  /** it came without its words, and its code didn't tell them either */
  empty: boolean;
  /**
   * it came without its words, and this is what its code draws in the browser: people see it, most readers
   * don't
   */
  drawn?: true;
  /** why it could not be read, in plain words */
  why?: string;
}

/**
 * Under this many words there was nothing to read. The launches it is laid beside were counted from the same
 * number on.
 */
export const NO_WORDS = 20;
/** Pages opened at the same moment. */
const AT_ONCE = 6;
/**
 * Letters of a file of code. The page itself stands at its end, so of a longer one there is nothing worth
 * reading.
 */
const A_FILE = 3_000_000;
/** Pieces of the first page kept in files of their own. */
const PIECES = 3;

export class TooMany extends Error {
  constructor() {
    super('Many people are looking right now. Try again in a few seconds.');
  }
}

type Open = (
  url: string,
  o: { timeoutMs: number; maxBytes: number },
) => Promise<Pick<FetchResult, 'status' | 'url' | 'text' | 'headers' | 'truncated'>>;
let open: Open = openPage;
let small: Open = safeFetch;
/** Tests bring pages of their own. */
export function pagesForTests(f: Open | null): void {
  open = f ?? openPage;
  small = f ?? safeFetch;
}

/** The last time it was read, however long ago. */
export function lastRead(site: string): Today | null {
  const r = theShelf().query('SELECT body FROM today WHERE site = ? AND by = ?').get(site, READER) as {
    body: string;
  } | null;
  return r && (JSON.parse(r.body) as Today);
}

/** One file of code of the site's own. Nothing, when it is another thing than code, or too long. */
async function codeAt(url: string): Promise<string> {
  try {
    const f = await small(url, { timeoutMs: 9000, maxBytes: A_FILE });
    return f.status < 400 && !f.truncated && !/^\s*</.test(f.text) ? f.text : '';
  } catch (e) {
    console.warn('[rewind] a file of code did not open:', (e as Error).message);
    return '';
  }
}

/** Turning code into a page takes memory while it lasts, so it is done for one site at a time. */
let line: Promise<unknown> = Promise.resolve();
const inLine = <T>(work: () => Promise<T>): Promise<T> => {
  // Whoever stands before may have failed: they hear of it themselves, and the line goes on.
  const mine = line.then(work, work);
  line = mine;
  return mine;
};

/** What a page without words draws in the browser, told by its code (drawn.ts). */
async function drawnOf(page: string, at: string): Promise<{ html: string; words: number }> {
  const read = async (urls: string[]) => {
    const files = await Promise.all(urls.map(async (url) => ({ url, code: await codeAt(url) })));
    return inLine(async () => {
      const out: Drawn[] = [];
      for (const { url, code } of files) {
        if (!code) continue;
        const d = await gently(undraw(code));
        out.push({ ...d, later: d.later.map((l) => new URL(l, url).href).filter((l) => !urls.includes(l)) });
      }
      return out;
    });
  };
  const first = await read(codeOf(page, at));
  const pieces = [...new Set(first.flatMap((f) => f.later))].slice(0, PIECES);
  const all = [...first, ...(pieces.length ? await read(pieces) : [])];
  return { html: all.map((f) => f.html).join(''), words: all.reduce((n, f) => n + f.words, 0) };
}

/** `site` is the very address to open: a shop at shop.example.com is not example.com. */
async function read(site: string): Promise<Today> {
  const at = Date.now();
  // A site may ask us, by name, to stay away. A rule for every robot is about those that come by themselves;
  // here somebody asked for this one page.
  const robots = await small(`https://${site}/robots.txt`, { timeoutMs: 5000, maxBytes: 200_000 }).then(
    (r) => (r.status < 400 && !/^\s*</.test(r.text) ? r.text : ''),
    () => '',
  );
  const rules = parseRobots(robots);
  if (!isAllowed({ ...rules, groups: rules.groups.filter((g) => !g.agents.includes('*')) }, ROBOT_NAMES, '/'))
    return { at, answers: {}, empty: false, why: `${site} asks our reader, by name, to stay away.` };
  const o = { timeoutMs: 9000, maxBytes: 2_000_000 };
  let page: Awaited<ReturnType<Open>>;
  try {
    // Some answer only with the "www." in front. When neither does, what is told is about the address that
    // was typed.
    page = await open(`https://${site}/`, o).catch((first: Error) =>
      open(`https://www.${site}/`, o).catch(() => {
        throw first;
      }),
    );
  } catch (e) {
    return { at, answers: {}, empty: false, why: (e as Error).message };
  }
  if (page.status >= 400)
    return {
      at,
      answers: {},
      empty: false,
      why: [401, 403, 429].includes(page.status)
        ? `${site} turned our reader away.`
        : `${site} answered ${page.status}.`,
    };
  const type = page.headers.get('content-type') ?? '';
  if (type && !/html/i.test(type)) return { at, answers: {}, empty: false, why: `${site} opens a file, not a page.` };
  // A name that leads to another one: the links are that one's.
  const lives = hostOf(new URL(page.url).hostname) ?? site;
  const drawn = wordsOn(page.text) < NO_WORDS ? await drawnOf(page.text, page.url) : null;
  const tells = drawn !== null && drawn.words >= NO_WORDS;
  const front = await gently(readFront(tells ? page.text + drawn.html : page.text, lives));
  return {
    at,
    answers: Object.fromEntries(proofOf(front, lives)),
    empty: drawn !== null && !tells,
    ...(tells ? { drawn: true } : {}),
  };
}

const going = new Map<string, Promise<Today>>();

/**
 * Read its first page now, unless that was done less than `fresh` ago. Whoever asks at the same moment waits
 * together.
 */
export async function readToday(site: string, fresh = 10 * 60_000): Promise<Today> {
  const had = lastRead(site);
  if (had && Date.now() - had.at < fresh) return had;
  const same = going.get(site);
  if (same) return same;
  if (going.size >= AT_ONCE) throw new TooMany();
  const one = read(site)
    .then((t) => {
      const db = theShelf();
      askedFor(db, site);
      // A site that didn't open today keeps what it said the last time it did.
      const keep = t.why && had && !had.why ? { ...had, at: t.at } : t;
      db.query('INSERT OR REPLACE INTO today (site, by, body) VALUES (?, ?, ?)').run(
        site,
        READER,
        JSON.stringify(keep),
      );
      return t;
    })
    .finally(() => going.delete(site));
  going.set(site, one);
  return one;
}
