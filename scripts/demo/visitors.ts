/**
 * People who don't exist, for the demo: they come from Google, ChatGPT, Reddit and tracked links, read,
 * hesitate, press a button that is too slow four times, and sometimes buy. Everything goes through the same
 * doors a real visit uses: the address the script sends to, the short links, and a payment message with a
 * signature.
 *
 *   bun scripts/demo/visitors.ts [--rate 8]     new visitors a minute
 */
import { createHmac, randomBytes } from 'node:crypto';
import { config } from '../../apps/server/src/config';
import { getSite } from '../../apps/server/src/db/app';
import { startDb } from '../../apps/server/src/db/start';
import { listLinks } from '../../apps/server/src/links/store';
import { integrationFor, integrationSecret } from '../../apps/server/src/revenue/integrations';
import type { Signal, TrackPayload } from '../../packages/shared/src/index';
import { DEAD_ON, RAGE_ON, demoClicks } from './clicks';
import { CITIES, COUNTRIES } from './places';

const API = (process.env.RT_URL || 'http://localhost:3300').replace(/\/+$/, '');
const WEB = 'http://localhost:3400';
const DOMAIN = 'demo.ranktape.local';
const rateArg = Number(process.argv[process.argv.indexOf('--rate') + 1]);
const RATE = process.argv.includes('--rate') && rateArg > 0 ? rateArg : 8;
const MAX_ONLINE = 40;

if (!config.demoLogin) {
  console.error('Made-up visitors only come to a demo (./demo.sh).');
  process.exit(1);
}
await startDb();
const site = getSite(DOMAIN);
if (!site) {
  console.error('There is no made-up shop here yet. ./demo.sh makes one.');
  process.exit(1);
}
const links = new Map(listLinks(site.id).map((l) => [l.platform, l]));
const stripe = await integrationFor(site.id, 'stripe');
const stripeSecret = stripe ? await integrationSecret(stripe.id) : null;

// random helpers

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const chance = (p: number) => Math.random() < p;
function weighted<T>(items: Array<[T, number]>): T {
  let r = Math.random() * items.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of items) if ((r -= w) <= 0) return v;
  return items[items.length - 1]![0];
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id = (bytes: number) => randomBytes(bytes).toString('base64url');

// who visits

interface Arrival {
  /** a tracked link (platform id), or a plain referrer */
  link?: string;
  ref?: string;
  landing: Array<[string, number]>;
}
const HOME: Array<[string, number]> = [['/', 1]];
const ARRIVALS: Array<[Arrival, number]> = [
  [
    {
      ref: 'https://www.google.com/',
      landing: [
        ['/blog/gst-invoice-format-india', 5],
        ['/', 4],
        ['/pricing', 1],
      ],
    },
    26,
  ],
  [
    {
      ref: 'https://chatgpt.com/',
      landing: [
        ['/?utm_source=chatgpt.com', 5],
        ['/pricing?utm_source=chatgpt.com', 3],
      ],
    },
    11,
  ],
  [
    {
      ref: 'https://www.perplexity.ai/',
      landing: [
        ['/', 2],
        ['/features', 1],
      ],
    },
    4,
  ],
  [{ ref: 'https://gemini.google.com/', landing: HOME }, 2],
  [
    {
      landing: [
        ['/', 4],
        ['/pricing', 1],
      ],
    },
    15,
  ],
  [{ link: 'reddit', ref: 'https://www.reddit.com/', landing: HOME }, 9],
  [{ link: 'x', ref: 'https://t.co/', landing: HOME }, 6],
  [{ link: 'linkedin', ref: 'https://www.linkedin.com/', landing: HOME }, 5],
  [{ link: 'producthunt', ref: 'https://www.producthunt.com/', landing: HOME }, 4],
  [{ link: 'newsletter', landing: HOME }, 4],
  [{ link: 'whatsapp', landing: HOME }, 3],
  [{ link: 'qr', landing: HOME }, 2],
  [{ link: 'directory', ref: 'https://alternativeto.net/', landing: HOME }, 2],
  [{ ref: 'https://news.ycombinator.com/', landing: HOME }, 3],
  [{ ref: 'https://www.bing.com/', landing: [['/blog/gst-invoice-format-india', 1]] }, 2],
];

/** [user agent, screen width] */
const DEVICES: Array<[[string, number], number]> = [
  [
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      1536,
    ],
    30,
  ],
  [
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      1440,
    ],
    14,
  ],
  [
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
      1512,
    ],
    8,
  ],
  [
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      390,
    ],
    18,
  ],
  [
    [
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      412,
    ],
    24,
  ],
  [['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0', 1920], 6],
];

const TITLES: Record<string, string> = {
  '/': 'Acme Invoices: GST-ready invoices in 30 seconds',
  '/features': 'Features: Acme Invoices',
  '/pricing': 'Pricing: Acme Invoices',
  '/checkout': 'Checkout: Acme Invoices',
  '/blog/gst-invoice-format-india': 'GST invoice format in India (2026 guide)',
};
/** Where people go next from each page ('' = they leave). */
const NEXT: Record<string, Array<[string, number]>> = {
  '/': [
    ['/pricing', 40],
    ['/features', 25],
    ['/blog/gst-invoice-format-india', 8],
    ['', 27],
  ],
  '/features': [
    ['/pricing', 50],
    ['/', 10],
    ['', 40],
  ],
  '/pricing': [
    ['/checkout?plan=pro', 20],
    ['/checkout?plan=starter', 9],
    ['/checkout?plan=business', 4],
    ['/features', 12],
    ['', 55],
  ],
  '/blog/gst-invoice-format-india': [
    ['/', 18],
    ['/pricing', 12],
    ['', 70],
  ],
  '/checkout': [['', 1]],
};
const PRICES: Record<string, number> = { starter: 9, pro: 29, business: 79 };

let online = 0;
let started = 0;
let sales = 0;

// one visitor

async function visitor(arrival: Arrival = weighted(ARRIVALS)): Promise<void> {
  online++;
  started++;
  try {
    const vid = id(12);
    const [ua, w] = weighted(DEVICES);
    const country = weighted(COUNTRIES);
    const cities = CITIES[country] ?? CITIES.IN!;
    const [city, region, lat, lon] = cities[Math.floor(Math.random() * cities.length)]!;
    const headers: Record<string, string> = {
      'User-Agent': ua,
      'cf-connecting-ip': `100.${64 + Math.floor(Math.random() * 64)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`,
      'cf-ipcountry': country,
      'cf-region': region,
      'cf-ipcity': city,
      // Spread people in the same city a little, like real coordinates.
      'cf-iplatitude': (lat + rand(-0.12, 0.12)).toFixed(3),
      'cf-iplongitude': (lon + rand(-0.12, 0.12)).toFixed(3),
    };
    const send = (hit: Omit<TrackPayload, 's' | 'vid' | 'w'>) =>
      fetch(`${API}/api/event`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'text/plain', Origin: WEB },
        body: JSON.stringify({ s: DOMAIN, vid, w, ...hit }),
      }).catch(() => {});

    // Arrive: tracked links go through the real redirect (that's where the click is counted).
    let url = WEB + weighted(arrival.landing);
    const link = arrival.link ? links.get(arrival.link) : undefined;
    if (link) {
      const res = await fetch(`${API}/l/${link.code}`, {
        redirect: 'manual',
        headers: { ...headers, ...(arrival.ref ? { Referer: arrival.ref } : {}) },
      }).catch(() => null);
      url = res?.headers.get('location') || url;
    }
    // After a redirect the browser still reports the page the person came from.
    let referrer = arrival.ref ?? '';

    for (let step = 0; step < 7; step++) {
      const u = new URL(url);
      const path = u.pathname;
      const pid = id(9);
      await send({ t: 'pageview', u: url, r: referrer, pid, ti: TITLES[path] ?? '' });

      // Read the page, staying "online" with a ping every 30 s like the real tracker.
      let stay =
        path === '/checkout' ? rand(15, 70) : path === '/blog/gst-invoice-format-india' ? rand(20, 150) : rand(6, 55);
      while (stay > 30) {
        await sleep(30_000);
        stay -= 30;
        await send({ t: 'ping', u: url, pid });
      }
      await sleep(stay * 1000);

      // Clicks as they happen, a moment before people move on (what the live page view draws).
      const plannedNext = weighted(NEXT[path] ?? [['', 1]]);
      const willDead = !!DEAD_ON[path] && chance(0.14);
      const willRage = !!RAGE_ON[path] && chance(0.25);
      const hits = demoClicks(path, plannedNext || null, { dead: willDead, rage: willRage, quick: stay < 8 });
      if (hits.length) await send({ t: 'clicks', u: url, pid, c: hits });

      const signals: Signal[] = [];
      let rage = 0;
      let hesitations = 0;
      if (path === '/pricing') {
        if (chance(0.3)) {
          hesitations++;
          signals.push({ k: 'hesitate', s: '#cta-pro', l: 'Start Pro — $29/mo', v: Math.round(rand(1500, 4000)) });
        }
        if (chance(0.15)) signals.push({ k: 'copy', s: '.featured .price', l: 'price' });
        if (willDead) signals.push({ k: 'dead', s: DEAD_ON[path]!, l: 'Compare plans' });
      }
      if (path === '/' && willDead) signals.push({ k: 'dead', s: DEAD_ON[path]!, l: 'Product screenshot' });

      const next = plannedNext;
      if (path === '/checkout') {
        const plan = u.searchParams.get('plan') || 'pro';
        // Slow "Pay now" button: some people rage-click it.
        if (willRage) {
          rage++;
          signals.push({ k: 'rage', s: RAGE_ON[path]!, l: 'Pay now', v: 4 });
        }
        if (chance(0.42)) {
          await send({ t: 'event', n: 'Purchase', u: url, pid, p: { plan }, rv: { a: PRICES[plan] ?? 29, c: 'USD' } });
          await pay(vid, plan);
        }
      }
      if (next.startsWith('/checkout')) {
        const plan = new URL(WEB + next).searchParams.get('plan') || 'pro';
        await send({ t: 'event', n: 'Plan Click', u: url, pid, p: { plan } });
        if (chance(0.5)) await send({ t: 'event', n: 'Signup', u: url, pid, p: { plan } });
      }
      // Leaving the page: engagement summary (x = 2 means the page is closing).
      const leaving = !next;
      await send({
        t: 'engagement',
        u: url,
        pid,
        e: {
          ms: Math.round(stay * 1000),
          sc: Math.round(rand(20, 100)),
          rc: rage,
          dc: signals.filter((s) => s.k === 'dead').length,
          hz: hesitations,
          ta: 0,
          cp: signals.filter((s) => s.k === 'copy').length,
          er: 0,
          ex: leaving && chance(0.4) ? 1 : 0,
          sig: signals,
          x: 2,
        },
      });
      if (leaving) break;
      referrer = url;
      url = WEB + next;
      await sleep(rand(250, 900));
    }
  } finally {
    online--;
  }
}

/** The payment provider tells RankTape about the sale (signed, like Stripe does). */
async function pay(vid: string, plan: string): Promise<void> {
  if (!stripe || !stripeSecret) return;
  const tx = randomBytes(8).toString('hex');
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({
    id: `evt_sim_${tx}`,
    type: 'checkout.session.completed',
    created: now,
    livemode: true,
    data: {
      object: {
        id: `cs_sim_${tx}`,
        object: 'checkout.session',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: (PRICES[plan] ?? 29) * 100,
        currency: 'usd',
        client_reference_id: 'v_' + vid,
        customer: `cus_sim_${tx}`,
        payment_intent: `pi_sim_${tx}`,
        metadata: { product: `${plan[0]!.toUpperCase()}${plan.slice(1)} plan` },
      },
    },
  });
  const sig = createHmac('sha256', stripeSecret).update(`${now}.${body}`).digest('hex');
  const res = await fetch(`${API}/api/webhooks/stripe/${stripe.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${now},v1=${sig}` },
    body,
  }).catch(() => null);
  if (res?.ok) sales++;
}

// schedule

let stopped = false;
async function loop() {
  let nextBurst = Date.now() + rand(90_000, 240_000);
  while (!stopped) {
    if (online < MAX_ONLINE && chance(RATE / 60)) void visitor();
    // Now and then a post takes off: a small wave of people from the same tracked link.
    if (Date.now() > nextBurst) {
      nextBurst = Date.now() + rand(180_000, 420_000);
      const wave = weighted<Arrival>([
        [{ link: 'reddit', ref: 'https://www.reddit.com/', landing: HOME }, 3],
        [{ link: 'x', ref: 'https://t.co/', landing: HOME }, 2],
        [{ link: 'producthunt', ref: 'https://www.producthunt.com/', landing: HOME }, 1],
      ]);
      const n = Math.round(rand(4, 8));
      for (let i = 0; i < n && online < MAX_ONLINE; i++) setTimeout(() => void visitor(wave), rand(0, 25_000));
    }
    await sleep(1000);
  }
}

console.log(
  `[live-sim] about ${RATE} new visitors a minute on ${DOMAIN}${stripeSecret ? '' : ' (no Stripe integration: no sales)'}`,
);
const report = setInterval(
  () => console.log(`[live-sim] ${online} online · ${started} visits · ${sales} sales`),
  300_000,
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopped = true;
    clearInterval(report);
    // Started from another program, that one decides when to leave.
    if (import.meta.main) process.exit(0);
  });
}
// Start with a few people already there.
for (let i = 0; i < 6; i++) setTimeout(() => void visitor(), rand(0, 8000));
await loop();
