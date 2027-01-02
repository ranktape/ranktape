/**
 * Where people click on the demo website, element by element. The selectors are the ones the real tracker
 * produces on those pages, so the demo's clicks land on the real buttons. Used by the seed and the live
 * simulator.
 */
import type { ClickHit } from '../../packages/shared/src/index';

interface DemoElement {
  s: string;
  l?: string;
  i?: 1;
  /** how often it gets clicked */
  w: number;
  px: number;
  py: number;
  /** clicking it leads to this page */
  to?: string;
}

const NAV: DemoElement[] = [
  { s: 'nav > a.brand:nth-of-type(1)', l: 'Acme Invoices', i: 1, w: 2, px: 210, py: 80, to: '/' },
  { s: 'nav > a:nth-of-type(2)', l: 'Features', i: 1, w: 8, px: 620, py: 80, to: '/features' },
  { s: 'nav > a:nth-of-type(3)', l: 'Pricing', i: 1, w: 16, px: 673, py: 80, to: '/pricing' },
  { s: 'nav > a:nth-of-type(4)', l: 'Blog', i: 1, w: 1, px: 715, py: 80 },
  { s: 'nav > a.btn:nth-of-type(5)', l: 'Start free trial', i: 1, w: 7, px: 787, py: 80, to: '/signup' },
];

const DEMO_CLICKS: Record<string, DemoElement[]> = {
  '/': [
    ...NAV,
    { s: 'a#hero-cta', l: 'Start free trial', i: 1, w: 28, px: 447, py: 351, to: '/pricing' },
    {
      s: 'main > section.hero > p:nth-of-type(2) > a.btn.secondary:nth-of-type(2)',
      l: 'See features',
      i: 1,
      w: 12,
      px: 557,
      py: 351,
      to: '/features',
    },
    { s: 'main > section.hero > div.hero-screenshot', l: 'Product screenshot', w: 3, px: 500, py: 546 },
    { s: 'main > section.hero > h1', w: 2, px: 500, py: 221 },
  ],
  '/pricing': [
    ...NAV,
    { s: 'a#cta-pro', l: 'Start Pro — $29/mo', i: 1, w: 24, px: 475, py: 541, to: '/signup' },
    { s: 'a#cta-starter', l: 'Start Starter', i: 1, w: 14, px: 231, py: 541, to: '/signup' },
    { s: 'a#cta-business', l: 'Start Business — $79/mo', i: 1, w: 6, px: 716, py: 541, to: '/signup' },
    { s: 'main > div.plans:nth-of-type(2) > img.plan-compare', l: 'Compare plans', w: 3, px: 500, py: 689 },
    { s: 'main > h1', w: 1, px: 500, py: 198 },
  ],
  '/features': [
    ...NAV,
    { s: 'main > p:nth-of-type(1) > a.btn', l: 'See pricing', i: 1, w: 26, px: 211, py: 399, to: '/pricing' },
    { s: 'main > p:nth-of-type(2) > a', l: 'Our integrations', i: 1, w: 7, px: 247, py: 457 },
  ],
  '/signup': [
    ...NAV,
    { s: 'input#name', w: 18, px: 313, py: 337 },
    { s: 'input#email', w: 18, px: 313, py: 419 },
    { s: 'select#plan', w: 10, px: 313, py: 502 },
    { s: 'button#signup-submit', l: 'Create account', i: 1, w: 22, px: 239, py: 566, to: '/checkout' },
  ],
  '/checkout': [
    ...NAV,
    { s: 'form#pay > input:nth-of-type(1)', w: 14, px: 313, py: 388 },
    { s: 'form#pay > input:nth-of-type(2)', w: 14, px: 313, py: 470 },
    { s: 'button#pay-now', l: 'Pay now', i: 1, w: 30, px: 222, py: 533 },
  ],
  '/about': [
    ...NAV,
    { s: 'main > article > p:nth-of-type(4) > a', l: 'See open roles', i: 1, w: 4, px: 415, py: 775 },
    { s: 'main > article > p:nth-of-type(5) > a', l: 'hello@acme.example', i: 1, w: 3, px: 322, py: 817 },
  ],
  '/blog/gst-invoice-format-india': [
    ...NAV,
    {
      s: 'main > article > p:nth-of-type(2) > a',
      l: 'Try Acme Invoices free for 14 days',
      i: 1,
      w: 14,
      px: 406,
      py: 728,
      to: '/pricing',
    },
    { s: 'main > article > div.heavy', w: 5, px: 417, py: 437 },
  ],
  '/blog/how-to-write-an-invoice': [
    ...NAV,
    {
      s: 'main > article > p:nth-of-type(8) > a:nth-of-type(2)',
      l: 'let Acme do all of this for you',
      i: 1,
      w: 9,
      px: 533,
      py: 866,
      to: '/pricing',
    },
    {
      s: 'main > article > p:nth-of-type(8) > a:nth-of-type(1)',
      l: 'free GST invoice template',
      i: 1,
      w: 5,
      px: 376,
      py: 866,
    },
  ],
  '/blog/late-payment-email-templates': [
    ...NAV,
    { s: 'main > article > p:nth-of-type(3) > a', l: 'See plans', i: 1, w: 8, px: 569, py: 865, to: '/pricing' },
  ],
  '/blog/best-invoice-apps-2026': [
    ...NAV,
    {
      s: 'main > article > p:nth-of-type(9) > a:nth-of-type(2)',
      l: 'try Acme free for 14 days',
      i: 1,
      w: 9,
      px: 524,
      py: 874,
      to: '/pricing',
    },
  ],
  '/blog/freelance-rates-calculator': [
    ...NAV,
    { s: 'input#goal', w: 14, px: 313, py: 381 },
    { s: 'input#costs', w: 11, px: 313, py: 463 },
    { s: 'input#hours', w: 10, px: 313, py: 545 },
  ],
  '/templates/invoice-template': [
    ...NAV,
    {
      s: 'main > article > p.downloads:nth-of-type(2) > button.btn:nth-of-type(1)',
      l: 'Word (.docx)',
      i: 1,
      w: 14,
      px: 216,
      py: 396,
    },
    { s: 'main > article > img.template-preview', w: 7, px: 389, py: 278 },
    {
      s: 'main > article > p:nth-of-type(5) > a',
      l: 'Acme fills it in for you',
      i: 1,
      w: 6,
      px: 362,
      py: 888,
      to: '/pricing',
    },
  ],
  '/compare/acme-vs-spreadsheets': [
    ...NAV,
    {
      s: 'main > article > p:nth-of-type(4) > a.btn',
      l: 'Try Acme free for 14 days',
      i: 1,
      w: 16,
      px: 249,
      py: 840,
      to: '/pricing',
    },
  ],
  '/docs/getting-started': [
    ...NAV,
    { s: 'main > article > p:nth-of-type(7) > a', l: 'Pick a plan', i: 1, w: 9, px: 234, py: 830, to: '/pricing' },
  ],
};

/** The planted problems: things that look clickable but aren't, and a button that gets angry clicks. */
export const DEAD_ON: Record<string, string> = {
  '/': 'main > section.hero > div.hero-screenshot',
  '/pricing': 'main > div.plans:nth-of-type(2) > img.plan-compare',
};
export const RAGE_ON: Record<string, string> = { '/checkout': 'button#pay-now' };

function spread(v: number, rand: () => number, by = 40): number {
  return Math.max(0, Math.min(1000, Math.round(v + (rand() - 0.5) * by)));
}

function clickOn(e: DemoElement, rand: () => number, k?: 'r' | 'd'): ClickHit {
  const hit: ClickHit = {
    s: e.s,
    ex: spread(500, rand, 700),
    ey: spread(500, rand, 700),
    px: spread(e.px, rand),
    py: spread(e.py, rand),
  };
  if (e.l) hit.l = e.l;
  if (e.i) hit.i = 1;
  if (k) hit.k = k;
  return hit;
}

function pick(list: DemoElement[], rand: () => number): DemoElement {
  let r = rand() * list.reduce((a, e) => a + e.w, 0);
  for (const e of list) if ((r -= e.w) <= 0) return e;
  return list[list.length - 1]!;
}

/** The clicks one page view makes. People who go on to another page click the thing that leads there. */
export function demoClicks(
  path: string,
  goingTo: string | null,
  opts: { dead?: boolean; rage?: boolean; quick?: boolean },
  rand: () => number = Math.random,
): ClickHit[] {
  const page = DEMO_CLICKS[path];
  if (!page) return [];
  const out: ClickHit[] = [];
  const browsing = opts.quick ? 0 : rand() < 0.5 ? 1 : rand() < 0.25 ? 2 : 0;
  for (let i = 0; i < browsing; i++) {
    const e = pick(
      page.filter((x) => !x.to),
      rand,
    );
    if (e) out.push(clickOn(e, rand));
  }
  if (goingTo) {
    const leads = page.filter((x) => x.to && goingTo.startsWith(x.to));
    if (leads.length) out.push(clickOn(pick(leads, rand), rand));
  }
  const find = (s: string) => page.find((x) => x.s === s);
  if (opts.dead && DEAD_ON[path] && find(DEAD_ON[path]!)) {
    const e = find(DEAD_ON[path]!)!;
    out.push(clickOn(e, rand), clickOn(e, rand, 'd'));
  }
  if (opts.rage && RAGE_ON[path] && find(RAGE_ON[path]!)) {
    const e = find(RAGE_ON[path]!)!;
    out.push(clickOn(e, rand), clickOn(e, rand), clickOn(e, rand), clickOn(e, rand, 'r'));
  }
  return out;
}
