import { readAi, readPage, type GoogleSide } from '../../apps/server/src/grow/look';
import type { GooglePage } from '../../apps/server/src/suppliers/dataforseo';

/**
 * See it live in the demo shop: two searches as Google and ChatGPT would show them for a made-up shop, on
 * made-up websites, read by the real code. The first has the shop on Google and left out by both AIs, the
 * second has it first everywhere.
 */
const INDIA = { country: 'IN', name: 'India', language: 'en' };
const page = (
  rows: Array<[host: string, path: string, title: string, text: string]>,
  more: Partial<GooglePage> = {},
): GooglePage => ({
  items: rows.map(([host, path, title, description], i) => ({
    type: 'organic',
    rank: i + 1,
    url: `https://${host}${path}`,
    domain: host,
    title,
    description,
  })),
  answer: null,
  asks: [],
  related: [],
  repaired: false,
  ...more,
});
/** Strengths a map of the web would give these websites, if they were real. */
const weighed = (you: number, by: Record<string, number>, side: GoogleSide): GoogleSide => ({
  ...side,
  you,
  results: side.results.map((r) => ({ ...r, strength: r.who === 'you' ? you : (by[r.host] ?? null) })),
});

export function demoLooks(DOMAIN: string, BASE: string) {
  const who = { names: ['Acme Invoices', 'Acme'], domain: DOMAIN, rivals: ['Contoso', 'Northwind', 'Fabrikam'] };
  const at = Date.now() - 3 * 3_600_000;
  return [
    {
      query: 'gst invoice app for freelancers',
      at,
      from: INDIA,
      google: {
        state: 'here' as const,
        side: weighed(
          12.4,
          {
            'contoso.example': 41.2,
            'freelancerdesk.example': 33.8,
            'reddit.com': 73.9,
            'fabrikam.example': 28.5,
            'tinytools.example': 9.1,
            'northwind.example': 38.7,
          },
          readPage(
            page(
              [
                [
                  'contoso.example',
                  '/gst-billing',
                  'GST billing software for small teams | Contoso',
                  'Raise GST invoices, track payments and file returns from one place.',
                ],
                [
                  'freelancerdesk.example',
                  '/best-gst-invoice-apps',
                  '7 best GST invoice apps for freelancers in India (2026)',
                  'We made the same invoice in seven apps and timed each one.',
                ],
                [
                  'reddit.com',
                  '/r/developersIndia/comments/gst_invoices',
                  'Freelancers, how do you make GST invoices?',
                  'I have three foreign clients and one in Pune. What do you all use?',
                ],
                [
                  DOMAIN,
                  '/for/freelancers',
                  'GST invoices for freelancers | Acme Invoices',
                  'Shows the GST right on the invoice, for clients in India and abroad.',
                ],
                [
                  'fabrikam.example',
                  '/freelancers',
                  'Fabrikam for freelancers',
                  'Invoices, reminders and a yearly summary for your accountant.',
                ],
                [
                  'tinytools.example',
                  '/gst-invoice-generator',
                  'Free GST invoice generator',
                  'Fill in the form and download the PDF. No account.',
                ],
                [
                  'northwind.example',
                  '/blog/gst-for-freelancers',
                  'GST for freelancers, explained with examples',
                  'When you have to register, which rate applies and what goes on the invoice.',
                ],
              ],
              {
                answer: {
                  sources: ['Freelancer Desk', 'Reddit', 'Contoso'],
                  text: 'For a freelancer in India, **Contoso** covers GST invoices, payments and returns in one place, and **Fabrikam** is the simplest to start with.\n\n### What to check first\n\n- **HSN and SAC codes:** the app should fill them in for you.\n- **Clients abroad:** look for invoices under a letter of undertaking.\n- **Price:** most have a free plan for a few invoices a month.',
                },
                asks: [
                  'Can a freelancer make a GST invoice without registering?',
                  'Which GST invoice app is free?',
                  'Do freelancers charge GST to foreign clients?',
                ],
              },
            ),
            who,
            at,
          ),
        ),
      },
      ai: {
        state: 'here' as const,
        side: readAi(
          {
            model: 'gpt',
            brands: ['Contoso', 'Fabrikam'],
            markdown:
              'For a freelancer in India, two apps stand out.\n\n**1. Contoso**\n\n- GST invoices with the HSN and SAC codes filled in\n- Payment links for clients\n\n**2. Fabrikam**\n\n- The simplest of the ones people compare\n- Reminders go out by themselves\n\n### If you send a few invoices a month\n\nA free generator is enough: you fill in a form and download the PDF.',
            sources: [
              {
                url: 'https://freelancerdesk.example/best-gst-invoice-apps',
                title: '7 best GST invoice apps for freelancers in India (2026)',
              },
              { url: 'https://contoso.example/gst-billing', title: 'GST billing software' },
              { url: 'https://tinytools.example/gst-invoice-generator', title: 'Free GST invoice generator' },
            ],
            searches: [
              'best GST invoice app freelancers India 2026',
              'GST invoice requirements freelancer export of services',
            ],
            retrieved: [
              { url: `${BASE}/for/freelancers` },
              ...[
                'freelancerdesk.example/best-gst-invoice-apps',
                'contoso.example/gst-billing',
                'tinytools.example/gst-invoice-generator',
                'northwind.example/blog/gst-for-freelancers',
                'fabrikam.example/freelancers',
              ].map((u) => ({ url: `https://${u}` })),
            ],
          },
          who,
          at,
        ),
      },
      near: [
        { search: 'gst invoice app for foreign clients', sites: 3, fits: true },
        { search: 'invoice app for freelance designers india', sites: 5, fits: true },
        { search: 'gst invoice app for photographers', sites: 0, fits: true },
        { search: 'gst invoice app for tutors', sites: 4 },
        { search: 'gst invoice format for freelancers', sites: 25 },
        { search: 'gst billing app for small business', sites: 120 },
      ],
      plan: {
        state: 'here' as const,
        side: {
          at,
          page: '/for/freelancers',
          address: '/gst-invoice-app-for-freelancers',
          title: 'GST invoice app for freelancers in India',
          by: 'ai' as const,
          first: 'Acme Invoices makes a GST invoice in a minute, for clients in India and abroad.',
          parts: [
            'Do you need GST as a freelancer?',
            'An invoice for a client abroad',
            'What it costs',
            'Your first invoice, step by step',
          ],
          bring: ['What one freelancer sends each month', 'A real invoice, with the names taken out'],
        },
      },
    },
    {
      query: 'acme invoices',
      at: at - 86_400_000,
      from: INDIA,
      near: [],
      google: {
        state: 'here' as const,
        side: weighed(
          12.4,
          { 'freelancerdesk.example': 33.8 },
          readPage(
            page([
              [DOMAIN, '/', 'Acme Invoices: GST invoices in a minute', 'Make the invoice, send the link, get paid.'],
              [DOMAIN, '/pricing', 'Pricing | Acme Invoices', 'Free for five invoices a month.'],
              [
                'freelancerdesk.example',
                '/acme-invoicing-review',
                'Acme Invoices, tried for a month',
                'What it does well, and where a spreadsheet is still quicker.',
              ],
            ]),
            who,
            at,
          ),
        ),
      },
      ai: {
        state: 'here' as const,
        side: readAi(
          {
            model: 'gpt',
            brands: ['Acme Invoices'],
            markdown:
              '**Acme Invoices** makes GST invoices for freelancers and small shops in India.\n\n- The GST is shown right on the invoice\n- Clients pay through a link\n- Free for five invoices a month',
            sources: [
              { url: `${BASE}/`, title: 'Acme Invoices' },
              {
                url: 'https://freelancerdesk.example/acme-invoicing-review',
                title: 'Acme Invoices, tried for a month',
              },
            ],
            searches: ['acme invoices'],
            retrieved: [{ url: `${BASE}/` }, { url: 'https://freelancerdesk.example/acme-invoicing-review' }],
          },
          who,
          at,
        ),
      },
    },
  ];
}

/**
 * Rankings in the demo shop: nine searches it follows, looked up once a week for two months, on made-up
 * websites. One was followed this morning and shows Google's own average until its first look is in.
 */
export function demoPlaces(DOMAIN: string, BASE: string, engine: string) {
  const WEEK = 7 * 86_400_000;
  const now = Date.now() - 5 * 3_600_000;
  const others = [
    'contoso.example',
    'freelancerdesk.example',
    'fabrikam.example',
    'reddit.com',
    'northwind.example',
    'tinytools.example',
    'invoiceguide.example',
    'ledgerapps.example',
    'smallshop.example',
    'billinglist.example',
  ];
  const rows: Array<[search: string, path: string, places: Array<number | null>]> = [
    ['acme invoices', '/', [3, 2, 1, 1, 1, 1, 1, 1]],
    ['gst invoice format', '/blog/gst-invoice-format-india', [9, 8, 6, 6, 5, 4, 4, 3]],
    ['how to write an invoice', '/blog/how-to-write-an-invoice', [null, 10, 9, 7, 6, 6, 5, 4]],
    ['invoice app for freelancers', '/for/freelancers', [null, null, 9, 8, 8, 7, 7, 5]],
    ['late payment email', '/blog/late-payment-email-templates', [6, 6, 5, 7, 6, 6, 6, 6]],
    ['invoice template india', '/templates/invoice-template', [8, 8, 7, 7, 6, 7, 6, 8]],
    ['invoice software india', '/', [null, null, null, null, null, 10, 10, 9]],
    ['billing software for small business', '/', [null, null, null, null, null, null, null, null]],
  ];
  const serps = Object.fromEntries(
    rows.map(([query, path, places], k) => {
      const place = places.at(-1)!;
      const results = Array.from({ length: 10 }, (_, i) => ({
        url: `https://${others[(i + k) % others.length]}/`,
        title: '',
      }));
      if (place) results.splice(place - 1, 0, { url: `${BASE}${path}`, title: 'Acme Invoices' });
      return [
        query,
        {
          query,
          results: results.slice(0, 10),
          engine,
          at: now,
          looks: places.map((p, i) => ({ at: now - (places.length - 1 - i) * WEEK, place: p, engine })),
        },
      ];
    }),
  );
  const tracked = [...rows.map(([keyword]) => keyword), 'free invoice template'].map((keyword) => ({
    keyword,
    addedAt: now - 8 * WEEK,
    history: [],
  }));
  return { serps, tracked };
}
