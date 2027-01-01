export interface Nearest {
  to: string;
  how: 'page' | 'section';
  score: number;
}

const SMALL = new Set([
  'a',
  'an',
  'the',
  'of',
  'for',
  'to',
  'in',
  'on',
  'and',
  'or',
  'with',
  'your',
  'you',
  'my',
  'is',
  'are',
  'how',
  'what',
  'html',
  'htm',
  'php',
  'aspx',
  'index',
  'page',
  'en',
  'www',
]);
export const CLOSE = 0.5;

const clean = (path: string) => {
  let p = path.split(/[?#]/)[0]!;
  try {
    p = decodeURIComponent(p);
  } catch {}
  return `/${p.toLowerCase().split('/').filter(Boolean).join('/')}`;
};
const words = (path: string): string[] => [
  ...new Set(
    clean(path)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !SMALL.has(w)),
  ),
];

export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (/\d/.test(a + b) || s.length < 4) return s.length >= 3 && !/\d/.test(a + b) && l === `${s}s`;
  if (l.startsWith(s) && l.length - s.length <= 3) return true;
  const stem = (w: string) => w.replace(/(ing|ers?|es|ed|s|e)$/, '');
  if (stem(a).length >= 4 && stem(a) === stem(b)) return true;
  if (s.length < 6 || l.length - s.length > 1) return false;
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i + (s.length === l.length ? 1 : 0)) === l.slice(i + 1);
}

const USUAL: Array<[RegExp, string]> = [
  [/(?<![\p{L}\p{N}])(get|getting|quick)-?start(ed)?(?![\p{L}\p{N}])/gu, 'getstarted'],
  [/(?<![\p{L}\p{N}])(sign-?up|register|registration|create-account|join)(?![\p{L}\p{N}])/gu, 'signup'],
  [/(?<![\p{L}\p{N}])(log-?in|sign-?in)(?![\p{L}\p{N}])/gu, 'login'],
  [/(?<![\p{L}\p{N}])(plans?|pricing|prices?|costs?)(?![\p{L}\p{N}])/gu, 'pricing'],
  [
    /(?<![\p{L}\p{N}])(docs?|documentation|help-center|help|support|guides?|knowledge-?base|kb)(?![\p{L}\p{N}])/gu,
    'docs',
  ],
  [/(?<![\p{L}\p{N}])(blog|articles?|posts?|news)(?![\p{L}\p{N}])/gu, 'blog'],
  [/(?<![\p{L}\p{N}])(about|company|our-story|who-we-are)(?![\p{L}\p{N}])/gu, 'about'],
  [/(?<![\p{L}\p{N}])(compare|comparisons?|vs|versus)(?![\p{L}\p{N}])/gu, 'compare'],
];
const usual = (path: string) => USUAL.reduce((p, [names, one]) => p.replace(names, one), clean(path));

export function pageFinder(pages: string[]): (asked: string) => Nearest | null {
  const real = [...new Set(pages.map(clean))].filter((p) => p !== '/');
  const own = index(real);
  let named: { find: ReturnType<typeof index>; to: Map<string, string> } | undefined;
  return (asked) => {
    const found = own(asked, false);
    if (found?.how === 'page') return found;
    if (!named) {
      const to = new Map<string, string>();
      for (const p of real) if (!to.has(usual(p))) to.set(usual(p), p);
      named = { find: index([...to.keys()]), to };
    }
    const from = clean(asked);
    const by = named.find(usual(asked), true);
    const page = by && named.to.get(by.to)!;
    return page && page !== from ? { ...by, to: page } : found;
  };
}
export const nearestPage = (asked: string, pages: string[]): Nearest | null => pageFinder(pages)(asked);

function index(real: string[]): (asked: string, whole: boolean) => Nearest | null {
  const all = real.map((p) => ({ p, w: words(p) }));
  const pagesWith = new Map<string, number[]>();
  all.forEach(({ w }, i) => w.forEach((x) => (pagesWith.get(x) ?? pagesWith.set(x, []).get(x)!).push(i)));
  const alike = new Map<string, string[]>();
  for (const x of pagesWith.keys())
    (alike.get(x.slice(0, 2)) ?? alike.set(x.slice(0, 2), []).get(x.slice(0, 2))!).push(x);
  const weights = new Map<string, number>();
  const weight = (w: string): number => {
    let n = weights.get(w);
    if (n === undefined) {
      const on = new Set(
        (alike.get(w.slice(0, 2)) ?? []).filter((x) => sameWord(w, x)).flatMap((x) => pagesWith.get(x)!),
      );
      weights.set(w, (n = Math.log(1 + all.length / (0.5 + on.size))));
    }
    return n;
  };
  const sum = (list: string[]) => list.reduce((n, x) => n + weight(x), 0);
  const first = (p: string) => p.split('/')[1]!;
  const known = new Set(real);

  return (asked, whole) => {
    const from = clean(asked);
    const want = words(from);
    if (!want.length) return null;
    const hit = new Set([...pagesWith.keys()].filter((x) => want.some((y) => sameWord(x, y))));
    const near = new Set([...hit].flatMap((x) => pagesWith.get(x)!));
    let best: Nearest | null = null;
    for (const i of [...near].sort((a, b) => a - b)) {
      const { p, w } = all[i]!;
      if (p === from && !whole) continue;
      if (from.startsWith(`${p}/`) && real.filter((x) => x.startsWith(`${p}/`)).length >= 2) continue;
      const shared = w.filter((x) => hit.has(x));
      const extra = want.filter((y) => !w.some((x) => sameWord(x, y)));
      if (whole && extra.length) continue;
      const overlap = sum(shared) / (sum(w) + sum(extra));
      const full = (sum(shared) / sum(w)) * (0.62 + (0.2 * shared.length) / want.length);
      const place = first(p) === first(from) || !from.slice(1).includes('/') ? 1 : 0.8;
      const score = Math.min(1, Math.max(overlap, w.length === shared.length ? full : 0) * place);
      if (!best || score > best.score || (score === best.score && p.length < best.to.length))
        best = { to: p, how: 'page', score };
    }
    if (best && best.score >= CLOSE) return { ...best, score: Math.round(best.score * 100) / 100 };
    const section = `/${first(from)}`;
    return !whole && section !== from && known.has(section) ? { to: section, how: 'section', score: 0 } : null;
  };
}

export const looksLikeAPage = (path: string): boolean =>
  !/^\/(\.well-known|cdn-cgi|_next|api|wp-(admin|includes|content|json)|static|assets)(\/|$)/i.test(path) &&
  !/\.(?!html?$|php$|aspx?$)[a-z0-9]{1,8}$/i.test(path.split(/[?#]/)[0]!);
