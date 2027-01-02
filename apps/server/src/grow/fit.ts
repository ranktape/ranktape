import { compactName } from '@ranktape/engine';
import type { Why } from '@ranktape/shared/src/race';

/**
 * Is a search about this product at all? A rival's list is full of searches that only brought somebody by: an
 * app launcher is found for film sites, because one of its thousand add-ons opens them. So a search is
 * suggested only with a reason:
 *
 *  - yours: Google already shows this website for it.
 *  - about: it says what the product is, in the product's own words (its areas, and the searches it is known for).
 *  - page: the rival's page behind it says so, in its title or its address, and the search has no word nobody here knows: the page of
 *    an add-on for "Shottr" says "screenshots" too, and a search for Shottr is still a search for Shottr.
 *  - both: two rivals or more are found for it.
 *
 * No reason isn't proof that it doesn't fit, so such a search is folded away, never thrown away. Words that
 * say nothing by themselves ("manager", "mac", "free") never decide: a password manager is not a clipboard
 * manager.
 */

/** Said about every second product. Alone they tell nothing; all the words of a phrase together do. */
const WEAK = new Set(
  `a about account add ai alternative an and android app application are audio automatic back best build builder button buy bulk can capture change cheap check checker chrome click code color compare
   computer convert converter copy create creator custom data day delete demo desktop detector device do does download downloader easy edit editor email example extension fast file find finder fix
   for format free from full generate generator get good google great guide help home how html idea image in install instant io ios ipad iphone is it key keyboard kit laptop list login mac macbook macos
   maker make manage management manager me mobile model my new news no not number of official old on online open or os page paste pc phone photo picture platform plugin power price pricing print pro program quick
   read reader record remove remover report review run save screen search see send service set setting share shortcut shot show sign simple site size small software solution start store style system tab template test text
   the this time tip to tool top track tracker tutorial type ui update upload url use user version video view viewer vs watch web website what when where which who why widget win window with word
   work write writer year you your`.split(/\s+/),
);

/**
 * Says nothing, not even beside another word: "for windows" is no kind of product, and "paste it" is one
 * word.
 */
const SMALL = new Set(
  'a about all an and are as at be by can do does for from get here how i in into is it its me my new not of on or our out so that the there this to up use vs was what when where which who why will with you your'.split(
    ' ',
  ),
);

/** Nobody's advice: films, games and programs taken without paying, and adult sites. */
const NEVER =
  /\b(porn\w*|xxx|xvideos?|xnxx|hentai|nudes?|onlyfans|sex|escorts?|torrents?|pirate ?bay|1337x|yts|fmhy|fitgirl|dodi|repacks?|crack(ed|s)?|keygen|warez|mod apk|1?tamil ?(mv|rockers|blasters)\w*|movierulz|filmyzilla|123movies|putlocker|fmovies|soap2day|paywall (remover|bypass)|bypass paywalls?)\b/iu;
export const neverFor = (q: string): boolean => NEVER.test(q);

const stem = (w: string): string => {
  const s = w.replace(/(ies)$/u, 'y').replace(/(ings?|ers?|ed|es|s|e)$/u, '');
  return s.length >= 4 ? s : w.replace(/s$/u, '');
};
const split = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 || /\p{Lo}/u.test(w));
const WEAK_STEMS = new Set([...WEAK].map(stem));
const weak = (w: string): boolean => WEAK_STEMS.has(w) || /^\d+$/.test(w);
/** What a text says, word by word, without the small ones. */
const told = (text: string): string[] => [
  ...new Set(
    split(text)
      .filter((w) => !SMALL.has(w))
      .map(stem),
  ),
];
/** A word everybody uses. A rival that is called "Paste" doesn't own every search with "paste" in it. */
export const everyday = (name: string): boolean => split(name).every((w) => weak(stem(w)));

interface Topic {
  /** as people say it: "clipboard manager" */
  name: string;
  words: string[];
  /** enough by itself */
  strong: Set<string>;
}

export interface Product {
  /** most important first */
  areas: Array<{ name: string; searches?: string[]; rivals?: Array<{ name: string }> }>;
  /** searches Google shows the website for, with how often */
  shown: Array<{ q: string; times: number }>;
  /** its own names and its rivals', as they are typed */
  names: string[];
}

/** Shown this often, a search says something about the product. Once or twice is chance. */
const SHOWN_ENOUGH = 30;

/** The devices people name in a search. Words that mean one thing stand together. */
const DEVICES: Array<[device: string, says: RegExp]> = [
  ['iphone', /\b(iphones?|ios)\b/i],
  ['ipad', /\b(ipads?|ipados)\b/i],
  ['android', /\b(android|samsung|pixel phone)\b/i],
  ['mac', /\b(mac|macs|macos|macbooks?|imac|osx|os x)\b/i],
  ['windows', /\b(windows|win ?(7|10|11)|pc)\b/i],
  ['linux', /\b(linux|ubuntu|debian|fedora)\b/i],
  ['chromebook', /\b(chromebooks?|chromeos)\b/i],
];
const devicesIn = (text: string): string[] => DEVICES.filter(([, says]) => says.test(text)).map(([d]) => d);

export interface Asked {
  q: string;
  /** Google shows this website for it */
  you: boolean;
  /** how many rivals are found for it */
  rivals: number;
  /** their pages behind it */
  pages: Array<{ title: string; url: string }>;
  /** it is typed to get to one website */
  finds: boolean;
}

/**
 * Null until somebody wrote down what the product is (its areas). The searches it is shown for only add to
 * that: three of them are no product.
 */
export function fitter(p: Product): ((s: Asked) => Why | null) | null {
  if (!p.areas.length) return null;
  const names = new Set(
    p.names
      .flatMap((n) => [n, ...split(n).filter((w) => w.length >= 5 && !weak(stem(w)))])
      .map(compactName)
      .filter((n) => n.length >= 3),
  );
  const named = (w: string) => names.has(compactName(w));
  const topics: Topic[] = [];
  const learn = (name: string, text: string, alone: boolean) => {
    const words = told(
      split(text)
        .filter((w) => !named(w))
        .join(' '),
    );
    const strong = new Set(alone ? words.filter((w) => !weak(w)) : []);
    const heart = words.filter((w) => !weak(w));
    // "contoso for windows" without the name is "windows": nothing is left of it.
    if (!heart.length && words.length < 2) return;
    topics.push({ name, words, strong });
  };
  for (const a of p.areas) {
    learn(a.name, a.name, true);
    for (const s of a.searches ?? []) learn(a.name, s, false);
  }
  // A word that stands in two of an area's searches or more belongs to it as much as its name does.
  for (const a of p.areas) {
    const seen = new Map<string, number>();
    for (const s of a.searches ?? [])
      for (const w of told(
        split(s)
          .filter((x) => !named(x))
          .join(' '),
      ))
        seen.set(w, (seen.get(w) ?? 0) + 1);
    const own = [...seen].filter(([w, n]) => n >= 2 && !weak(w)).map(([w]) => w);
    if (own.length) topics.push({ name: a.name, words: own, strong: new Set(own) });
  }
  for (const s of p.shown) if (s.times >= SHOWN_ENOUGH) learn(s.q, s.q, false);
  if (!topics.length) return null;

  const about = (text: string): string | null => {
    const has = new Set(told(text));
    for (const t of topics) if ([...t.strong].some((w) => has.has(w))) return t.name;
    // All the words of a phrase, and at least two of them: "copy text from image" is, "text" is not.
    for (const t of topics) if (t.words.length >= 2 && t.words.every((w) => has.has(w))) return t.name;
    return null;
  };
  const ours = new Set(topics.flatMap((t) => t.words));
  // A product that says "for Windows" and "for Mac" and nothing of a phone has no answer for somebody with an
  // iPhone.
  const runsOn = new Set(devicesIn(p.areas.flatMap((a) => [a.name, ...(a.searches ?? [])]).join(' · ')));

  return ({ q, you, rivals, pages, finds }) => {
    if (you) return { kind: 'yours', with: '' };
    const on = runsOn.size ? devicesIn(q) : [];
    if (on.length && !on.some((d) => runsOn.has(d))) return null;
    const said = about(q);
    if (said) return { kind: 'about', with: said };
    if (finds) return null;
    const words = told(q);
    if (words.length >= 2 && words.every((w) => weak(w) || ours.has(w)))
      for (const x of pages) {
        // What stands in brackets is said by the way.
        const t = about(`${x.title.replace(/\([^)]*\)/gu, ' ')} ${address(x.url)}`);
        if (t) return { kind: 'page', with: t };
      }
    return rivals >= 2 ? { kind: 'both', with: String(rivals) } : null;
  };
}

function address(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    // Not an address, or one with a broken % sign: its title speaks alone.
    return '';
  }
}

/** How much each reason is worth in the order. Only an order, never shown. */
export const SURE_OF: Record<Why['kind'], number> = { yours: 1, about: 1, page: 0.6, both: 0.5 };
