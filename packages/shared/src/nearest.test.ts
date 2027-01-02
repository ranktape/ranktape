import { describe, expect, test } from 'bun:test';
import { looksLikeAPage, nearestPage, pageFinder, sameWord } from './nearest';

const SHOP = [
  '/',
  '/pricing',
  '/features',
  '/about',
  '/contact',
  '/blog',
  '/blog/late-payment-email-templates',
  '/blog/gst-invoice-format-india',
  '/blog/how-to-write-an-invoice',
  '/blog/best-invoice-apps-2026',
  '/blog/freelance-contract-basics',
  '/compare/acme-vs-spreadsheets',
  '/templates/invoice-template',
  '/templates/receipt-template',
  '/docs',
  '/docs/install',
  '/docs/api',
  '/signup',
];
const to = (asked: string, pages = SHOP) => {
  const n = nearestPage(asked, pages);
  return n && (n.how === 'page' ? n.to : `section ${n.to}`);
};

describe('the page an address was meant to be', () => {
  test('it moved, or grew a word', () => {
    expect(to('/old-pricing')).toBe('/pricing');
    expect(to('/pricing/enterprise')).toBe('/pricing');
    expect(to('/plans-and-pricing')).toBe('/pricing');
    expect(to('/about-us')).toBe('/about');
    expect(to('/contact-us.html')).toBe('/contact');
    expect(to('/sign-up')).toBe('/signup');
  });
  test('an AI’s guess at an article’s address', () => {
    expect(to('/blog/late-payment-emails')).toBe('/blog/late-payment-email-templates');
    expect(to('/blog/gst-invoice-format')).toBe('/blog/gst-invoice-format-india');
    expect(to('/late-payment-email-template')).toBe('/blog/late-payment-email-templates');
    expect(to('/how-to-write-invoices')).toBe('/blog/how-to-write-an-invoice');
    expect(to('/invoice-templates')).toBe('/templates/invoice-template');
  });
  test('the usual names of a page are the same page, but only when they account for the whole address', () => {
    const shop = [
      '/',
      '/pricing',
      '/about',
      '/blog',
      '/blog/late-fees',
      '/docs',
      '/docs/getting-started',
      '/docs/recurring-invoices',
      '/compare/acme-vs-spreadsheets',
      '/signin',
    ];
    const to = (p: string) => nearestPage(p, shop)?.to ?? null;
    expect(
      [
        '/plans',
        '/docs/quickstart',
        '/docs/get-started',
        '/help/recurring-invoice',
        '/vs/spreadsheets',
        '/login',
        '/news',
        '/our-story',
        '/pricing-plans',
      ].map(to),
    ).toEqual([
      '/pricing',
      '/docs/getting-started',
      '/docs/getting-started',
      '/docs/recurring-invoices',
      '/compare/acme-vs-spreadsheets',
      '/signin',
      '/blog',
      '/about',
      '/pricing',
    ]);
    expect(['/plans/keto', '/planets', '/careers', '/integrations/quickbooks'].map(to)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(nearestPage('/guides/invoices', ['/docs/invoices', '/guides/invoices-for-plumbers'])).toMatchObject({
      to: '/guides/invoices-for-plumbers',
    });
  });

  test('one common word is not a match: the section is offered, or nothing', () => {
    expect(to('/blog/quickbooks-alternatives')).toBe('section /blog');
    expect(to('/docs/webhooks')).toBe('section /docs');
    expect(to('/integrations/slack')).toBe(null);
    expect(to('/careers')).toBe(null);
  });
  test('a year is not another year, and nothing matches itself or the home page', () => {
    expect(sameWord('2025', '2026')).toBe(false);
    expect(to('/pricing')).not.toBe('/pricing');
    expect(nearestPage('/', SHOP)).toBe(null);
    expect(nearestPage('/anything', ['/'])).toBe(null);
    expect(nearestPage('/anything', [])).toBe(null);
  });
  test('odd addresses never throw', () => {
    for (const p of ['/%E0%A4%A', '/%zz', '//', '/a//b/', '/?x=1', '/#top', '/हिन्दी/मूल्य', '/' + 'x'.repeat(5000)])
      expect(() => nearestPage(p, SHOP)).not.toThrow();
    expect(to('/हिन्दी/मूल्य', ['/मूल्य', '/pricing'])).toBe('/मूल्य');
  });
});

test('words that are the same word', () => {
  for (const [a, b] of [
    ['template', 'templates'],
    ['invoicing', 'invoices'],
    ['pricing', 'prices'],
    ['app', 'apps'],
    ['calender', 'calendar'],
  ] as const)
    expect([a, b, sameWord(a, b)]).toEqual([a, b, true]);
  for (const [a, b] of [
    ['app', 'apple'],
    ['price', 'prime'],
    ['2025', '2026'],
    ['post', 'cost'],
    ['seo', 'sea'],
    ['format', 'forms'],
  ] as const)
    expect([a, b, sameWord(a, b)]).toEqual([a, b, false]);
});

test('files only machines ask for are not pages', () => {
  for (const p of ['/pricing', '/blog/a.html', '/old.php', '/v2.0/notes', '/docs/'])
    expect([p, looksLikeAPage(p)]).toEqual([p, true]);
  for (const p of [
    '/llms.txt',
    '/robots.txt',
    '/favicon.ico',
    '/.well-known/agent.json',
    '/_next/x',
    '/api/users',
    '/a/b.png',
    '/sitemap.xml',
    '/docs.md',
  ])
    expect([p, looksLikeAPage(p)]).toEqual([p, false]);
});

test('a big site is answered in a moment: 40 addresses against 1,500 pages', () => {
  const some =
    'invoice late payment email client recurring tax gst freelance rate template export import bank card refund team report quote estimate'.split(
      ' ',
    );
  const pages = Array.from(
    { length: 1500 },
    (_, i) => `/blog/${some[i % 20]}-${some[(i * 7) % 20]}-${some[(i * 13) % 20]}-${i}`,
  );
  const from = performance.now();
  const find = pageFinder(pages);
  for (let i = 0; i < 40; i++) find(`/blog/${some[i % 20]}-thing-${i}`);
  // It took 32 seconds when every word was weighed again for every address, with the whole server waiting.
  expect(performance.now() - from).toBeLessThan(3000);
});
