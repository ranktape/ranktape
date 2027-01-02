import type { Look } from './swarm';

/** Made-up visits (no real visitor is in here), the same on every run. */
export function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(l: readonly T[]): T => l[Math.floor(next() * l.length)]!;
  return { next, pick, chance: (p: number) => next() < p };
}
export const DAY = 86_400_000;
export const START = Date.parse('2026-12-01T00:00:00Z');
let id = 0;
export const visit = (v: Partial<Look>): Look => {
  id++;
  return {
    sid: `s${id}`,
    vid: `v${id}`,
    at: START,
    country: 'US',
    lang: 'en',
    device: 'desktop',
    browser: 'Chrome',
    os: 'Windows',
    w: 1920,
    entry: '/',
    bare: true,
    quiet: true,
    ...v,
  };
};

export const PLACES: Array<[string, string]> = [
  ['US', 'en'],
  ['US', 'en'],
  ['US', 'en'],
  ['IN', 'en'],
  ['IN', 'en'],
  ['GB', 'en'],
  ['DE', 'de'],
  ['DE', 'en'],
  ['FR', 'fr'],
  ['BR', 'pt'],
  ['ES', 'es'],
  ['JP', 'ja'],
  ['CA', 'en'],
  ['NL', 'nl'],
  ['NL', 'en'],
  ['PL', 'pl'],
  ['ID', 'id'],
  ['TR', 'tr'],
  ['HK', 'zh'],
  ['SG', 'en'],
];
export const SCREENS: Array<[string, string, string, number]> = [
  ['desktop', 'Chrome', 'Windows', 1920],
  ['desktop', 'Chrome', 'Windows', 1536],
  ['desktop', 'Chrome', 'macOS', 1440],
  ['desktop', 'Safari', 'macOS', 1512],
  ['desktop', 'Firefox', 'Windows', 1920],
  ['mobile', 'Safari', 'iOS', 390],
  ['mobile', 'Safari', 'iOS', 393],
  ['mobile', 'Chrome', 'Android', 412],
  ['mobile', 'Chrome', 'Android', 360],
];

/** People: how many leave at once, how many come with no trail, how many land on an inner page. */
export function people(
  r: ReturnType<typeof dice>,
  n: number,
  {
    days = 28,
    quiet = 0.4,
    bare = 0.45,
    inner = 0.4,
    pages = 30,
    at,
    from,
    page,
  }: {
    days?: number;
    quiet?: number;
    bare?: number;
    inner?: number;
    pages?: number;
    at?: () => number;
    from?: Array<[string, string]>;
    page?: string;
  } = {},
): Look[] {
  return Array.from({ length: n }, () => {
    const [country, lang] = r.pick(from ?? PLACES);
    const [device, browser, os, w] = r.pick(SCREENS);
    const entry = page ?? (r.chance(inner) ? `/p${1 + Math.floor(r.next() ** 2 * pages)}` : '/');
    return visit({
      at: at ? at() : START + r.next() * days * DAY,
      country,
      lang,
      device,
      browser,
      os,
      w,
      entry,
      bare: r.chance(bare),
      quiet: r.chance(quiet),
    });
  });
}
