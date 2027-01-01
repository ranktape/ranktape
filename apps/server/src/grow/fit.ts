import { compactName } from '@ranktape/engine';
import type { Why } from '@ranktape/shared/src/race';

const WEAK = new Set(
  `a about account add ai alternative an and android app application are audio automatic back best build builder button buy bulk can capture change cheap check checker chrome click code color compare
   computer convert converter copy create creator custom data day delete demo desktop detector device do does download downloader easy edit editor email example extension fast file find finder fix
   for format free from full generate generator get good google great guide help home how html idea image in install instant io ios ipad iphone is it key keyboard kit laptop list login mac macbook macos
   maker make manage management manager me mobile model my new news no not number of official old on online open or os page paste pc phone photo picture platform plugin power price pricing print pro program quick
   read reader record remove remover report review run save screen search see send service set setting share shortcut shot show sign simple site size small software solution start store style system tab template test text
   the this time tip to tool top track tracker tutorial type ui update upload url use user version video view viewer vs watch web website what when where which who why widget win window with word
   work write writer year you your`.split(/\s+/),
);

const SMALL = new Set(
  'a about all an and are as at be by can do does for from get here how i in into is it its me my new not of on or our out so that the there this to up use vs was what when where which who why will with you your'.split(
    ' ',
  ),
);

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
const told = (text: string): string[] => [
  ...new Set(
    split(text)
      .filter((w) => !SMALL.has(w))
      .map(stem),
  ),
];
export const everyday = (name: string): boolean => split(name).every((w) => weak(stem(w)));

interface Topic {
  name: string;
  words: string[];
  strong: Set<string>;
}

export interface Product {
  areas: Array<{ name: string; searches?: string[]; rivals?: Array<{ name: string }> }>;
  shown: Array<{ q: string; times: number }>;
  names: string[];
}

const SHOWN_ENOUGH = 30;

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
  you: boolean;
  rivals: number;
  pages: Array<{ title: string; url: string }>;
  finds: boolean;
}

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
    if (!heart.length && words.length < 2) return;
    topics.push({ name, words, strong });
  };
  for (const a of p.areas) {
    learn(a.name, a.name, true);
    for (const s of a.searches ?? []) learn(a.name, s, false);
  }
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
    for (const t of topics) if (t.words.length >= 2 && t.words.every((w) => has.has(w))) return t.name;
    return null;
  };
  const ours = new Set(topics.flatMap((t) => t.words));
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
    return '';
  }
}

export const SURE_OF: Record<Why['kind'], number> = { yours: 1, about: 1, page: 0.6, both: 0.5 };
