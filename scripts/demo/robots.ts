/** The demo shop's robots: 430 in thirty days, one in eleven sent by a spam link. */
export const demoRobots = (now: number): Array<{ k: number; at: number; spam: boolean }> =>
  Array.from({ length: 430 }, (_, k) => ({ k, at: now - ((k * 7919) % (30 * 86_400)) * 1000, spam: k % 11 === 0 }));

/**
 * Two robots the door lets in, each under many names: one from nine countries within a minute, one that walks
 * the site from one town for weeks. They leave the numbers again by the real judge
 * (apps/server/src/robots/keepout.ts).
 */
const TOWNS: Array<[string, string, number, number]> = [
  ['KH', 'Phnom Penh', 11.56, 104.92],
  ['ID', 'Bandung', -6.92, 107.61],
  ['NG', 'Ibadan', 7.38, 3.95],
  ['PE', 'Arequipa', -16.41, -71.54],
  ['ES', 'Murcia', 37.98, -1.13],
  ['IQ', 'Basra', 30.51, 47.78],
  ['CO', 'Cali', 3.45, -76.53],
  ['JP', 'Sendai', 38.27, 140.87],
  ['UA', 'Dnipro', 48.46, 35.05],
];
const PAGES = [
  '/pricing',
  '/features/recurring-billing',
  '/docs/api',
  '/blog/best-invoice-apps-2026',
  '/templates/invoice-template',
  '/docs/getting-started',
  '/blog/get-paid-faster',
  '/about',
];
interface DemoDisguise {
  vid: string;
  at: number;
  page: string;
  lang: string;
  width: number;
  geo: { country: string; region: string; city: string; lat: number; lon: number; tz: string };
}
export const demoDisguises = (now: number): DemoDisguise[] => [
  ...Array.from({ length: 14 }, (_, k) => {
    const [country, city, lat, lon] = TOWNS[(k * 5) % 9]!;
    return {
      vid: `names${String(k).padStart(8, '0')}`,
      at: now - 26 * 3_600_000 + k * 2850,
      page: PAGES[k % 8]!,
      lang: 'en',
      width: 1280,
      geo: { country, region: '', city, lat, lon, tz: '' },
    };
  }),
  ...Array.from({ length: 23 }, (_, k) => ({
    vid: `walks${String(k).padStart(8, '0')}`,
    at: now - 27 * 86_400_000 + k * 1.13 * 86_400_000,
    page: PAGES[(k * 3) % 8]!,
    lang: 'zh',
    width: 1366,
    geo: { country: 'HK', region: '', city: 'Hong Kong', lat: 22.28, lon: 114.16, tz: '' },
  })),
];
