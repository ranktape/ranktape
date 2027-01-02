/**
 * Generates 90 days of realistic demo data for a fictional SaaS ("Acme Invoices"). Every hit goes through the
 * real ingest code (processHit), every sale through the real payment pipeline (recordPayment: attribution,
 * renewals, refunds), every link through the real link store, so the demo exercises exactly what customers
 * get.
 *
 * Also creates: the demo workspace (owner + read-only "Try the demo" user), tracked links with clicks, bot
 * previews, QR scans and lost clicks, goals, funnels, timeline notes, identified users, a connected Stripe
 * and Search Console (demo data).
 *
 * Planted patterns the insights engine should find:
 *  - AI search visitors convert much better than average
 *  - Social traffic is big but converts poorly
 *  - "Compare plans" image on /pricing gets dead clicks (looks clickable, isn't)
 *  - "Pay now" on /checkout gets rage clicks + a JS error
 *  - /blog/gst-invoice-format-india loads slowly (heavy image)
 *  - Visitors hesitate on the Pro plan button and copy prices
 *  - /templates/invoice-template still says 2025 in its title
 *
 * ./demo.sh runs it. By hand: bun scripts/demo/seed.ts
 */
import type { MapPage, Stage } from '../../apps/server/src/getfound/pages';
import { gateOf, gateView, measure } from '../../apps/server/src/getfound/gate';
import { STOPS } from '../../apps/server/src/getfound/life';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSite, db, getSite, kvSet, reloadSites, updateSite } from '../../apps/server/src/db/app';
import { startDb } from '../../apps/server/src/db/start';
import { WIDGET_DEFAULTS } from '../../apps/server/src/widget/widget';
import { demoRoad } from './road';
import { CITIES, COUNTRIES } from './places';
import { demoClicks } from './clicks';
import { processHit } from '../../apps/server/src/ingest/collect';
import { ledger } from '../../apps/server/src/ingest/ledger';
import { noteCapture } from '../../apps/server/src/ingest/bots';
import {
  ch,
  migrate,
  chTime,
  eventBuffer,
  insertRows,
  query,
  EVENTS,
  OUTSIDE,
  GSC,
  GSC_AI,
  GSC_AI_PLACES,
  GSC_READS,
  type ClickRow,
  type EventRow,
  type SignalRow,
  type BotHitRow,
  type LinkClickRow,
  type GscAiRow,
  type GscReadRow,
  type GscRow,
  type OutsideRow,
} from '../../apps/server/src/db/clickhouse';
import { localDateKey, localMidnight, startOfLocalDay } from '../../apps/server/src/api/period';
import { config } from '../../apps/server/src/config';
import { createTeam, createUser, findUserByEmail, teamsForUser } from '../../apps/server/src/auth/accounts';
import { createLink, type Link } from '../../apps/server/src/links/store';
import { suggestLink } from '../../apps/server/src/links/intent';
import { forgetFound, foundKey, noteFound } from '../../apps/server/src/analytics/found';
import { createGoal } from '../../apps/server/src/analytics/goals';
import { saveFunnel } from '../../apps/server/src/analytics/funnels';
import { addNote } from '../../apps/server/src/analytics/notes';
import { createAlert, ensureDefaultAlerts } from '../../apps/server/src/alerts/alerts';
import { recordPayment } from '../../apps/server/src/revenue/attribution';
import { markIntegration, saveIntegration, setIntegrationStatus } from '../../apps/server/src/revenue/integrations';
import { setDemoDomain } from '../../apps/server/src/proxy/proxy';
import { HOUSE_TABLES } from '../../apps/server/src/sites/purge';
import { parseUA, type Engagement, type Signal, type TrackPayload } from '../../packages/shared/src/index';
import { FOUND_EVENTS } from '../../packages/shared/src/found';
import type { KeptDomain } from '../../packages/shared/src/domain';
import { agedInput, agedPages, madeCheck, madeInput, parsePage } from '../../packages/engine/src/index';
import type { Report } from '../../packages/engine/src/types';
import {
  addEvent,
  addNote as addAgentNote,
  endRun,
  readInbox,
  saveTest,
  setGoals,
  startRun,
} from '../../apps/server/src/grow/store';
import { recordDeploy } from '../../apps/server/src/grow/deploys';
import { lockPrediction } from '../../apps/server/src/grow/predictions';
import { saveCampaign } from '../../apps/server/src/grow/campaigns';
import { keepBlind } from '../../apps/server/src/aiwatch/blind';
import { keepUnanswered } from '../../apps/server/src/aiwatch/unanswered';
import { askEvery, nextAsk, questionId, saveAnswer, watchQuestion } from '../../apps/server/src/aiwatch/watch';
import { TAIL } from './searches';
import type { ArrivalRow } from '../../apps/server/src/ingest/arrivals';
import type { KeptLinkMap } from '../../apps/server/src/linkmap/linkmap';
import type { Night } from '../../apps/server/src/night/night';
import type { Kept } from '../../apps/server/src/brain/mine';
import { demoDisguises, demoRobots } from './robots';
import '../../apps/server/src/grow/sitemap';
import '../../apps/server/src/grow/doors';

const ROOT = new URL('../../', import.meta.url);
const SHOP = 'scripts/demo/site';
const DOMAIN = 'demo.ranktape.local';
const BASE = 'https://' + DOMAIN;
const TZ = 'Asia/Kolkata';
const DAYS = 90;
const DAY = 86_400_000;

// deterministic randomness
function dice(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = dice(20261102);
const clickDice = dice(20261224);
const chance = (p: number) => rand() < p;
const between = (a: number, b: number) => a + rand() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
function pick<T>(items: T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}
function weighted<T>(items: Array<[T, number]>): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of items) if ((r -= w) <= 0) return v;
  return items[items.length - 1]![0];
}
const rid = (n: number) =>
  Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[int(0, 61)]).join(
    '',
  );

// the fictional site
const BLOG = [
  '/blog/how-to-write-an-invoice',
  '/blog/gst-invoice-format-india',
  '/blog/best-invoice-apps-2026',
  '/blog/freelance-rates-calculator',
  '/blog/late-payment-email-templates',
  '/templates/invoice-template',
];
const COMPARE = '/compare/acme-vs-spreadsheets';

interface Source {
  w: number;
  ref?: string;
  utm?: string;
  landing: Array<[string, number]>;
  conv: number;
  /** a tracked link (see LINKS): visits arrive through it */
  link?: string;
}
const organicLanding: Array<[string, number]> = [
  [BLOG[1]!, 5],
  [BLOG[0]!, 4],
  [BLOG[5]!, 4],
  [BLOG[2]!, 3],
  [BLOG[4]!, 2],
  ['/', 3],
  [COMPARE, 1],
  ['/pricing', 1],
];
/**
 * Two releases the truth is known of, so Before / after has both answers to show. Since the first, three
 * times as many of the people Google sends land on the template; the second changed nothing for anybody.
 */
const TEMPLATE_AGO = 26;
const BUTTON_AGO = 17;
const organicSince = organicLanding.map(([page, w]): [string, number] => [page, page === BLOG[5] ? w * 3 : w]);
const aiLanding: Array<[string, number]> = [
  [COMPARE, 4],
  ['/', 3],
  ['/pricing', 3],
  [BLOG[1]!, 2],
  [BLOG[2]!, 2],
];
const socialLanding: Array<[string, number]> = [
  ['/', 4],
  [BLOG[3]!, 3],
  [BLOG[5]!, 3],
  [BLOG[4]!, 1],
];

const SOURCES: Source[] = [
  { w: 30, ref: 'https://www.google.com/', landing: organicLanding, conv: 0.85 },
  { w: 3, ref: 'https://www.bing.com/', landing: organicLanding, conv: 0.9 },
  { w: 1, ref: 'https://duckduckgo.com/', landing: organicLanding, conv: 1 },
  {
    w: 17,
    landing: [
      ['/', 6],
      ['/pricing', 3],
      [BLOG[0]!, 1],
    ],
    conv: 1.3,
  },
  { w: 6, ref: 'https://chatgpt.com/', utm: 'utm_source=chatgpt.com', landing: aiLanding, conv: 2.7 },
  { w: 2, ref: 'https://www.perplexity.ai/', landing: aiLanding, conv: 2.3 },
  { w: 1, ref: 'https://claude.ai/', landing: aiLanding, conv: 2.5 },
  { w: 1, ref: 'https://gemini.google.com/', landing: aiLanding, conv: 1.8 },
  { w: 0.5, ref: 'https://copilot.microsoft.com/', landing: aiLanding, conv: 1.6 },
  { w: 8, ref: 'https://t.co/', landing: socialLanding, conv: 0.3 },
  { w: 7, ref: 'https://www.reddit.com/r/freelance/', landing: socialLanding, conv: 0.25 },
  { w: 3, ref: 'https://www.linkedin.com/', landing: socialLanding, conv: 0.5 },
  {
    w: 2.5,
    ref: 'https://news.ycombinator.com/',
    landing: [
      ['/', 3],
      [BLOG[2]!, 1],
    ],
    conv: 0.3,
  },
  {
    w: 2,
    ref: 'https://www.indiehackers.com/',
    landing: [
      ['/', 2],
      [BLOG[3]!, 1],
    ],
    conv: 0.6,
  },
  {
    w: 4,
    utm: 'utm_source=newsletter&utm_medium=email&utm_campaign=freelancer-tips',
    landing: [
      [BLOG[4]!, 2],
      ['/pricing', 1],
      [BLOG[0]!, 1],
    ],
    conv: 1.8,
  },
  {
    w: 5,
    ref: 'https://www.google.com/',
    utm: 'utm_source=google&utm_medium=cpc&utm_campaign=invoice-software-india&gclid=demo',
    landing: [
      ['/', 2],
      ['/pricing', 1],
    ],
    conv: 1.1,
  },
  { w: 3, ref: 'https://freelancetools.example/best-invoice-tools', landing: [['/', 1]], conv: 1 },
  // Visits through tracked links (created on the day in LINKS).
  { w: 1.4, link: 'reddit', ref: 'https://www.reddit.com/r/IndianStartups/', landing: [['/', 1]], conv: 0.55 },
  { w: 1.1, link: 'x', ref: 'https://t.co/', landing: [['/', 1]], conv: 0.35 },
  { w: 0.9, link: 'linkedin', ref: 'https://www.linkedin.com/', landing: [['/', 1]], conv: 0.7 },
  { w: 1.2, link: 'newsletter', landing: [['/', 1]], conv: 1.9 },
  { w: 0.5, link: 'whatsapp', landing: [['/', 1]], conv: 1.6 },
  { w: 0.35, link: 'qr', landing: [['/', 1]], conv: 1.3 },
  { w: 0.5, link: 'directory', ref: 'https://alternativeto.net/', landing: [['/', 1]], conv: 2 },
  { w: 0.9, ref: 'https://bsky.app/', landing: socialLanding, conv: 0.4 },
];
const PRODUCT_HUNT: Source = {
  w: 0,
  link: 'producthunt',
  ref: 'https://www.producthunt.com/',
  landing: [
    ['/', 5],
    ['/pricing', 1],
  ],
  conv: 0.4,
};

const LINKS: Record<string, { text: string; day: number }> = {
  reddit: { text: 'reddit r/IndianStartups post about our launch, link to home', day: 70 },
  x: { text: 'x thread about gst invoices', day: 71 },
  linkedin: { text: 'linkedin post about our launch', day: 72 },
  producthunt: { text: 'product hunt launch', day: 71 },
  newsletter: { text: 'newsletter "Freelancer Weekly" issue 12, link to pricing', day: 20 },
  whatsapp: { text: 'whatsapp founders community group', day: 45 },
  qr: { text: 'qr code on flyers at the Pune startup meetup', day: 60 },
  directory: { text: 'alternativeto listing', day: 35 },
};

const REGION: Record<string, 'asia' | 'americas' | 'europe' | 'oceania'> = {
  US: 'americas',
  CA: 'americas',
  BR: 'americas',
  AU: 'oceania',
  GB: 'europe',
  DE: 'europe',
  FR: 'europe',
  NL: 'europe',
  ES: 'europe',
  IT: 'europe',
  NG: 'europe',
  KE: 'europe',
  ZA: 'europe',
};
/** Activity by hour of the day in India time (IST), per region. */
const HOURS: Record<string, number[]> = {
  asia: [2, 1, 1, 1, 1, 1, 2, 3, 5, 7, 9, 10, 10, 10, 9, 9, 9, 9, 10, 10, 9, 7, 5, 3],
  americas: [8, 9, 9, 8, 6, 4, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 5, 7, 8, 9, 9, 9],
  europe: [5, 3, 2, 1, 1, 1, 1, 1, 1, 1, 2, 3, 5, 7, 9, 10, 10, 10, 10, 9, 9, 8, 7, 6],
  oceania: [3, 5, 7, 9, 10, 10, 10, 9, 8, 7, 6, 5, 3, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2],
};

const UAS: Record<'desktop' | 'mobile' | 'tablet', Array<[string, number]>> = {
  desktop: [
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      40,
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      22,
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
      14,
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      12,
    ],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0', 8],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', 4],
  ],
  mobile: [
    [
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      38,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      34,
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/138.0.0.0 Mobile Safari/537.36',
      14,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1',
      8,
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; RMX3890) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 Instagram 400.0.0',
      6,
    ],
  ],
  tablet: [
    [
      'Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      70,
    ],
    [
      'Mozilla/5.0 (Linux; Android 15; SM-X716B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      30,
    ],
  ],
};

interface Visitor {
  vid: string;
  country: string;
  city: [string, string, number, number] | null;
  device: 'desktop' | 'mobile' | 'tablet';
  ua: string;
  width: number;
  lastSeen: number;
}

function newVisitor(): Visitor {
  const device = weighted<Visitor['device']>([
    ['mobile', 48],
    ['desktop', 47],
    ['tablet', 5],
  ]);
  const country = weighted(COUNTRIES);
  return {
    vid: rid(20),
    country,
    city: CITIES[country] ? pick(CITIES[country]!) : null,
    device,
    ua: weighted(UAS[device]),
    width:
      device === 'mobile'
        ? pick([360, 390, 393, 412, 430])
        : device === 'tablet'
          ? pick([768, 820, 1024])
          : pick([1280, 1440, 1536, 1920, 2560]),
    lastSeen: 0,
  };
}

// page model
const END = '__end__';
/** Planted: where internet is slower, the page is slower too, and a few more people give up. */
const SLOW_NET = new Set(['IN', 'NG', 'PK', 'BD', 'KE', 'ID', 'PH']);
function nextPage(path: string, conv: number, visited: Set<string>, v?: Visitor): string {
  const c = Math.sqrt(conv);
  if (v && chance((SLOW_NET.has(v.country) ? 0.14 : 0) + (v.device === 'mobile' && path === '/pricing' ? 0.2 : 0)))
    return END;
  if (path === '/')
    return weighted([
      ['/features', 25],
      ['/pricing', 33],
      [pick(BLOG), 5],
      ['/about', 2],
      [END, 35],
    ]);
  if (path === '/features')
    return weighted([
      ['/pricing', 45],
      ['/docs/getting-started', 5],
      [END, 50],
    ]);
  if (path === COMPARE)
    return weighted([
      ['/pricing', 50],
      ['/', 10],
      [END, 40],
    ]);
  if (path === '/pricing') {
    const signup = Math.min(0.6, 0.27 * c);
    return weighted([
      ['/signup', signup],
      [visited.has(COMPARE) ? END : COMPARE, 0.05],
      ['/features', 0.05],
      [END, 1 - signup - 0.1],
    ]);
  }
  if (path === '/signup')
    return weighted([
      ['/checkout', 0.47],
      [END, 0.53],
    ]);
  if (path === '/about' || path === '/docs/getting-started')
    return weighted([
      ['/pricing', 30],
      [END, 70],
    ]);
  if (path.startsWith('/blog') || path.startsWith('/templates')) {
    const other = pick(BLOG.filter((b) => b !== path));
    return weighted([
      ['/', 18],
      ['/pricing', 11],
      [visited.has(other) ? END : other, 9],
      [END, 62],
    ]);
  }
  return END;
}

interface PageResult {
  dwellMs: number;
  e: Engagement;
  events: Array<{ n: string; p?: Record<string, string>; rv?: { a: number; c: string }; at: number }>;
}

function simulatePage(path: string, v: Visitor, leaving: boolean, goingTo: string, conv: number): PageResult {
  const blog = path.startsWith('/blog') || path.startsWith('/templates');
  const quickBounce = leaving && chance(0.3);
  let dwell = quickBounce
    ? between(2, 9)
    : blog
      ? between(35, 240)
      : path === '/pricing'
        ? between(20, 130)
        : path === COMPARE
          ? between(30, 160)
          : path === '/checkout'
            ? between(15, 70)
            : between(10, 75);
  dwell *= 1000;
  const sig: Signal[] = [];
  const e: Engagement = { ms: Math.round(dwell), sc: 0, rc: 0, dc: 0, hz: 0, ta: 0, cp: 0, er: 0, ex: 0 };
  const events: PageResult['events'] = [];

  e.sc = Math.round(
    quickBounce ? between(10, 40) : blog ? between(35, 100) : path === '/pricing' ? between(55, 100) : between(25, 95),
  );

  // Web vitals.
  const mobile = v.device !== 'desktop';
  let lcp = mobile ? between(1400, 3000) : between(800, 2000);
  if (path === '/blog/gst-invoice-format-india') lcp += between(1500, 2600);
  if (SLOW_NET.has(v.country)) lcp += between(500, 1700);
  if (leaving && chance(0.3)) lcp += between(1100, 2800);
  e.lcp = Math.round(lcp);
  e.cls = Math.round((path === '/' && mobile && chance(0.4) ? between(0.12, 0.3) : between(0, 0.06)) * 1000) / 1000;
  e.inp = Math.round(between(40, 220));

  if (path === '/pricing') {
    const goesOn = goingTo === '/signup';
    if (chance(goesOn ? 0.1 : 0.3)) {
      e.hz++;
      sig.push({ k: 'hesitate', s: 'a#cta-pro', l: 'Start Pro — $29/mo', v: Math.round(between(2000, 7500)) });
    }
    if (chance(0.08)) {
      e.hz++;
      sig.push({
        k: 'hesitate',
        s: 'a#cta-business',
        l: 'Start Business — $79/mo',
        v: Math.round(between(1800, 5000)),
      });
    }
    // Planted: the image that looks like a button annoys people, and they leave more often.
    if (chance(leaving ? 0.24 : 0.08)) {
      e.dc += chance(0.3) ? 2 : 1;
      sig.push({ k: 'dead', s: 'main > div.plans:nth-of-type(2) > img.plan-compare', l: 'Compare plans' });
    }
    // Planted: people who copy the price go off to compare.
    if (chance(leaving ? 0.13 : 0.04)) {
      e.cp++;
      sig.push({ k: 'copy', s: 'div.plans > div.plan.featured > span.price', l: 'price' });
    }
    if (chance(0.22)) e.ta++;
    if (leaving && !mobile && chance(0.25)) {
      e.ex = 1;
      sig.push({ k: 'exit', s: 'document' });
    }
    if (goesOn)
      events.push({
        n: 'Plan Click',
        p: {
          plan: weighted([
            ['pro', 45],
            ['starter', 40],
            ['business', 15],
          ]),
        },
        at: 0.9,
      });
  }
  if (path === '/checkout') {
    // Planted: the slow "Pay now" button gets angry clicks, and those people leave.
    if (chance(leaving ? 0.24 : 0.05)) {
      e.rc++;
      e.inp = Math.round(between(450, 1200));
      sig.push({ k: 'rage', s: 'button#pay-now', l: 'Pay now' });
    }
    if (chance(0.035)) {
      e.er++;
      sig.push({ k: 'error', s: "TypeError: Cannot read properties of undefined (reading 'gstin')" });
    }
    if (leaving && !mobile && chance(0.2)) {
      e.ex = 1;
      sig.push({ k: 'exit', s: 'document' });
    }
    const buys = !e.er && chance(Math.min(0.9, 0.56 * Math.sqrt(conv)));
    if (buys) {
      const plan = weighted<[string, number]>([
        [['starter', 9], 45],
        [['pro', 29], 40],
        [['business', 79], 15],
      ]);
      events.push({ n: 'Purchase', p: { plan: plan[0] }, rv: { a: plan[1], c: 'USD' }, at: 0.85 });
    }
    // "Pay now" leads to the payment company's own page, and the tag sees them leave for it by itself
    // (packages/shared/src/found.ts). Everybody who paid went there, and one in three of the others. Decided
    // by who they are, so no dice is thrown for it.
    if (buys || (!e.er && !e.rc && parseInt(v.vid.replace(/[^0-9a-f]/gi, '').slice(-4) || '0', 16) % 3 === 0))
      events.unshift({ n: FOUND_EVENTS.checkout, p: { with: 'Stripe' }, at: 0.7 });
  }
  if (path === '/signup') {
    if (chance(0.08)) {
      e.hz++;
      sig.push({ k: 'hesitate', s: 'button#signup-submit', l: 'Create account', v: Math.round(between(1600, 4000)) });
    }
    if (goingTo === '/checkout') events.push({ n: 'Signup', at: 0.8 });
  }
  if (path === '/') {
    if (chance(leaving ? 0.11 : 0.04)) {
      e.dc++;
      sig.push({ k: 'dead', s: 'main > section.hero > div.hero-screenshot', l: 'Product screenshot' });
    }
    if (chance(0.05)) {
      e.hz++;
      sig.push({ k: 'hesitate', s: 'a#hero-cta', l: 'Start free trial', v: Math.round(between(1600, 3500)) });
    }
  }
  if (path === '/templates/invoice-template') {
    if (chance(0.15)) {
      e.cp++;
      sig.push({ k: 'copy', s: 'article > pre.template', l: 'text' });
    }
    if (chance(0.3)) events.push({ n: 'Template Download', p: { format: pick(['docx', 'pdf', 'xlsx']) }, at: 0.7 });
  } else if (blog && chance(0.04)) {
    e.cp++;
    sig.push({ k: 'copy', s: 'article > p', l: 'text' });
  }
  if (chance(0.004)) {
    e.er++;
    sig.push({ k: 'error', s: 'ResizeObserver loop completed with undelivered notifications.' });
  }
  if (sig.length) e.sig = sig;
  return { dwellMs: dwell, e, events };
}

// workspace, site, clean slate
await startDb();
await migrate();
const DEMO_EMAIL = 'demo@ranktape.local';
const OWNER_EMAIL = 'owner@demo.ranktape.local';
const now = Date.now();
const todayStart = startOfLocalDay(new Date(now), TZ).getTime();
const dayStart = (d: number) => todayStart - (DAYS - 1 - d) * DAY;

// The owner has no password (nobody signs in as them). "Try the demo" signs in as a member, so every page
// (alerts, payments) is visible; the server still blocks every change for the demo account.
const owner =
  (await findUserByEmail(OWNER_EMAIL)) ??
  (await createUser({ email: OWNER_EMAIL, name: 'Asha (Acme founder)', verified: true }));
const team = (await teamsForUser(owner.id))[0] ?? (await createTeam('Acme Invoices', owner.id));
const viewer =
  (await findUserByEmail(DEMO_EMAIL)) ??
  (await createUser({ email: DEMO_EMAIL, name: 'Demo visitor', verified: true }));
await db.run(
  'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (team_id, user_id) DO UPDATE SET role = excluded.role',
  team.id,
  viewer.id,
  'member',
  now,
);

let site =
  getSite(DOMAIN) ??
  (await createSite({ domain: DOMAIN, name: 'Acme Invoices (demo)', timezone: TZ, currency: 'USD', teamId: team.id }));
if (site.team_id !== team.id) {
  await db.run('UPDATE sites SET team_id = ? WHERE id = ?', team.id, site.id);
  reloadSites();
  site = getSite(site.id)!;
}
// The demo website runs on localhost; payments arrive from "Stripe" (server-side), like a real setup.
site = await updateSite(site.id, {
  settings: {
    ...site.settings,
    trackLocalhost: true,
    allowedHosts: ['localhost', '127.0.0.1'],
    revenueSource: 'server',
    // The demo website shows the real "people online" widget with recent sign-ups and sales.
    widget: {
      ...WIDGET_DEFAULTS,
      enabled: true,
      showRecent: true,
      recentEvents: { Signup: 'started a free trial', Purchase: 'bought a plan' },
    },
  },
});

console.log(`Seeding ${DAYS} days of demo data for ${site.name} (${site.id})…`);
for (const table of HOUSE_TABLES)
  await ch.command({ query: `DELETE FROM ${table} WHERE site_id = {site:String}`, query_params: { site: site.id } });
for (const id of (await db.all<{ id: string }>('SELECT id FROM links WHERE site_id = ?', site.id)).map((r) => r.id))
  await deleteLinkRow(id);
for (const table of [
  'goals',
  'funnels',
  'notes',
  'segments',
  'payments',
  'customers',
  'integrations',
  'identities',
  'profiles',
  'alerts',
  'alert_events',
  'audits',
  'robots',
  'robot_looks',
]) {
  try {
    await db.run(`DELETE FROM ${table} WHERE site_id = ?`, site.id);
  } catch {}
}
async function deleteLinkRow(id: string) {
  await db.run('DELETE FROM links WHERE id = ?', id);
}

// tracked links (same generator and store as the app)
const PAGES = ['/', '/pricing', '/features', '/signup', ...BLOG, COMPARE];
const links: Record<string, Link & { style: string }> = {};
for (const [key, l] of Object.entries(LINKS)) {
  const created = dayStart(l.day) + 9.5 * 3_600_000;
  const sug = suggestLink(l.text, {
    domain: DOMAIN,
    base: 'http://localhost:3400',
    pages: PAGES,
    now: new Date(created),
  });
  const link = await createLink(
    site,
    { url: sug.fullUrl, platform: sug.platform?.id, placement: sug.placement, label: sug.label },
    owner.id,
  );
  await db.run('UPDATE links SET created_at = ?, updated_at = ? WHERE id = ?', created, created, link.id);
  links[key] = { ...link, created_at: created, style: sug.style };
  await addNote(site, { text: `Link created: ${link.label}`, kind: 'link', ref: link.id, ts: created }, owner.id);
}

// traffic
const events: EventRow[] = [];
// The flight recorder's tape (ingest/arrivals.ts): one line a visit, as intake writes it.
const arrivals: ArrivalRow[] = [];
const signals: SignalRow[] = [];
const pageClickRows: ClickRow[] = [];
const bots: BotHitRow[] = [];
const clicks: LinkClickRow[] = [];
const visitors: Visitor[] = [];
const purchases: Array<{ vid: string; at: number; amount: number; plan: string }> = [];
let sessionsMade = 0;

const geoOf = (v: Visitor) => ({
  country: v.country,
  region: v.city?.[1] ?? '',
  city: v.city?.[0] ?? '',
  lat: v.city?.[2] ?? 0,
  lon: v.city?.[3] ?? 0,
  tz: '',
});

/**
 * Hits go in one at a time, in the order a visit makes them, as a browser sends them. Fired all at once, a
 * page's time often reached the server before the page itself and was turned away (no open visit yet), so the
 * demo said "0s".
 */
let queue: Promise<void> = Promise.resolve();
function send(p: Omit<TrackPayload, 's'>, v: Visitor, at: number): void {
  queue = queue.then(() => hit(p, v, at));
}

async function hit(p: Omit<TrackPayload, 's'>, v: Visitor, at: number) {
  if (at > now) return;
  const r = await processHit(
    { s: DOMAIN, vid: v.vid, ...p },
    { ua: v.ua, ip: '0.0.0.0', geo: geoOf(v), now: Math.round(at) },
  );
  // Written in the ledger as the door would (app.ts), at the hit's own time, so the receipt under Home's
  // numbers is the demo's own: every planted hit, kept out or counted.
  if (r.ok && r.event) ledger.taken(site.id, r.event, Math.round(at));
  else ledger.hit(site.id, r.ok ? 'ping' : r.reason, Math.round(at));
  if (r.ok) {
    if (r.event) events.push(r.event);
    if (r.arrival) arrivals.push(r.arrival);
    signals.push(...r.signals);
    pageClickRows.push(...r.clicks);
  }
}

const PREVIEW_BOTS: Record<string, string> = {
  x: 'Twitterbot',
  linkedin: 'LinkedInBot',
  whatsapp: 'WhatsApp',
  reddit: 'redditbot',
};
function clickRow(key: string, v: Visitor, at: number, clickId: string, bot = ''): LinkClickRow {
  const ua = parseUA(v.ua, v.width);
  const g = geoOf(v);
  const ref = SOURCES.find((s) => s.link === key)?.ref;
  return {
    site_id: site.id,
    link_id: links[key]!.id,
    ts: chTime(at),
    click_id: clickId,
    visitor_hash: bot ? '' : v.vid.slice(0, 16),
    country: bot ? 'US' : g.country,
    region: bot ? '' : g.region,
    city: bot ? '' : g.city,
    lat: bot ? 0 : g.lat,
    lon: bot ? 0 : g.lon,
    device: bot ? '' : ua.device,
    browser: bot ? '' : ua.browser,
    os: bot ? '' : ua.os,
    referrer_host: key === 'qr' || !ref ? '' : new URL(ref).hostname.replace(/^www\./, ''),
    bot: bot ? 1 : 0,
    bot_name: bot,
    qr: key === 'qr' && !bot ? 1 : 0,
    variant: '',
  };
}

/** The landing URL for a visit that came through a tracked link (and the click, for short links). */
function landingFor(src: Source, v: Visitor, at: number, path: string): string {
  const link = src.link ? links[src.link] : undefined;
  if (!link) return BASE + path + (src.utm ? '?' + src.utm : '');
  const u = new URL(link.url);
  const landing = new URL(BASE + u.pathname + u.search);
  if (link.style === 'short') {
    const clickId = `${link.id}.${rid(8)}`;
    clicks.push(clickRow(src.link!, v, at - between(700, 2500), clickId));
    landing.searchParams.set('rt_c', clickId);
    // Some people click but never arrive (slow page, closed tab, blocked script): "lost clicks".
    if (chance(0.16))
      clicks.push(clickRow(src.link!, newVisitor(), at + between(-3_600_000, 3_600_000), `${link.id}.${rid(8)}`));
    // Link previews from apps that unfurl links.
    const bot = PREVIEW_BOTS[src.link!];
    if (bot && chance(0.12)) clicks.push(clickRow(src.link!, v, at - between(60_000, 600_000), '', bot));
  }
  return landing.toString();
}

function runSession(v: Visitor, src: Source, start: number) {
  const visited = new Set<string>();
  let path = weighted(src.landing);
  let t = start;
  let prevUrl = src.ref ?? '';
  let first = true;
  for (let step = 0; step < 8 && path !== END; step++) {
    visited.add(path);
    const next = nextPage(path, src.conv, visited, v);
    const leaving = next === END;
    const url = first ? landingFor(src, v, t, path) : BASE + path;
    const pid = rid(12);
    send({ t: 'pageview', u: url, r: prevUrl || undefined, w: v.width, pid, ti: titleOf(path) }, v, t);
    const page = simulatePage(path, v, leaving, next, src.conv);
    const pageClicks = demoClicks(
      path,
      leaving ? null : next,
      { dead: page.e.dc > 0, rage: page.e.rc > 0, quick: page.dwellMs < 9000 },
      clickDice,
    );
    if (pageClicks.length) send({ t: 'clicks', u: url, pid, c: pageClicks }, v, t + page.dwellMs * 0.6);
    for (const ev of page.events) {
      const at = t + page.dwellMs * ev.at;
      send({ t: 'event', n: ev.n, u: url, pid, p: ev.p, rv: ev.rv }, v, at);
      if (ev.n === 'Signup')
        send({ t: 'identify', u: url, pid, uid: 'user_' + v.vid.slice(0, 10), p: { source: 'signup' } }, v, at + 500);
      if (ev.rv && at <= now)
        purchases.push({ vid: v.vid, at: Math.round(at), amount: ev.rv.a, plan: String(ev.p?.plan ?? 'pro') });
    }
    send({ t: 'engagement', u: url, pid, e: { ...page.e, x: leaving ? 2 : 0 } }, v, t + page.dwellMs);
    t += page.dwellMs + between(1500, 6000);
    prevUrl = url;
    first = false;
    path = next;
  }
  v.lastSeen = start;
  sessionsMade++;
}

function titleOf(path: string): string {
  if (path === '/') return 'Acme Invoices: GST invoices in 30 seconds';
  if (path === '/pricing') return 'Pricing · Acme Invoices';
  if (path === '/checkout') return 'Checkout · Acme Invoices';
  if (path === '/signup') return 'Create your account · Acme Invoices';
  const slug = path.split('/').pop() || '';
  return slug.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) + ' · Acme';
}

const phDay = LINKS.producthunt!.day;
/** A "Show HN" post: a second, smaller launch spike. */
const HN_DAY = 76;
const HN_HOURS: Array<[number, number]> = [
  [1, 4],
  [2, 6],
  [3, 7],
  [4, 6],
  [5, 5],
  [6, 4],
  [7, 3],
  [8, 3],
  [9, 2],
  [10, 2],
  [11, 2],
  [12, 2],
  [13, 1],
  [14, 1],
  [15, 1],
  [16, 1],
  [17, 1],
  [18, 1],
  [19, 1],
  [20, 1],
  [21, 1],
  [22, 1],
  [23, 1],
];
const HN_POST: Source = {
  w: 0,
  ref: 'https://news.ycombinator.com/',
  landing: [
    ['/', 3],
    [BLOG[2]!, 1],
    ['/pricing', 1],
  ],
  conv: 0.3,
};
for (let d = 0; d < DAYS; d++) {
  const start0 = dayStart(d);
  const weekday = new Date(start0 + DAY / 2).getUTCDay();
  const growth = 1 + 0.7 * (d / DAYS);
  const count = Math.round(210 * growth * (weekday === 0 || weekday === 6 ? 0.72 : 1) * between(0.85, 1.15));
  const ph = d === phDay ? 950 : d === phDay + 1 ? 320 : d === phDay + 2 ? 90 : 0;
  const hn = d === HN_DAY ? 260 : d === HN_DAY + 1 ? 80 : 0;
  // Link sources only exist from the day their link was created.
  const today = SOURCES.filter((s) => !s.link || LINKS[s.link]!.day <= d).map((s) =>
    d >= DAYS - TEMPLATE_AGO && s.landing === organicLanding ? { ...s, landing: organicSince } : s,
  );
  const launchBoost = (s: Source) => (s.link && d >= LINKS[s.link]!.day && d <= LINKS[s.link]!.day + 3 ? 6 : 1);

  for (let i = 0; i < count + ph + hn; i++) {
    const isPH = i >= count && i < count + ph;
    const isHN = i >= count + ph;
    const recent =
      visitors.length > 50 && chance(0.28)
        ? visitors[visitors.length - 1 - int(0, Math.min(visitors.length - 1, 4000))]!
        : null;
    const v = recent && start0 - recent.lastSeen < 14 * DAY ? recent : newVisitor();
    if (v !== recent) visitors.push(v);
    const src = isPH
      ? PRODUCT_HUNT
      : isHN
        ? HN_POST
        : v === recent && chance(0.6)
          ? SOURCES[3]!
          : weighted(today.map((s) => [s, s.w * launchBoost(s)] as [Source, number]));
    const region = REGION[v.country] ?? 'asia';
    // Show HN visitors arrive in the hours after the post (00:40 IST is US afternoon).
    const hour = isHN ? weighted(HN_HOURS) : weighted(HOURS[region]!.map((w, h) => [h, w] as [number, number]));
    const start = start0 + hour * 3_600_000 + between(0, 3_600_000);
    if (start > now) continue;
    runSession(v, src, start);
  }

  // AI crawlers (server-side hits; most AI bots don't run JavaScript).
  const crawlers: Array<[string, string, string, number]> = [
    ['GPTBot', 'OpenAI', 'training', 38],
    ['OAI-SearchBot', 'OpenAI', 'search', 22],
    ['ChatGPT-User', 'OpenAI', 'user_fetch', 12],
    ['ClaudeBot', 'Anthropic', 'training', 26],
    ['Claude-User', 'Anthropic', 'user_fetch', 5],
    ['Claude-SearchBot', 'Anthropic', 'search', 6],
    ['PerplexityBot', 'Perplexity', 'search', 15],
    ['Perplexity-User', 'Perplexity', 'user_fetch', 7],
    ['Bytespider', 'ByteDance', 'training', 30],
    ['Amazonbot', 'Amazon', 'search', 8],
    ['Meta-ExternalAgent', 'Meta', 'training', 12],
    ['CCBot', 'Common Crawl', 'training', 4],
  ];
  for (const [bot, org, purpose, perDay] of crawlers) {
    const n = Math.round(perDay * (0.6 + 0.8 * (d / DAYS)) * between(0.5, 1.5));
    for (let i = 0; i < n; i++) {
      const at = start0 + between(0, DAY);
      if (at > now) continue;
      const missing = chance(0.04);
      bots.push({
        site_id: site.id,
        ts: chTime(at),
        bot,
        org,
        category: 'ai',
        purpose,
        path: missing
          ? '/old-pricing'
          : weighted([
              [pick(BLOG), 6],
              [COMPARE, 2],
              ['/pricing', 2],
              ['/', 1],
              ['/features', 1],
              ['/llms.txt', 1],
            ]),
        status: missing ? 404 : 200,
        verified: 1,
      });
    }
  }
}

// Google read the new template the morning after, and the two pages with one button some days later: it sends
// nobody for words it hasn't read.
for (const [path, d] of [
  [BLOG[5]!, DAYS - TEMPLATE_AGO],
  ['/pricing', DAYS - BUTTON_AGO + 3],
  ['/features', DAYS - BUTTON_AGO + 5],
] as Array<[string, number]>) {
  bots.push({
    site_id: site.id,
    ts: chTime(dayStart(d) + 5.4 * 3_600_000),
    bot: 'Googlebot',
    org: 'Google',
    category: 'search',
    purpose: 'search',
    path,
    status: 200,
    verified: 1,
  });
}

// exact links: the posts, threads and apps that sent a burst of visitors Every kind of clue a visit can
// carry, so the Sources screen shows them all. Addresses use reserved example domains or made-up paths, so
// nothing here leads to a real account or post.
const IN_APP_UA = {
  tiktok:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 musical_ly_2024 BytedanceWebview',
  linkedin:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LinkedInApp/9.31',
  facebook:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]',
};
interface Burst {
  day: number;
  /** hour of the day; -1 means a couple of hours ago */
  hour: number;
  visits: number;
  ref?: string;
  utm?: string;
  ua?: string;
}
const BURSTS: Burst[] = [
  // X gives every post its own t.co address.
  { day: LINKS.x!.day, hour: 10.2, ref: 'https://t.co/aCm3x71', visits: 64 },
  { day: 80, hour: 19.5, ref: 'https://t.co/nEh4l8t', visits: 38 },
  { day: DAYS - 2, hour: 21.2, ref: 'https://t.co/pR1yA88', visits: 11 },
  // Exact pages, when the other site shares them.
  { day: 62, hour: 18.4, ref: 'https://bsky.app/profile/sana.example.com/post/3demo1', visits: 26 },
  {
    day: DAYS - 9,
    hour: 15.5,
    ref: 'https://www.reddit.com/r/freelance/comments/1demo/how_do_you_send_invoices/',
    visits: 44,
  },
  { day: DAYS - 4, hour: 11.1, ref: 'https://freelancetools.example/blog/best-gst-invoice-apps', visits: 31 },
  { day: DAYS - 3, hour: 9.4, ref: 'https://dev.to/example_demo/how-i-send-invoices', visits: 18 },
  { day: DAYS - 6, hour: 13.7, ref: 'https://en.wikipedia.org/wiki/Invoice', visits: 12 },
  { day: DAYS - 1, hour: -1, ref: 'https://bsky.app/profile/mei.example.com/post/3demo2', visits: 5 },
  // Android says which app opened the link.
  { day: DAYS - 12, hour: 12, ref: 'android-app://com.linkedin.android/', visits: 34 },
  { day: DAYS - 8, hour: 20, ref: 'android-app://com.whatsapp/', visits: 27 },
  { day: DAYS - 5, hour: 8.5, ref: 'android-app://com.google.android.gm/', visits: 16 },
  { day: DAYS - 3, hour: 18, ref: 'android-app://com.reddit.frontpage/', visits: 14 },
  // Apps with their own browser: no referrer, but they name themselves.
  { day: DAYS - 7, hour: 19, ua: IN_APP_UA.tiktok, visits: 23 },
  { day: DAYS - 6, hour: 10, ua: IN_APP_UA.linkedin, visits: 19 },
  { day: DAYS - 2, hour: 20.5, ua: IN_APP_UA.facebook, visits: 13 },
  // Only the click id the platform put on the link.
  { day: DAYS - 5, hour: 17, utm: 'fbclid=demo', visits: 9 },
  { day: DAYS - 4, hour: 16, utm: 'via=asha', visits: 8 },
];
for (const b of BURSTS) {
  const at = b.hour < 0 ? now - 2.2 * 3_600_000 : Math.min(now - 20 * 60_000, dayStart(b.day) + b.hour * 3_600_000);
  const src: Source = { w: 0, ref: b.ref, utm: b.utm, landing: socialLanding, conv: 0.35 };
  // Most arrive in the first hours, then a long tail over a day and a half.
  for (let k = 0; k < b.visits; k++) {
    const start = at + 36 * 3_600_000 * rand() ** 2.2 + between(60_000, 600_000);
    if (start > now) continue;
    const v = newVisitor();
    if (b.ua) {
      v.ua = b.ua;
      v.device = 'mobile';
      v.width = 393;
    }
    visitors.push(v);
    runSession(v, src, start);
  }
}

// The shop's own server reports AI reads (ingest/bots.ts), which is why ChatGPT's and Claude's readers are in
// this demo.
await noteCapture(site.id, { edgeAt: now - 4 * 60_000, checkAt: now - 40 * DAY, checkOk: true });
await setDemoDomain(site.id, 'cdn.demo.ranktape.local', 'k3v9x2qa', 1284, now);

// Robots posing as people, and a few sent by a spam link: turned away at the door like on any site, so the
// button over Home's chart has something to say.
for (const { k, at, spam } of demoRobots(now)) {
  queue = queue.then(async () => {
    const r = await processHit(
      {
        s: DOMAIN,
        t: 'pageview',
        u: `https://${DOMAIN}/`,
        vid: `robot${String(k).padStart(8, '0')}`,
        ...(spam ? { r: 'https://free.semalt.com/' } : { h: 1 }),
      },
      {
        ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
        ip: '0.0.0.0',
        now: at,
      },
    );
    if (r.ok) throw new Error('the demo counted a robot as a person');
    ledger.hit(site.id, r.reason, at);
  });
}

// And two that look like people one by one: let in like people, then found by looking at all visits together.
const disguises = demoDisguises(now);
for (const { vid, at, page, lang, width, geo } of disguises) {
  queue = queue.then(async () => {
    const c = {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      ip: '0.0.0.0',
      geo,
    };
    const u = `https://${DOMAIN}${page}`;
    for (const [hit, when] of [
      [{ t: 'pageview', w: width, lg: lang }, at],
      [{ t: 'engagement', e: { ms: 700, sc: 0, x: 2 } }, at + 800],
    ] as const) {
      const r = await processHit({ s: DOMAIN, u, vid, pid: vid, ...hit }, { ...c, now: when });
      if (!r.ok || !r.event) throw new Error('the demo turned away a robot it should have let in');
      ledger.taken(site.id, r.event, when);
      events.push(r.event);
    }
  });
}

await queue;

// the answer, then the person When someone asks an AI, it opens the page right then, and they may land on it
// minutes later. So some of the reads above belong a few minutes before visits that are already here: visits
// that name their AI, and visits an app sent without a clue (analytics/hidden.ts finds those). Only a read's
// time and page change: no count of reads or visits does. Its own dice, so nothing else in the demo moves.
{
  let a = 0x51ed27;
  const roll = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // The shop's own day, so no day's count of reads changes either.
  const at0 = (ts: string) => Date.parse(`${ts.replace(' ', 'T')}Z`);
  const dayOf = (ms: number) => Math.floor((ms - dayStart(0)) / DAY);
  const spare = new Map<string, typeof bots>();
  for (const b of bots) {
    if (b.purpose !== 'user_fetch' || b.status !== 200) continue;
    const key = `${dayOf(at0(b.ts))}|${b.org}`;
    spare.set(key, [...(spare.get(key) ?? []), b]);
  }
  const ORG: Record<string, string> = { ChatGPT: 'OpenAI', Claude: 'Anthropic', Perplexity: 'Perplexity' };
  const landed = new Set<string>();
  for (const e of events) {
    if (e.type !== 'pageview' || landed.has(e.session_id)) continue;
    landed.add(e.session_id);
    const named = e.channel === 'ai_search' && ORG[e.ai_engine];
    const quiet = e.channel === 'direct' && e.entry_path !== '/' && roll() < 0.16;
    if (!(named && roll() < 0.5) && !quiet) continue;
    const at = at0(e.ts) - (8_000 - Math.log(1 - roll() * 0.97) * 150_000);
    const org = named || (roll() < 0.8 ? 'OpenAI' : 'Perplexity');
    const read = spare.get(`${dayOf(at)}|${org}`)?.pop();
    // One page of the last release stays unread by every AI, so Before / after always has the sentence for
    // that (its reader keeps the page it had).
    if (!read || e.entry_path === '/docs/getting-started') continue;
    read.ts = chTime(at);
    read.path = e.entry_path;
  }
  // Addresses an AI believes in and the shop doesn't have (analytics/ghosts.ts): one that moved, some that
  // only sound right, one with nothing like it here, and one the owner has put right since. Only the address
  // changes.
  const GUESSES: Array<[string, number]> = [
    ['/old-pricing', 5],
    ['/pricing/enterprise', 4],
    ['/blog/late-payment-emails', 3],
    ['/integrations/quickbooks', 4],
    ['/invoice-maker', 3],
  ];
  const fixedAt = now - 9 * DAY;
  for (const b of bots) {
    if (b.status !== 404 || b.purpose !== 'user_fetch') continue;
    let at = roll() * GUESSES.reduce((n, [, w]) => n + w, 0);
    b.path = GUESSES.find(([, w]) => (at -= w) < 0)?.[0] ?? '/old-pricing';
    if (b.path === '/invoice-maker' && at0(b.ts) > fixedAt) b.status = 301;
  }
}

const table = (t: string) => `${config.clickhouseDb}.${t}`;
await insertRows(table('events'), events);
await insertRows(table('arrivals'), arrivals);
await insertRows(table('signals'), signals);
await insertRows(table('clicks'), pageClickRows);
await insertRows(table('bot_hits'), bots);
await insertRows(table('link_clicks'), clicks);
// The ledger's lines for these hits, saved as the server saves them (and the rows marked saved, so nothing
// waits).
ledger.saved(events);
await insertRows(table('ingest_ledger'), ledger.drain());
{
  const { lookAt } = await import('../../apps/server/src/robots/keepout');
  const gone = await lookAt(getSite(site.id)!, now, 92);
  // One more, and a made-up person was taken for a robot; one less, and a robot got through.
  if (gone !== disguises.length)
    throw new Error(`the demo set aside ${gone} visits, not its ${disguises.length} robots`);
}

// payments through the real pipeline (attribution, renewals, refunds)
const stripe = await saveIntegration(site.id, 'stripe', { secret: 'whsec_demo_' + rid(32) });
const firstBuy = new Map<string, (typeof purchases)[number]>();
for (const p of purchases.sort((a, b) => a.at - b.at)) if (!firstBuy.has(p.vid)) firstBuy.set(p.vid, p);
// Decide everything up front so the result is the same on every run.
const plans = [...firstBuy.values()].map((p, i) => ({
  ...p,
  n: i + 1,
  refundAt: chance(0.04) ? p.at + between(1, 6) * DAY : 0,
  renewals: Array.from({ length: 3 }).filter(() => chance(0.86)).length,
}));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
let paymentsMade = 0;
async function customer(p: (typeof plans)[number]) {
  const customerId = 'cus_' + p.vid.slice(0, 14);
  const subscriptionId = 'sub_' + p.vid.slice(0, 14);
  const product = `${cap(p.plan)} plan`;
  const first = `pi_demo_${p.n}`;
  await recordPayment(site, 'stripe', {
    kind: 'payment',
    txId: first,
    amount: p.amount,
    currency: 'USD',
    at: p.at,
    customerId,
    ref: 'v_' + p.vid,
    product,
    subscriptionId,
  });
  paymentsMade++;
  if (p.refundAt) {
    if (p.refundAt < now)
      await recordPayment(site, 'stripe', {
        kind: 'refund',
        txId: `re_demo_${p.n}`,
        amount: p.amount,
        currency: 'USD',
        at: Math.round(p.refundAt),
        customerId,
        originalTxIds: [first],
      });
    return;
  }
  for (let k = 0, t = p.at + 30 * DAY; k < p.renewals && t < now; k++, t += 30 * DAY) {
    await recordPayment(site, 'stripe', {
      kind: 'payment',
      txId: `in_demo_${p.n}_${k}`,
      amount: p.amount,
      currency: 'USD',
      at: Math.round(t),
      customerId,
      product,
      subscriptionId,
    });
    paymentsMade++;
  }
}
for (let i = 0; i < plans.length; i += 16) await Promise.all(plans.slice(i, i + 16).map(customer));
await eventBuffer.flush();
await markIntegration(stripe.id, { ok: true });
await db.run(
  'UPDATE integrations SET events_received = ?, last_event_at = ? WHERE id = ?',
  paymentsMade,
  now,
  stripe.id,
);

// Search Console (demo rows, with Google's ~2-day delay)
const QUERIES: Array<[string, string, number, number]> = [
  ['gst invoice format', '/blog/gst-invoice-format-india', 2.1, 900],
  ['gst invoice format in excel', '/blog/gst-invoice-format-india', 4.8, 300],
  ['gst invoice', '/blog/gst-invoice-format-india', 12, 1600],
  ['gst invoice', '/templates/invoice-template', 14.5, 900],
  ['invoice template india', '/templates/invoice-template', 6.2, 700],
  ['free invoice template', '/templates/invoice-template', 11.5, 1500],
  ['how to write an invoice', '/blog/how-to-write-an-invoice', 3.4, 600],
  ['best invoice app', '/blog/best-invoice-apps-2026', 8.7, 800],
  ['invoice software india', '/', 14.2, 1200],
  ['invoice generator free', '/', 18.5, 2000],
  ['acme invoices', '/', 1, 150],
  ['acme invoices pricing', '/pricing', 1.2, 40],
  ['late payment email template', '/blog/late-payment-email-templates', 5.1, 400],
  ['freelance rate calculator', '/blog/freelance-rates-calculator', 7.4, 500],
  ['spreadsheet vs invoicing software', COMPARE, 9.6, 250],
  ['invoice app for freelancers', '/', 6.5, 450],
];
const CTR = [0, 0.3, 0.17, 0.11, 0.08, 0.06, 0.045, 0.035, 0.03, 0.025, 0.02];
const ctrAt = (p: number) => (p <= 10 ? CTR[Math.max(1, Math.round(p))]! : Math.max(0.002, 0.02 - (p - 10) * 0.0015));
const gscRows: GscRow[] = [];
// Google's AI answers show guides far more than product pages, and most people who see one don't click.
const aiRows: GscAiRow[] = [];
// Google's days are Los Angeles days. Its newest whole one, and the day before, are still being counted when
// the demo starts (gsc/fresh.ts): the Search screen shows them as "still counting", with where they will
// probably end, learned from the 60 days of first reads and final numbers kept below in gsc_reads.
const LA = 'America/Los_Angeles';
const laEnd = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return localMidnight(y, m, d + 1, LA).getTime();
};
const dayBefore = (date: string, n = 1) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);
const freshest = dayBefore(localDateKey(new Date(now), LA));
const readNow = now - 30 * 60_000;
/**
 * How long after its day ended the newest one was read: every past read below is the same time after its own
 * day.
 */
const after = readNow - laEnd(freshest);
// A generator of its own, so the numbers drawn here leave the rest of the demo as it was.
let seed2 = 20261222;
const between2 = (a: number, b: number) => {
  seed2 = (seed2 + 0x6d2b79f5) | 0;
  let t = Math.imul(seed2 ^ (seed2 >>> 15), 1 | seed2);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return a + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (b - a);
};
const stillCounting = new Map([
  [freshest, between2(0.55, 0.72)],
  [dayBefore(freshest), between2(0.84, 0.93)],
]);
const readRows: GscReadRow[] = [];
// Search Console keeps 16 months, and a site usually had searches before our script: a year of them here, so
// the what-if dial has a year of moves to learn from. The days before the 90 draw from a third generator, so
// the rest of the demo keeps its numbers.
const GSC_DAYS = 364;
let seed3 = 20261223;
const between3 = (a: number, b: number) => {
  seed3 = (seed3 + 0x6d2b79f5) | 0;
  let t = Math.imul(seed3 ^ (seed3 >>> 15), 1 | seed3);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return a + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (b - a);
};
const carry = new Map<number, number>();
// The long tail, from a fourth generator. It only names a part of what Google kept to itself before, so every
// total, and every number about the searches above, stays as it was.
let seed4 = 20261224;
const between4 = (a: number, b: number) => {
  seed4 = (seed4 + 0x6d2b79f5) | 0;
  let t = Math.imul(seed4 ^ (seed4 >>> 15), 1 | seed4);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return a + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (b - a);
};
// The first way of asking takes the most, each after it less.
const tail = TAIL.flatMap(([page, place, shown, story, ways], t) => {
  const all = ways.reduce((a, _, i) => a + 1 / (i + 1.4), 0);
  return ways.map((q, i) => ({
    q,
    page,
    place: place + (i % 3) * 0.6,
    daily: (shown / 90) * (1 / (i + 1.4) / all),
    story,
    at: t,
    long: q.split(' ').length >= 8,
    owed: 0,
  }));
});
/** One day's rows of the long tail: never more than `most` of what Google kept to itself that day. */
function tailDay(d: number, most: { shown: number; clicks: number }) {
  const rows: Array<{ q: string; page: string; shown: number; clicks: number; place: number }> = [];
  for (const x of tail) {
    const born = x.story === 'new' ? 34 + ((x.at * 17) % 40) : GSC_DAYS;
    const grown = d < DAYS ? 1.35 - 0.7 * (d / DAYS) : 0.5;
    const n = Math.floor(x.daily * grown * (x.story === 'new' ? 1.9 : 1) * between4(0.4, 1.6) + between4(0, 1));
    if (d > born || n < 1 || most.shown < n) continue;
    // Three months ago the ones that climb stood six places lower, and the ones that slip five places higher.
    const then = Math.min(1, d / DAYS);
    const place = Math.max(
      1,
      x.place +
        (x.story === 'up' ? 6.5 * then : x.story === 'down' ? -Math.min(5, x.place - 1.5) * then : 0) +
        between4(-1.2, 1.2),
    );
    // An AI answer above the results takes most of the clicks a long question would have brought.
    x.owed += n * ctrAt(place) * (x.long ? 0.3 : 0.85);
    const clicks = Math.min(Math.floor(x.owed), n, most.clicks);
    x.owed -= clicks;
    most.shown -= n;
    most.clicks -= clicks;
    rows.push({ q: x.q, page: x.page, shown: n, clicks, place });
  }
  return rows;
}
for (let d = 1; d < GSC_DAYS; d++) {
  // Yesterday (d = 1) is new here: its numbers come from a second generator, so every older day keeps the
  // numbers it had.
  const bt = d === 1 ? between2 : d < DAYS ? between : between3;
  const date = new Date(now - d * DAY).toISOString().slice(0, 10);
  if (date > freshest) continue;
  const share = stillCounting.get(date) ?? 1;
  const fresh = share < 1 ? { final: 0, read_at: chTime(readNow) } : {};
  const growth = d < DAYS ? 1 + 0.7 * ((DAYS - d) / DAYS) : Math.max(0.35, 1 - 0.65 * ((d - DAYS) / (GSC_DAYS - DAYS)));
  let tc = 0;
  let ti = 0;
  let tp = 0;
  const aiDay = new Map<string, { clicks: number; impressions: number }>();
  for (const [qi, [q, page, pos, imp]] of QUERIES.entries()) {
    const i = Math.round((imp / 30) * growth * bt(0.6, 1.4));
    if (!i) continue;
    // Most searches wander up and down a few places over months (the what-if dial learns from these moves);
    // one in five holds still. No random draw, so the rest of the demo keeps its numbers.
    const drift = qi % 5 === 2 ? 0 : (1.5 + (qi % 3)) * Math.sin((2 * Math.PI * d) / (110 + 17 * (qi % 4)) + qi);
    const p = Math.max(1, pos + drift + bt(-0.8, 0.8));
    // Whole clicks, with what didn't make a whole click carried to the next day: rounding each day alone gave
    // a search with a few clicks a week none at all.
    const owed = (carry.get(qi) ?? 0) + i * ctrAt(p) * bt(0.7, 1.3);
    const c = Math.floor(owed);
    carry.set(qi, owed - c);
    gscRows.push({
      site_id: site.id,
      date,
      query: q,
      page: DOMAIN + page,
      country: '',
      device: '',
      clicks: Math.round(c * share),
      impressions: Math.round(i * share),
      position: Math.round(p * 10) / 10,
      ...fresh,
    });
    tc += c;
    ti += i;
    tp += p * i;
    if (p < 13 && page !== '/') {
      const a = aiDay.get(page) ?? { clicks: 0, impressions: 0 };
      a.impressions += Math.round(i * bt(0.2, 0.45));
      a.clicks += Math.round(c * bt(0.05, 0.3));
      aiDay.set(page, a);
    }
  }
  if (date >= '2026-05-18') {
    for (const [page, a] of aiDay) aiRows.push({ site_id: site.id, date, page: DOMAIN + page, ...a });
    aiRows.push({
      site_id: site.id,
      date,
      page: '',
      clicks: [...aiDay.values()].reduce((n, a) => n + a.clicks, 0),
      impressions: [...aiDay.values()].reduce((n, a) => n + a.impressions, 0),
    });
  }
  // Daily totals include queries Google keeps private (~20% more).
  const clicks = Math.round(tc * 1.2);
  for (const r of tailDay(d, { shown: Math.floor(ti * 0.2), clicks: Math.floor(tc * 0.15) }))
    gscRows.push({
      site_id: site.id,
      date,
      query: r.q,
      page: DOMAIN + r.page,
      country: '',
      device: '',
      clicks: Math.round(r.clicks * share),
      impressions: Math.round(r.shown * share),
      position: Math.round(r.place * 10) / 10,
      ...fresh,
    });
  gscRows.push({
    site_id: site.id,
    date,
    query: '',
    page: '',
    country: '',
    device: '',
    clicks: Math.round(clicks * share),
    impressions: Math.round(ti * 1.25 * share),
    position: Math.round((tp / ti) * 10) / 10,
    ...fresh,
  });
  // What each read of the day showed: part-counted the morning after, more the next morning, then final.
  const at = (age: number) => chTime(laEnd(date) + after + age * DAY);
  const age = Math.round((Date.parse(`${freshest}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY);
  if (date === freshest)
    readRows.push({
      site_id: site.id,
      date,
      read_at: at(0),
      final: 0,
      clicks: Math.round(clicks * share),
      impressions: 0,
    });
  else if (age === 1) {
    readRows.push({
      site_id: site.id,
      date,
      read_at: at(0),
      final: 0,
      clicks: Math.round(clicks * between2(0.55, 0.72)),
      impressions: 0,
    });
    readRows.push({
      site_id: site.id,
      date,
      read_at: at(1),
      final: 0,
      clicks: Math.round(clicks * share),
      impressions: 0,
    });
  } else if (age <= 62) {
    readRows.push({
      site_id: site.id,
      date,
      read_at: at(0),
      final: 0,
      clicks: Math.round(clicks * between2(0.55, 0.72)),
      impressions: 0,
    });
    readRows.push({
      site_id: site.id,
      date,
      read_at: at(1),
      final: 0,
      clicks: Math.round(clicks * between2(0.84, 0.93)),
      impressions: 0,
    });
    // One day Google changed after calling it final (it happens: a late fix on their side), so the Search
    // screen shows "Revised by Google" with both numbers. The table above already holds the newer number, as
    // a real sync leaves it.
    if (age === 9) {
      readRows.push({
        site_id: site.id,
        date,
        read_at: at(2),
        final: 1,
        clicks: Math.round(clicks * 0.94),
        impressions: 0,
      });
      readRows.push({ site_id: site.id, date, read_at: at(5), final: 1, clicks, impressions: 0 });
    } else readRows.push({ site_id: site.id, date, read_at: at(2), final: 1, clicks, impressions: 0 });
  }
}
await insertRows(GSC, gscRows);
await insertRows(GSC_READS, readRows);
if (aiRows.length) await insertRows(GSC_AI, aiRows);
// A few of its pages also show up when people photograph an invoice, and one guide now and then in Discover.
// Worked out from the rows above, so no number drawn after this changes.
const placeRows = aiRows.flatMap((r) => {
  const part = (place: string, shown: number, clicked: number) => ({
    ...r,
    place,
    impressions: Math.round(r.impressions * shown),
    clicks: Math.round(r.impressions * shown * clicked),
  });
  if (r.page.endsWith('/templates/invoice-template')) return [part('lens', 0.35, 0.05)];
  if (r.page.endsWith('/blog/gst-invoice-format-india')) return [part('lens', 0.2, 0.04), part('discover', 0.15, 0.07)];
  return [];
});
const placeDays = new Map<string, GscAiRow>();
for (const r of placeRows) {
  const key = `${r.place} ${r.date}`;
  const t = placeDays.get(key) ?? { ...r, page: '', clicks: 0, impressions: 0 };
  placeDays.set(key, { ...t, clicks: t.clicks + r.clicks, impressions: t.impressions + r.impressions });
}
if (placeRows.length)
  await insertRows(
    GSC_AI_PLACES,
    [...placeRows, ...placeDays.values()].filter((r) => r.impressions),
  );
const gsc = await saveIntegration(site.id, 'gsc', {
  secret: 'demo',
  config: {
    property: `sc-domain:${DOMAIN}`,
    properties: [`sc-domain:${DOMAIN}`],
    account: 'founder@acme.example',
    initialSyncDone: true,
    lastSyncAt: now,
    demo: true,
  },
});
await setIntegrationStatus(gsc.id, 'ok');

// Google Analytics: fourteen months of it, from long before our script, and still counting It sees fewer
// people than we do (blocked in many browsers), so its line runs a little under ours.
{
  const throwOf = dice(20261228);
  const wide = (a: number, b: number) => a + throwOf() * (b - a);
  const ours = new Map(
    (
      await query<{ on_day: string; people: number; visits: number; views: number }>(
        `SELECT toString(toDate(ts, {tz:String})) AS on_day, uniqExact(visitor_id) AS people, uniqExact(session_id) AS visits, countIf(type = 'pageview') AS views
     FROM ${EVENTS} WHERE site_id = {site:String} GROUP BY on_day`,
        { site: site.id, tz: TZ },
      )
    ).map((r) => [r.on_day, r]),
  );
  const early = [...ours.values()].sort((a, b) => (a.on_day < b.on_day ? -1 : 1)).slice(1, 15);
  const level = early.reduce((n, r) => n + Number(r.people), 0) / early.length;
  const rows: OutsideRow[] = [];
  for (let ago = 425; ago >= 1; ago--) {
    const date = localDateKey(new Date(todayStart - ago * DAY + DAY / 2), TZ);
    const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
    const mine = ours.get(date);
    // From a handful a day to what the shop had when our script came, with the weekend's dip and a spring
    // launch.
    const grown =
      level *
      (0.12 + 0.88 * ((425 - ago) / (425 - DAYS)) ** 1.6) *
      (weekend ? 0.68 : 1) *
      (ago > 268 && ago < 274 ? 2.4 : 1);
    const people = Math.round((mine ? Number(mine.people) : grown) * wide(0.8, 0.92));
    const visits = Math.round(people * wide(1.12, 1.24));
    rows.push({
      site_id: site.id,
      provider: 'ga4',
      date,
      dim: '',
      key: '',
      people,
      visits,
      views: Math.round(visits * wide(2.1, 2.6)),
    });
  }
  await insertRows(OUTSIDE, rows);
  const ga = await saveIntegration(site.id, 'ga4', {
    secret: 'demo',
    config: {
      via: 'google',
      property: 'properties/301122334',
      propertyName: 'Acme Invoices',
      initialSyncDone: true,
      backTo: null,
      lastSyncAt: now,
      timeZone: TZ,
      demo: true,
    },
  });
  await setIntegrationStatus(ga.id, 'ok');
}

// goals, funnels, notes
const signupGoal = await createGoal(site, { name: 'Signup', kind: 'event', match: 'Signup', value: 5 }, owner.id);
await createGoal(site, { name: 'Purchase', kind: 'event', match: 'Purchase' }, owner.id);
await createGoal(site, { name: 'Saw pricing', kind: 'page', match: '/pricing' }, owner.id);
await createGoal(site, { name: 'Template download', kind: 'event', match: 'Template Download', value: 1 }, owner.id);
// The one nobody set up: the first time the tag saw somebody leave for the checkout, it became a goal
// (analytics/found.ts).
forgetFound(site.id);
await kvSet(foundKey(site.id), []);
await noteFound(site, FOUND_EVENTS.checkout, '/checkout', dayStart(0) + 9 * 3_600_000);
await saveFunnel(
  site,
  {
    name: 'Pricing → purchase',
    steps: [
      { kind: 'page', match: '/pricing', label: 'Pricing' },
      { kind: 'event', match: 'Signup', label: 'Signup' },
      { kind: 'event', match: 'Purchase', label: 'Purchase' },
    ],
    window: 'session',
  },
  owner.id,
);
await saveFunnel(
  site,
  {
    name: 'Blog reader → customer',
    steps: [
      { kind: 'page', match: '/blog/*', label: 'Read a blog post' },
      { kind: 'page', match: '/pricing', label: 'Pricing' },
      { kind: 'event', match: 'Signup', label: 'Signup' },
      { kind: 'event', match: 'Purchase', label: 'Purchase' },
    ],
    window: '7d',
  },
  owner.id,
);
await addNote(site, { text: 'Launched on Product Hunt', ts: dayStart(phDay) + 8.5 * 3_600_000 }, owner.id);
await addNote(
  site,
  { text: 'Sponsored the "Freelancer Weekly" newsletter', ts: dayStart(20) + 7 * 3_600_000 },
  owner.id,
);
await addNote(site, { text: 'New pricing page with annual plans', ts: dayStart(50) + 11 * 3_600_000 }, owner.id);

// alerts: the starter set every new site gets, plus one for signups
await ensureDefaultAlerts(site, OWNER_EMAIL, owner.id);
await createAlert(
  site,
  {
    kind: 'goal',
    name: 'New signup',
    config: { goalId: signupGoal.id },
    channels: [{ type: 'email', to: [OWNER_EMAIL] }],
  },
  owner.id,
);

// Grow: a real before and after Both reports are real runs of the RankTape test on the demo website
// (scripts/fixtures/grow): "before" on the site as it was, "after" once an agent made the changes listed
// below. Only the dates are moved onto the demo timeline. The Search Console answers in the sitemap check are
// demo data, like the rest of this demo's Search Console numbers.
for (const table of [
  'grow_setup',
  'grow_tests',
  'agent_runs',
  'agent_events',
  'agent_notes',
  'deploys',
  'site_prints',
  'grow_sitemap',
  'grow_doors',
  'site_maps',
  'page_moves',
  'client_reports',
]) {
  await db.run(`DELETE FROM ${table} WHERE site_id = ?`, site.id);
}
// Blind tests (aiwatch/blind.ts): a map of the site, eight questions in three rounds each, and two of them
// tested in ten since, one again with new words. Counted the way the command does it, on made-up companies
// like the rest of the demo.
{
  await db.run('DELETE FROM blind_tests WHERE site_id = ?', site.id);
  const rounds = (used: string, part: number) => [...used].map((c) => (c === '1' ? part : 0));
  const page = (url: string, used: string, part: number, line: string, yours = false) => ({
    url,
    yours,
    parts: rounds(used, part),
    line,
  });
  await keepBlind(
    site,
    {
      page: '/templates/invoice-template',
      question: 'free gst invoice template',
      before: {
        pages: [
          page(
            `https://${DOMAIN}/templates/invoice-template`,
            '0001000100',
            0.2,
            'Beautiful invoices for modern businesses.',
            true,
          ),
          page(
            'https://contoso.example/gst-invoice',
            '1111111111',
            0.35,
            'The template has the GSTIN, HSN code, place of supply and tax split already in it.',
          ),
          page(
            'https://northwind.example/templates',
            '1101111011',
            0.25,
            'Download it in Word, Excel or PDF, with no sign-up.',
          ),
          page('https://freelancekit.example/gst', '0110101101', 0.2, 'A GST invoice needs sixteen fields.'),
        ],
      },
      after: {
        pages: [
          page(
            `https://${DOMAIN}/templates/invoice-template`,
            '1101111111',
            0.3,
            'It fills in the GSTIN, HSN code and place of supply, and splits CGST and SGST by itself.',
            true,
          ),
          page(
            'https://contoso.example/gst-invoice',
            '1111111111',
            0.3,
            'The template has the GSTIN, HSN code, place of supply and tax split already in it.',
          ),
          page(
            'https://northwind.example/templates',
            '1001101011',
            0.25,
            'Download it in Word, Excel or PDF, with no sign-up.',
          ),
          page('https://freelancekit.example/gst', '0010001100', 0.2, 'A GST invoice needs sixteen fields.'),
        ],
      },
      words:
        'A free GST invoice template that fills in the GSTIN, HSN code and place of supply, and splits CGST and SGST by itself. Type the amount and send it as a PDF. No sign-up for the first three invoices.',
    },
    now - 2 * DAY,
  );
  await keepBlind(
    site,
    {
      page: '/pricing',
      question: 'how much does invoicing software cost for a freelancer',
      before: {
        pages: [
          page(`https://${DOMAIN}/pricing`, '0110111011', 0.25, 'Free for three invoices a month, then ₹499.', true),
          page(
            'https://contoso.example/pricing',
            '1111111011',
            0.35,
            'Freelancers pay ₹600 a month for unlimited invoices.',
          ),
          page('https://northwind.example/pricing', '1010100101', 0.3, 'Plans start at ₹450 a month.'),
        ],
      },
    },
    now - 5 * DAY,
  );
  const MAP: Array<[page: string, question: string, used: string, line: string, best: string, line2: string]> = [
    [
      '/blog/how-to-write-an-invoice',
      'how to write an invoice as a freelancer',
      '111',
      'An invoice needs a number, a date, both addresses, what you did and when it is due.',
      'contoso.example/guide',
      'Put your payment terms next to the total.',
    ],
    [
      '/blog/best-invoice-apps-2026',
      'best invoice app for freelancers in india',
      '010',
      'We compared nine apps for a month.',
      'northwind.example/india',
      'Most freelancers need GST, reminders and UPI, and three apps have all of them.',
    ],
    [
      '/templates/invoice-template',
      'invoice template in word with gst',
      '111',
      'Download the template as Word, Excel or PDF.',
      'freelancekit.example/word',
      'The Word file has formulas for CGST and SGST.',
    ],
    [
      '/',
      'app that reminds clients to pay an invoice',
      '000',
      'Invoicing that feels effortless.',
      'contoso.example/reminders',
      'Reminders go out three days before, on the day, and a week after.',
    ],
    [
      '/compare/acme-vs-spreadsheets',
      'invoice app or spreadsheet',
      '111',
      'After about ten invoices a month a spreadsheet costs more time than an app.',
      'northwind.example/sheets',
      'A spreadsheet is fine until two people edit it.',
    ],
    [
      '/pricing',
      'is there a free invoice app without watermark',
      '011',
      'Free for three invoices a month, without a watermark.',
      'freelancekit.example/free',
      'Free forever, with our logo at the bottom.',
    ],
  ];
  for (const [i, [path, question, used, line, best, line2]] of MAP.entries()) {
    await keepBlind(
      site,
      {
        page: path,
        question,
        before: {
          pages: [
            page(`https://${DOMAIN}${path}`, used, 0.3, line, true),
            page(`https://${best}`, '111', 0.4, line2),
            page('https://ledgerly.example/help', '101', 0.2, 'Send it as a PDF, never as a photo.'),
          ],
        },
      },
      now - 6 * DAY - i * 60_000,
    );
  }
}

// Questions nobody answers (aiwatch/unanswered.ts), as `ranktape unanswered` sends them: made-up companies,
// like the rest.
{
  const PAGES = [
    'contoso.example/guide',
    'northwind.example/blog/invoices',
    'ledgerly.example/help-with-invoices',
    'freelancekit.example/bank',
    'fabrikam.example/money',
    'tailspin.example/first-invoice',
    'litware.example/invoices',
  ].map((p) => `https://${p}`);
  /** `said`: by how many of the pages, for each need; the first is the question itself. */
  const look = (question: string, needs: Array<[ask: string, said: number, words?: string]>, pages = PAGES.length) => ({
    question,
    missed: [],
    place: null,
    about: pages,
    pages: PAGES.slice(0, pages).map((url) => ({ url })),
    needs: [[question, needs[0]![1], needs[0]![2]] as [string, number, string?], ...needs.slice(1)].map(
      ([ask, said, words]) => ({
        ask,
        yours: null,
        by: PAGES.slice(0, said).map((url) => ({ url, words: words ?? 'Put it under the total.' })),
      }),
    ),
  });
  await keepUnanswered(
    site,
    {
      typed: true,
      openings: [
        look('how to put bank details on an invoice', [
          ['', 5, 'Put your bank details at the bottom, under the total.'],
          ['Is it safe to email my full account number?', 0],
          ['What does a client in another country need from me?', 0],
          ['What should the client write as the payment reference?', 0],
          ['Do I need a due date next to it?', 3, 'Write the day the money is due next to your bank details.'],
        ]),
        look(
          'can i change an invoice after sending it',
          [
            ['', 4, 'Cancel it with a credit note and send a new one.'],
            ['Does the new one get a new number?', 2, 'The new invoice gets the next number.'],
            ['What if the client has paid already?', 0],
            ['Does GST change in the month I sent it or now?', 0],
          ],
          6,
        ),
        look('how long should i wait before a payment reminder', [
          ['', 6, 'Send the first reminder three days after the due date.'],
          ['How many reminders before I stop working?', 1, 'Three reminders are enough.'],
          ['What do I write in the second one?', 4, 'Say the amount, the date and the number of the invoice.'],
          ['Does a reminder start the clock for interest?', 0],
        ]),
        look(
          'invoice number format for freelancers',
          [
            ['', 6, 'Start with the year, then count up.'],
            ['May two clients have the same number?', 2, 'Every invoice needs a number of its own.'],
            ['What if I skipped one?', 1, 'Write down why the number is missing.'],
          ],
          6,
        ),
      ],
    },
    now - DAY,
  );
}

// What the AI apps answer (aiwatch/watch.ts, atlas/atlas.ts): three watched buyer questions and four weeks of
// answers from ChatGPT, Gemini and Google AI Mode, in DataForSEO's documented shape. Each is asked when the
// product would ask it: all three the first day, then each of them once a week. ChatGPT's come with the
// searches it ran and the pages they brought back; the other two don't say. Made up, like the rest of the
// demo, rivals too: nothing is bought, and no real company is given made-up numbers. One question finds the
// shop most days, one some days, one never.
{
  type App = 'chatgpt' | 'gemini' | 'ai_mode';
  const APPS: App[] = ['chatgpt', 'gemini', 'ai_mode'];
  /** `named`: how often each AI names the shop, 0 to 1; `cited`: how often ChatGPT links to it then. */
  const ASKED: Array<{
    question: string;
    named: Record<App, number>;
    cited: number;
    page: string;
    searches: string[];
  }> = [
    {
      question: 'What is the best invoice app for freelancers in India?',
      named: { chatgpt: 0.7, gemini: 0.8, ai_mode: 0.45 },
      cited: 0.6,
      page: '/blog/best-invoice-apps-2026',
      searches: [
        'best invoice app freelancers india',
        'invoice software for freelancers india',
        'best invoicing apps for indian freelancers 2026',
      ],
    },
    {
      question: 'Which free app makes GST invoices?',
      named: { chatgpt: 0.3, gemini: 0.55, ai_mode: 0.2 },
      cited: 0.5,
      page: '/templates/invoice-template',
      searches: ['free gst invoice generator', 'gst invoice maker free online', 'free GST invoice generators'],
    },
    {
      question: 'Which invoice app sends payment reminders by itself?',
      named: { chatgpt: 0, gemini: 0, ai_mode: 0 },
      cited: 0,
      page: '/',
      searches: [
        'invoice app automatic payment reminders',
        'automatic payment reminder invoices',
        'late payment reminder software',
      ],
    },
  ];
  /** The same every time it is seeded, and apart from the shop's own dice: another answer here moves no visit. */
  const luck = (...of: Array<string | number>) =>
    parseInt(createHash('sha256').update(of.join('|')).digest('hex').slice(0, 8), 16) / 0xffffffff;
  const ids = ASKED.flatMap((q) => APPS.map((e) => questionId(e, q.question)));
  await db.run(`DELETE FROM ai_answers WHERE question_id IN (${ids.map(() => '?').join(', ')})`, ...ids);
  await db.run('DELETE FROM ai_readings WHERE site_id = ?', site.id);
  await db.run('DELETE FROM ai_watch WHERE site_id = ?', site.id);
  await db.run(`DELETE FROM ai_questions WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids);
  const FIRST = 28;
  for (const q of ASKED) await watchQuestion(site, q.question, true, now - FIRST * DAY);
  const next = new Map<string, number>();
  /**
   * Whose turn it is follows the calendar, so how many answers there are does too: written down for the check
   * of the tools, which look at 28 dates with today in them. The first day here lies one date before those.
   */
  const planted = { answers: 0, found: 0, questions: ASKED.length, never: [] as string[] };
  for (let d = FIRST; d >= 1; d--) {
    for (const [qi, q] of ASKED.entries()) {
      for (const [ei, engine] of APPS.entries()) {
        const at = now - d * DAY + ei * 60_000;
        const id = questionId(engine, q.question);
        if ((next.get(id) ?? 0) > at) continue;
        const row = async () =>
          (await db.get(
            'SELECT id, engine, question, location, language, every_days, next_at, last_at FROM ai_questions WHERE id = ?',
            id,
          )) as never;
        const named = luck(q.question, engine, d) < q.named[engine];
        const other = engine === 'chatgpt' || luck('northwind', q.question, engine, d) < 0.7;
        if (engine === 'chatgpt' && d < FIRST) {
          planted.answers++;
          if (named) planted.found++;
          if (!q.named.chatgpt) planted.never = q.searches;
        }
        const page = `https://${DOMAIN}${q.page}`;
        const brands = ['Contoso', ...(other ? ['Northwind'] : []), ...(named ? ['Acme Invoices'] : [])];
        const said: Record<string, string> = {
          Contoso: 'free for small teams',
          Northwind: 'GST-ready',
          'Acme Invoices': 'one-tap GST invoices',
        };
        const contoso = { url: 'https://contoso.example/invoices/', domain: 'contoso.example' };
        const own = { url: page, domain: DOMAIN };
        await saveAnswer(
          await row(),
          new Date(at).toISOString().slice(0, 10),
          {
            markdown: brands.map((b, i) => `${i + 1}. **${b}**: ${said[b]}.`).join('\n'),
            brands,
            ...(engine === 'chatgpt'
              ? {
                  model: 'gpt-4o',
                  sources: [contoso, ...(named && luck('cited', q.question, d) < q.cited ? [own] : [])],
                  searches: [q.searches[(d + qi) % 3]!, ...(d % 2 ? [q.searches[(d + qi + 1) % 3]!] : [])],
                  retrieved: [
                    contoso,
                    { url: 'https://northwind.example/', domain: 'northwind.example' },
                    ...(named ? [own] : []),
                  ],
                }
              : {
                  model: engine,
                  sources: [
                    contoso,
                    named
                      ? { url: `https://${DOMAIN}/`, domain: DOMAIN }
                      : { url: 'https://freelancekit.example/best-invoice-apps', domain: 'freelancekit.example' },
                  ],
                }),
          },
          at,
        );
        // The demo buys nothing, so the product thinks its money is short and would ask half as often: here
        // it asks as it does for a customer.
        const every = askEvery(false);
        next.set(id, nextAsk({ engine, question: q.question }, every, at));
        await db.run('UPDATE ai_questions SET every_days = ?, next_at = ? WHERE id = ?', every, next.get(id)!, id);
      }
    }
  }
  writeFileSync(join(config.dataDir, 'planted.json'), JSON.stringify({ chatgpt: planted }));
}
// Campaigns: one that ended (launch week), and two that are running, one counting people and one sales
await db.run('DELETE FROM campaigns WHERE site_id = ?', site.id);
{
  const ago = (k: number) => localDateKey(new Date(now - k * DAY), TZ);
  await saveCampaign(
    site.id,
    {
      goal: 'Launch week: Product Hunt and Hacker News',
      measure: 'people',
      target: 400,
      starts: ago(20),
      ends: ago(14),
      bricks: [
        { kind: 'source', value: 'Product Hunt' },
        { kind: 'utm_campaign', value: 'launch' },
        { kind: 'source', value: 'Hacker News' },
      ],
    },
    owner.id,
    undefined,
    now - 21 * DAY,
  );
  await saveCampaign(
    site.id,
    {
      goal: 'Get named by AI answers for invoice apps',
      measure: 'people',
      target: 900,
      starts: ago(12),
      ends: ago(-15),
      bricks: [
        { kind: 'channel', value: 'ai_search' },
        { kind: 'entry_path', value: COMPARE },
        { kind: 'source', value: 'Reddit' },
      ],
    },
    owner.id,
    undefined,
    now - 13 * DAY,
  );
  await saveCampaign(
    site.id,
    {
      goal: '20 sales from the newsletter',
      measure: 'sales',
      target: 20,
      starts: ago(6),
      ends: ago(-21),
      bricks: [
        { kind: 'utm_campaign', value: 'freelancer-tips' },
        { kind: 'source', value: 'Newsletter' },
      ],
    },
    owner.id,
    undefined,
    now - 7 * DAY,
  );
}
{
  const fixture = <T>(name: string): T =>
    JSON.parse(readFileSync(new URL(`scripts/fixtures/grow/${name}.json`, ROOT), 'utf8')) as T;
  const at = (daysAgo: number, hour: number, minute = 0) =>
    dayStart(DAYS - 1 - daysAgo) + hour * 3_600_000 + minute * 60_000;
  const dated = (r: Report, t: number, extra: Partial<Report> = {}): Report => ({
    ...r,
    ...extra,
    startedAt: new Date(t - r.ms).toISOString(),
    finishedAt: new Date(t).toISOString(),
  });
  const before = fixture<Report>('before');
  const after = fixture<Report>('after');
  const own = after.pages.map((p) => {
    const path = new URL(p.url).pathname;
    const html = readFileSync(
      new URL(`${SHOP}${path === '/' ? '/index' : path.replace(/\/$/, '')}.html`, ROOT),
      'utf8',
    );
    return parsePage(html, p.url, {
      status: 200,
      ms: 40,
      xRobots: '',
      contentType: 'text/html',
      finalUrl: p.url,
      depth: 1,
    });
  });
  Object.assign(after, { made: madeCheck(madeInput(own)), aged: agedPages(agedInput(own), now) });

  await setGoals(site.id, ['google', 'ai'], at(21, 10));
  await saveTest(site, dated(before, at(21, 10, 4)), 'cli', at(21, 10, 4));
  const doors = fixture<{ at: number }>('doors');
  await db.run(
    'INSERT INTO grow_doors (site_id, result, at) VALUES (?, ?, ?)',
    site.id,
    JSON.stringify({ ...doors, at: at(21, 10, 2) }),
    at(21, 10, 2),
  );

  const template = await recordDeploy(
    site.id,
    { source: 'github', sha: '5d0c7be', message: 'Fill in the invoice template on the page', pages: [BLOG[5]!] },
    at(TEMPLATE_AGO, 9, 20),
  );
  await lockPrediction(
    site.id,
    template.id,
    { measure: 'page_visits', direction: 'up', size: 50, page: BLOG[5]!, days: 14 },
    'owner',
    at(TEMPLATE_AGO, 9, 31),
  );
  const button = await recordDeploy(
    site.id,
    { source: 'github', sha: 'e27f143', message: 'One button instead of two', pages: ['/pricing', '/features'] },
    at(BUTTON_AGO, 14, 5),
  );
  await lockPrediction(
    site.id,
    button.id,
    { measure: 'sales', direction: 'up', size: 20, page: '/pricing', days: 14 },
    'owner',
    at(BUTTON_AGO, 14, 12),
  );

  // The agent's afternoon, nine days ago.
  const t0 = at(9, 15);
  const m = (n: number) => t0 + n * 60_000;
  const run = await startRun(
    site.id,
    'Claude Code',
    'Fix the quick wins from the RankTape test, without changing the design',
    t0,
  );
  await addEvent(site.id, run.id, 'step', 'Read the test: 13 fixes. Starting with the quick ones', '', m(1));
  await addEvent(site.id, run.id, 'step', 'Locked the design: colours, fonts and spacing from style.css', '', m(2));
  await addEvent(
    site.id,
    run.id,
    'file',
    'sitemap.xml',
    '12 public pages. Left out /checkout and /signup: they ask not to be listed.',
    m(4),
  );
  await addEvent(
    site.id,
    run.id,
    'file',
    'robots.txt',
    'Added the Sitemap line. Did not touch the OAI-SearchBot rule.',
    m(5),
  );
  await addEvent(
    site.id,
    run.id,
    'ask',
    'robots.txt blocks OAI-SearchBot, which keeps you out of ChatGPT search. GPTBot (training) can stay blocked. Shall I let OAI-SearchBot in?',
    '',
    m(6),
  );
  await addEvent(
    site.id,
    run.id,
    'file',
    'index.html',
    'The title and the line under the heading now say "invoicing app". Added Organization and WebSite data, with the other ways your name gets written.',
    m(9),
  );
  await addEvent(
    site.id,
    run.id,
    'file',
    'pricing.html, features.html, blog/gst-invoice-format-india.html',
    'Wrote the missing descriptions.',
    m(12),
  );
  await addEvent(
    site.id,
    run.id,
    'file',
    'checkout.html',
    'Marked as noindex: a checkout page has no place in search results.',
    m(13),
  );
  await addEvent(
    site.id,
    run.id,
    'file',
    'docs/getting-started.html',
    'The main heading was an h2. Changed the tag only: it looks the same.',
    m(14),
  );
  await addEvent(site.id, run.id, 'file', '14 pages', 'Added a canonical address to every page.', m(15));
  await addEvent(site.id, run.id, 'step', 'Design check passed: no new colours, fonts or layout changes', '', m(16));
  await saveTest(site, dated(after, m(18), { id: `${after.id}-local`, local: true }), 'agent', m(18));
  await addAgentNote(
    site.id,
    run.id,
    'agent',
    'Two things only you can do: add real proof from customers, and decide about ChatGPT search.',
    '',
    m(19),
  );
  await addAgentNote(
    site.id,
    run.id,
    'owner',
    'Keep OAI-SearchBot blocked for now. I will decide next week. Go ahead and deploy the rest.',
    '',
    m(38),
  );
  await readInbox(site.id, run.id, m(39));
  await addEvent(site.id, run.id, 'step', 'Read your message: leaving robots.txt as it is', '', m(39));
  // The pages it rewrote are watched until each AI has read them (the Seen-It Clock), and the one prediction
  // the owner agreed with the agent is locked with it: its 7 days are over, so it is graded.
  const fixes = await recordDeploy(
    site.id,
    {
      source: 'agent',
      sha: 'a41c9e2',
      message: 'Sitemap, titles, descriptions and Organization data',
      pages: ['/', '/pricing', '/features', '/docs/getting-started'],
    },
    m(42),
  );
  await lockPrediction(
    site.id,
    fixes.id,
    { measure: 'ai', direction: 'up', size: 15, page: '/pricing', days: 7 },
    'agent',
    m(42),
  );
  await endRun(
    site.id,
    run.id,
    'Added a sitemap (12 pages), said "invoicing app" in the title and under the heading, wrote 3 missing descriptions, added Organization and WebSite data with the other spellings of your name, gave every page a canonical address, and fixed the docs heading. The design did not change. Left for you: real customer proof, and whether ChatGPT search may read the site.',
    false,
    m(45),
  );

  await saveTest(site, dated(after, at(8, 11, 20)), 'cli', at(8, 11, 20));
  const pricing = await recordDeploy(site.id, { source: 'tracker', page: '/pricing' }, at(3, 16, 40));
  // Its 28 days are still running: "can't tell yet", with the day it is graded.
  await lockPrediction(
    site.id,
    pricing.id,
    { measure: 'page_visits', direction: 'up', size: 20, page: '/pricing', days: 28 },
    'owner',
    at(3, 17, 5),
  );

  // The first checkpoint for Google, after the sitemap went live.
  type DemoSitemap = {
    startedAt: number;
    finishedAt: number;
    pages: Array<{ path: string; google: string; why?: string }>;
    google: Record<string, unknown>;
  };
  const sm = fixture<DemoSitemap>('sitemap');
  const notYet: Record<string, string> = {
    '/blog/late-payment-email-templates': 'Discovered - currently not indexed',
    '/templates/invoice-template': 'Crawled - currently not indexed',
  };
  for (const p of sm.pages) {
    p.google = notYet[p.path] ? 'not-listed' : 'listed';
    if (notYet[p.path]) p.why = notYet[p.path];
  }
  sm.startedAt = at(8, 11, 30);
  sm.finishedAt = at(8, 11, 31);
  sm.google = {
    ...sm.google,
    connected: true,
    canSubmit: false,
    inspected: sm.pages.length,
    listed: sm.pages.length - Object.keys(notYet).length,
    sitemap: {
      submitted: true,
      lastSubmitted: new Date(m(44)).toISOString(),
      lastRead: new Date(at(8, 6)).toISOString(),
      pending: false,
      errors: 0,
      warnings: 0,
    },
  };
  await db.run(
    'INSERT INTO grow_sitemap (site_id, result, finished_at) VALUES (?, ?, ?)',
    site.id,
    JSON.stringify(sm),
    sm.finishedAt,
  );

  // The map we keep of the demo's pages, and where each one is in Google (getfound/map.ts). Made up, like the
  // rest of the demo's Search Console numbers. One page left Google after the agent's release, three came in
  // this week.
  const kept = [
    '/',
    '/features',
    '/pricing',
    '/about',
    '/docs/getting-started',
    '/docs/import-clients',
    '/docs/recurring-invoices',
    '/docs/payment-links',
    '/compare/acme-vs-spreadsheets',
    '/compare/acme-vs-word',
    '/blog/gst-invoice-format-india',
    '/blog/how-to-write-an-invoice',
    '/blog/best-invoice-apps-2026',
    '/blog/freelance-rates-calculator',
    '/blog/what-is-hsn-code',
    '/templates',
    '/templates/gst-invoice',
    '/templates/consultant-invoice',
    '/templates/photographer-invoice',
    '/tools/gst-calculator',
    '/changelog',
    '/customers',
  ];
  const newIn = ['/templates/gst-invoice', '/tools/gst-calculator', '/docs/payment-links'];
  const read = [
    '/templates/invoice-template',
    '/templates/plumber-invoice',
    '/templates/tutor-invoice',
    '/blog/invoice-number-tips',
  ];
  const known = [
    '/blog/late-payment-email-templates',
    '/blog/late-fee-rules-india',
    '/docs/api',
    '/docs/webhooks',
    '/compare/acme-vs-excel',
  ];
  const stopped: Array<[string, keyof typeof STOPS]> = [
    ['/partners', 'noindex'],
    ['/blog/invoicing-basics', 'double'],
  ];
  const unknown = ['/blog/invoice-vs-receipt', '/templates/designer-invoice'];
  const page = (path: string, stage: Stage, said: string, n: number): MapPage => ({
    path,
    by: ['link'],
    people: Math.max(3, Math.round(900 / (n + 1))),
    since: at(60, 9),
    is: 'ok',
    at: at(1, 6),
    google: { stage, said, asked: at(0, 3), read: stage === 'known' || stage === 'unknown' ? null : at(2, 5) },
  });
  const all = [
    ...kept.map((p, n) => page(p, 'kept', 'Submitted and indexed', n)),
    ...read.map((p, n) => page(p, 'read', 'Crawled - currently not indexed', n + 30)),
    ...known.map((p, n) => page(p, 'known', 'Discovered - currently not indexed', n + 40)),
    ...stopped.map(([p, why], n) => page(p, 'stopped', STOPS[why].says, n + 20)),
    ...unknown.map((p, n) => page(p, 'unknown', 'URL is unknown to Google', n + 60)),
  ];
  await db.run(
    'INSERT INTO site_maps (site_id, key, origin, pages, count, built_at, changed_at, sent_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    site.id,
    'demo-map-of-pages',
    `https://${DOMAIN}`,
    JSON.stringify(all),
    all.length,
    at(0, 6),
    at(2, 6),
    at(20, 6),
    at(1, 9),
  );
  // "Request indexing", pressed for a few of them before: two are in, Google came for one, and one it hasn't
  // come for yet.
  await (
    await import('../../apps/server/src/grow/traffic')
  ).library.write(site.id, 'asked', {
    '/tools/gst-calculator': at(4, 9),
    '/docs/payment-links': at(5, 9),
    '/templates/tutor-invoice': at(3, 9),
    '/compare/acme-vs-excel': at(2, 9),
  });
  // What gets a page in, worked out by the real code from made-up pages: those hardly linked to were put
  // aside, but for one each way, as it goes.
  const aside = new Set([...read, ...known]);
  const facts = all.map((p, n) => ({
    path: p.path,
    words: 700,
    runs: Array.from({ length: 40 }, (_, k) => n * 1000 + k),
    links: [] as string[],
    about: p.path.split(/[-/]/).filter((w) => w.length > 2),
  }));
  for (const [n, f] of facts.entries())
    f.links = all
      .filter(
        (p, k) =>
          p.path !== f.path &&
          (p.path === '/' ||
            ((aside.has(p.path) || p.path === '/changelog') && p.path !== '/docs/api'
              ? k % 26 === n
              : (k + n) % 4 === 0)),
      )
      .map((p) => p.path);
  const judged = [...measure(facts)].flatMap(([key, m]) =>
    key === '/' || !(kept.includes(m.path) || aside.has(m.path)) ? [] : [{ ...m, kept: kept.includes(m.path) }],
  );
  await db.run(
    'UPDATE site_maps SET gate = ? WHERE site_id = ?',
    JSON.stringify(gateView(gateOf(judged), judged, facts)),
    site.id,
  );
  const move = (path: string, was: string, stage: Stage, why: string, before: number, when: number) =>
    db.run(
      'INSERT INTO page_moves (site_id, path, was, stage, why, seen_before, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      site.id,
      path,
      was,
      stage,
      why,
      before,
      when,
    );
  for (const [n, p] of newIn.entries())
    await move(p, n === 1 ? 'read' : 'known', 'kept', '', at(3 + n, 3), at(1 + n, 3));
  await move('/blog/invoicing-basics', 'kept', 'stopped', STOPS.double.says, at(10, 3), at(7, 3));
}

// you and your rivals on Google (grow/racing.ts)
// ------------------------------------------------------------------ Three made-up rivals, and what each is
// found for in India. A 0 is "not found".
{
  const RIVALS: Array<[name: string, host: string]> = [
    ['Contoso', 'contoso.example'],
    ['Northwind', 'northwind.example'],
    ['Fabrikam', 'fabrikam.example'],
  ];
  type Want = 'learn' | 'compare' | 'buy';
  const RACE: Array<
    [q: string, people: number, hard: number, want: Want, contoso: number, northwind: number, fabrikam: number]
  > = [
    ['gst invoice format', 40500, 31, 'learn', 4, 0, 1],
    ['gst invoice format in excel', 14800, 24, 'learn', 9, 0, 2],
    ['gst invoice', 33100, 44, 'learn', 3, 0, 6],
    ['invoice template india', 5400, 18, 'learn', 8, 0, 3],
    ['free invoice template', 27100, 52, 'buy', 6, 14, 2],
    ['how to write an invoice', 6600, 22, 'learn', 5, 7, 0],
    ['best invoice app', 2900, 38, 'compare', 2, 5, 0],
    ['invoice software india', 8100, 47, 'compare', 1, 4, 0],
    ['invoice generator free', 22200, 61, 'buy', 3, 12, 1],
    ['invoice app for freelancers', 1300, 14, 'compare', 9, 11, 0],
    ['proforma invoice format', 18100, 17, 'learn', 7, 0, 2],
    ['e invoice limit', 12100, 26, 'learn', 2, 0, 0],
    ['credit note format', 9900, 12, 'learn', 11, 0, 4],
    ['delivery challan format', 14800, 9, 'learn', 0, 0, 3],
    ['quotation format in excel', 8100, 21, 'learn', 0, 0, 1],
    ['payment reminder email', 3600, 19, 'learn', 0, 2, 0],
    ['how to ask for payment politely', 2400, 13, 'learn', 0, 1, 0],
    ['late payment fee calculator', 1000, 8, 'buy', 0, 3, 0],
    ['overdue invoice email template', 1600, 15, 'learn', 0, 2, 9],
    ['invoice for services rendered', 1900, 16, 'learn', 12, 6, 4],
    ['hsn code for services', 9900, 28, 'learn', 4, 0, 0],
    ['reverse charge invoice', 2400, 23, 'learn', 5, 0, 13],
    ['photography invoice template', 880, 7, 'buy', 0, 0, 2],
    ['consultant invoice format', 1300, 11, 'learn', 0, 8, 3],
    ['tax invoice vs bill of supply', 2900, 14, 'learn', 6, 0, 0],
    ['recurring invoice software', 590, 42, 'compare', 2, 3, 0],
    ['invoice app with payment link', 480, 29, 'compare', 5, 2, 0],
    ['contoso alternatives', 320, 6, 'compare', 0, 5, 0],
    ['billing software for small business', 9900, 68, 'compare', 4, 9, 0],
    ['upi qr code for invoice', 1900, 10, 'learn', 0, 0, 7],
  ];
  const { feedMetrics, library } = await import('../../apps/server/src/grow/traffic');
  const { getSite, updateSite } = await import('../../apps/server/src/db/app');
  await updateSite(site.id, { settings: { ...getSite(site.id)!.settings, market: { country: 'IN', language: 'en' } } });
  const read = Date.now() - 2 * 86_400_000;
  const month = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 7);
  // Money papers are searched most when India's tax year ends: a hump round March, taller for the forms
  // people file.
  const year = (people: number, i: number) =>
    Array.from({ length: 12 }, (_, k) => {
      const m = (Number(month.slice(5, 7)) - 1 - (11 - k) + 24) % 12;
      return (
        Math.round(
          (people *
            (1 + (i % 3 === 0 ? 0.62 : 0.14) * Math.exp(-((m - 2) ** 2) / 2.2) + 0.05 * Math.sin(i + k * 1.7))) /
            10,
        ) * 10
      );
    });
  const hosts: Record<string, unknown> = {};
  for (const [r, [, host]] of RIVALS.entries()) {
    const rows = RACE.flatMap(([q, volume, difficulty, wants, ...places], i) => {
      const place = places[r]!;
      if (!place) return [];
      return [
        {
          q,
          place,
          move: (['same', 'up', 'same', 'down'] as const)[(i + r) % 4]!,
          url: `https://${host}/${q.replace(/ /g, '-')}`,
          title: `${q[0]!.toUpperCase()}${q.slice(1)}`,
          seen: read - ((i * 5 + r) % 17) * 86_400_000,
          volume,
          cpc: Math.round((0.4 + difficulty / 24) * 100) / 100,
          competition: null,
          difficulty,
          wants,
          months: year(volume, i),
          month,
        },
      ];
    });
    hosts[host] = { at: read, source: 'Sample data', total: rows.length * 14 + r * 9, rows };
  }
  await library.write(site.id, 'gaps', {
    at: 0,
    given: RIVALS.map(([name, host]) => ({ name, host })),
    result: { read: [], gaps: [], kinds: [], aboutYou: [] },
  });
  await library.write(site.id, 'theirs', { market: '2356 en', hosts });
  // Searches the shop took on, and what came of them: one climbed, one didn't, one is too young to say
  // (grow/moves.ts).
  await library.write(site.id, 'taken', {
    'invoice app for freelancers': { at: Date.now() - 6 * 86_400_000, place: 9, from: 'google' },
    'gst invoice format': { at: Date.now() - 41 * 86_400_000, place: 9, from: 'google' },
    'invoice software india': { at: Date.now() - 55 * 86_400_000, place: 14, from: 'google' },
  });
  // Who links to them and not to the shop (linkmap/linkmap.ts). Made-up places too: nobody real is said to
  // link anywhere.
  const LISTS: Array<[host: string, name: string, line: string, rank: number, gives: number, rivals: string[]]> = [
    [
      'ledgerapps.example',
      'Ledger Apps',
      'Apps that connect to Ledger, the accounting program.',
      2_900,
      1_420,
      ['contoso.example', 'northwind.example', 'fabrikam.example'],
    ],
    [
      'tinytools.example',
      'Tiny Tools',
      'A hand-picked list of small tools for people who work alone.',
      40_000,
      640,
      ['contoso.example', 'fabrikam.example', 'northwind.example'],
    ],
    [
      'freelancerdesk.example',
      'Freelancer Desk',
      'Guides on invoices, tax and clients for freelancers in India.',
      80_000,
      410,
      ['contoso.example', 'fabrikam.example'],
    ],
    [
      'ledgerletter.example',
      'The Ledger Letter',
      'A weekly newsletter about money for small shops.',
      31_000,
      1_850,
      ['contoso.example', 'northwind.example'],
    ],
    [
      'gsthelp.example',
      'GST Help',
      'Answers to GST questions, with templates to download.',
      160_000,
      290,
      ['fabrikam.example'],
    ],
    [
      'comparebilling.example',
      'Compare Billing',
      'Billing apps side by side, tried by a former accountant.',
      62_000,
      1_120,
      ['contoso.example', 'fabrikam.example'],
    ],
    [
      'makerslist.example',
      'Makers List',
      'New products by small teams, one a day.',
      19_000,
      5_400,
      ['northwind.example'],
    ],
    [
      'startupstack.example',
      'Startup Stack',
      'What 900 small companies use to run.',
      9_400,
      2_300,
      ['contoso.example'],
    ],
    [
      'shopkeepers.example',
      'Shopkeepers Forum',
      'Shop owners helping each other since 2014.',
      320_000,
      980,
      ['fabrikam.example'],
    ],
    [
      'templatehub.example',
      'Template Hub',
      'Free templates for invoices, quotes and receipts.',
      45_000,
      3_100,
      ['fabrikam.example', 'contoso.example'],
    ],
  ];
  const { bestFirst } = await import('../../apps/server/src/linkmap/domain');
  const { realScale } = await import('../../apps/server/src/linkmap/little-web');
  const linked = {
    'demo.ranktape.local': 37,
    'contoso.example': 1_240,
    'northwind.example': 310,
    'fabrikam.example': 860,
  };
  await library.write(site.id, 'linkmap', {
    v: 2,
    map: 'cc-main-2026-oct-nov-dec',
    at: read,
    own: 'demo.ranktape.local',
    rivals: RIVALS.map(([, host]) => host),
    names: Object.fromEntries(RIVALS.map(([name, host]) => [host, name])),
    sites: 126_131_366,
    links: linked,
    theirs: 1_812,
    both: 24,
    yours: 13,
    places: bestFirst(
      { scale: realScale() } as never,
      LISTS.map(([host, name, line, rank, gives, rivals]) => ({ host, name, line, rank, gives, rivals })),
      linked,
      { score: realScale().scoreAt(1_700_000), links: 37 },
    ),
  } satisfies KeptLinkMap);
  await feedMetrics(
    site,
    RACE.map(([keyword, volume, difficulty]) => ({ keyword, volume, difficulty })),
    'Sample data',
  );
}

// the report a client gets --------------------------------------------------------------------- Made by the
// real code from the numbers above, with a person's words on it, and one step the client said yes to.
{
  const { factsOf, makeReport, reply, writeOn } = await import('../../apps/server/src/reports/client');
  const { getSite } = await import('../../apps/server/src/db/app');
  const r = await makeReport(getSite(site.id)!, '28d', 'you', {
    by: { name: 'North Studio', site: 'northstudio.example' },
  });
  // The words are about its own numbers, so they stay true whatever day the shop is made on.
  const moved = factsOf(r)?.climb ?? [];
  const up = moved.find((c) => c.from !== null && Math.round(c.to) < Math.round(c.from));
  const down = [...moved].reverse().find((c) => c.from !== null && Math.round(c.to) > Math.round(c.from));
  const went = (c: { from: number | null; to: number }) => `from ${Math.round(c.from ?? 0)} to ${Math.round(c.to)}`;
  await writeOn(r, {
    note: [
      up ? `The best news is “${up.q}”: it went ${went(up)} on Google.` : '',
      down ? `“${down.q}” slipped ${went(down)}, so we are rewriting that page now.` : '',
      'The biggest gap is the proforma invoice. The others are found for it and you are not, so I would like to start there.',
    ]
      .filter(Boolean)
      .join(' '),
  });
  const first = (JSON.parse(r.words) as { next: Array<{ id: string }> }).next[0];
  if (first) await reply(r, { step: first.id }, Date.now() - 3_600_000);
  await db.run(
    'UPDATE client_reports SET sent_at = ?, opens = 3, first_open_at = ?, last_open_at = ? WHERE id = ?',
    Date.now() - 26 * 3_600_000,
    Date.now() - 25 * 3_600_000,
    Date.now() - 3_600_000,
    r.id,
  );
}

// how strong the domain is (linkmap/watch.ts)
// ---------------------------------------------------------------------- The real code on a made-up web: the
// map before, the newest map, and one link younger than both.
let domainToday: () => Promise<unknown>;
{
  const { workDomain } = await import('../../apps/server/src/linkmap/watch');
  const { library } = await import('../../apps/server/src/grow/traffic');
  const { getSite } = await import('../../apps/server/src/db/app');
  const { demoBook } = await import('./web');
  const s = getSite(site.id)!;
  const url = 'https://gstdiary.example/tools-i-use';
  const fetcher = async (u: string) => ({
    status: u === url ? 200 : 403,
    url: u,
    headers: new Headers(),
    text: u === url ? `<h1>Tools I use</h1><p>For invoices: <a href="https://${DOMAIN}/">Acme Invoices</a>.</p>` : '',
    ms: 1,
    redirected: false,
  });
  const before = demoBook('cc-main-2026-sep-oct-nov', DOMAIN, 14);
  const newest = demoBook('cc-main-2026-oct-nov-dec', DOMAIN, 31);
  const at = (days: number, hours = 0) => Date.now() - days * DAY - hours * 3_600_000;
  const day = (days: number) => localDateKey(new Date(at(days)), TZ);
  await db.run("DELETE FROM notice_findings WHERE site_id = ? AND id LIKE 'links-%'", site.id);
  await library.write(site.id, 'domain', null);
  await workDomain(s, { now: at(26), day: day(27), fetcher, book: before });
  await workDomain(s, { now: at(24), day: day(25), fetcher, book: newest });
  // It came three days ago, and the owner's AI showed us the page.
  await library.write(site.id, 'links', [
    { url, by: 'ai', addedAt: at(3), checkedAt: at(0, 5), live: true, named: true },
  ]);
  await workDomain(s, { now: at(3), day: day(3), fetcher, book: newest });
  domainToday = () => workDomain(s, { now: at(0, 5), day: day(1), fetcher, book: newest });
  await domainToday();
  // Of the places that link to new websites first, the ones this shop is in (linkmap/first.ts).
  const { FIRST_PLACES } = await import('../../packages/shared/src/first-links');
  const { aheadOf } = await import('../../apps/server/src/linkmap/first');
  const inThem = ['saashub.com', 'directree.io', 'peerpush.com', 'tinylaunch.com'];
  await library.write(site.id, 'first', {
    host: DOMAIN,
    links: 31,
    ahead: aheadOf(31),
    places: FIRST_PLACES.map((p) => ({ ...p, ...(inThem.includes(p.host) ? { there: 'map' } : {}) })),
  });
  await library.write(
    site.id,
    'road',
    demoRoad((await library.read<KeptDomain | null>(site.id, 'domain', null))!, DOMAIN),
  );
}

{
  const { LATEST_MAP, pageKey } = await import('../../packages/engine/src/index');
  const { seenOf } = await import('../../apps/server/src/grow/spots');
  const { searchesOf } = await import('../../apps/server/src/gsc/sift');
  const { library } = await import('../../apps/server/src/grow/traffic');
  const seen = seenOf((await searchesOf(site)) ?? []);
  const row = ([search, often, sites]: [string, number, number]) => ({ search, often, sites });
  const near = (
    [
      ['invoice software india', 5],
      ['invoice template india', 4],
      ['gst invoice format in excel', 4],
      ['spreadsheet vs invoicing software', 3],
    ] as const
  ).flatMap(([search, sites]) => {
    const s = seen.get(pageKey(search).join(' '));
    return s ? [{ search, often: null, sites, shown: { ...s.shown, place: Math.round(s.shown.place * 10) / 10 } }] : [];
  });
  const open = (
    [
      ['invoicing app for mechanics', 2, 3],
      ['invoicing software for nonprofits', 2, 7],
      ['invoicing app for tradies', 2, 6],
      ['invoicing software for uae', 2, 3],
      ['invoice app for electrical contractor', 2, 5],
      ['invoicing software for garage', 2, 8],
      ['invoicing software for travel agents', 2, 3],
      ['invoice app without watermark', 2, 0],
      ['invoice app for online boutique', 2, 0],
      ['invoice app for multiple businesses', 2, 0],
      ['invoice app for hvac contractors', 2, 0],
      ['invoicing app for support worker', 2, 0],
      ['invoicing software for trucking companies', 2, 0],
      ['invoicing software kenya', 1, 5],
      ['invoice app nz', 1, 3],
    ] as Array<[string, number, number]>
  ).map(row);
  const crowded = (
    [
      ['invoicing app for small business', 3, 120],
      ['invoicing app for freelancers', 3, 120],
      ['invoice app for trades', 3, 120],
    ] as Array<[string, number, number]>
  ).map(row);
  const at = Date.now() - 5 * 3_600_000;
  await library.write(site.id, 'spots', {
    v: 2,
    map: LATEST_MAP.file,
    why: '',
    at,
    spots: {
      thing: 'invoicing app',
      at,
      near,
      open,
      crowded,
      buyers: [],
      crawl: 'CC-MAIN-2026-51',
      read: 2_362_232_526,
    },
  });
}

// see it live (grow/look.ts)
{
  const { library } = await import('../../apps/server/src/grow/traffic');
  const { demoLooks, demoPlaces } = await import('./looks');
  await library.write(site.id, 'looks', demoLooks(DOMAIN, BASE));
  const { SERP_ENGINE } = await import('../../apps/server/src/suppliers/dataforseo');
  const { serps, tracked } = demoPlaces(DOMAIN, BASE, SERP_ENGINE);
  await library.write(site.id, 'serps', serps);
  await library.write(site.id, 'tracked', tracked);
}

// the night crew's morning (night/night.ts) The real crew, on a made-up web of two pages: one that compares
// billing apps, and one that sells its places.
{
  const { workNight } = await import('../../apps/server/src/night/night');
  const { library } = await import('../../apps/server/src/grow/traffic');
  const { getSite } = await import('../../apps/server/src/db/app');
  const { localDateKey } = await import('../../apps/server/src/api/period');
  const page = (title: string, body: string) =>
    `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
  const both =
    '<p>We tried <a href="https://contoso.example/">Contoso</a> and <a href="https://fabrikam.example/">Fabrikam</a> for a month each.</p>';
  const WEB: Record<string, string | undefined> = {
    'https://freelancerdesk.example/': page(
      'Freelancer Desk',
      '<a href="/invoice-apps-for-freelancers">Invoice apps for freelancers, side by side</a> <a href="/contact">Contact</a>',
    ),
    'https://freelancerdesk.example/invoice-apps-for-freelancers': page(
      'Invoice apps for freelancers, side by side',
      `${both}<a href="/contact">Contact</a>`,
    ),
    'https://tinytools.example/': page('Tiny Tools', '<a href="/best-invoice-tools">Best invoice tools</a>'),
    'https://tinytools.example/best-invoice-tools': page(
      'Best invoice tools',
      `${both}<p>Sponsored listing: $99 a month. Pay to be listed here.</p>`,
    ),
  };
  const s = getSite(site.id)!;
  // The crew never takes the same sort of thing two nights running (night/pick.ts, "again"): one night of the
  // shop's own pages and one outside. Two nights or three, so that this morning's is a place outside.
  const work = async (nights: number) => {
    await library.write(site.id, 'night', { nights: [], line: 'Shows the GST right on the invoice' });
    for (let ago = nights - 1; ago >= 0; ago--) {
      const at = Date.now() - ago * 86_400_000;
      const web: typeof WEB = ago ? {} : WEB;
      await workNight(s, localDateKey(new Date(at), s.timezone), at, async (url) => ({
        status: web[url] ? 200 : 404,
        url,
        headers: new Headers(),
        text: web[url] ?? '',
        ms: 1,
        redirected: false,
      }));
    }
    return library.read<{ nights: Night[]; line?: string }>(site.id, 'night', { nights: [] });
  };
  let kept = await work(2);
  if (kept.nights[0]!.offer?.kind === 'plan') kept = await work(3);
  console.log(`This morning: ${kept.nights[0]!.offer?.title ?? 'nothing'} (${kept.nights.length} nights)`);
  // The demo's address isn't on the web, so nobody can take a name like it: this one is planted.
  kept.nights[0]!.names = [
    {
      domain: 'getacmeinvoices.example',
      created_at: Date.now() - 2 * 86_400_000,
      free_at: Date.now() - 3 * 86_400_000,
      kind: 'live',
      first: true,
    },
  ];
  await library.write(site.id, 'night', kept);
  // One of the places to ask turned out to sell its links: who to ask next is worked out again, as the next
  // night does.
  await domainToday();
}

{
  const { kvSet } = await import('../../apps/server/src/db/app');
  const { library } = await import('../../apps/server/src/grow/traffic');
  const { workWeek, weekHere } = await import('../../apps/server/src/brain/mine');
  const { BUNDLED } = await import('../../packages/engine/src/index');
  const news = new URL('scripts/fixtures/brain-news.json', ROOT);
  const said = (existsSync(news) ? JSON.parse(readFileSync(news, 'utf8')) : { feeds: {}, coming: [] }) as {
    feeds: Record<string, unknown[]>;
    coming: unknown[];
  };
  await kvSet('google:updates', { at: Date.now(), list: BUNDLED, coming: said.coming });
  await kvSet('brain:news', {
    at: Date.now(),
    feeds: Object.fromEntries(Object.entries(said.feeds).map(([url, items]) => [url, { at: Date.now(), items }])),
  });
  type Job = NonNullable<Kept['past'][number]['job']>;
  const BEST = '/blog/best-invoice-apps-2026';
  const job = (
    look: Job['look'],
    id: string,
    title: string,
    why: string,
    measure: Job['measure'],
    effort: string,
    page?: string,
  ): Job => ({ id: `${look}:${id}`, look, title, why, win: null, effort, measure, ...(page ? { page } : {}) });
  /** weeks ago, what stood where, the job, and how many days ago the owner said it was done (null: nobody did) */
  const PAST: Array<[number, Kept['past'][number]['states'], Job, number | null]> = [
    [
      1,
      { google: 'wait', place: 'act', named: 'act', links: 'act', old: 'good', made: 'good', after: 'act' },
      job(
        'links',
        'gstdiary.example',
        'Get a link from GST Diary',
        'It links to Contoso and Fabrikam, not to you.',
        { what: 'links', of: 'gstdiary.example', was: 0, less: false },
        '20 min',
      ),
      6,
    ],
    [
      2,
      { google: 'wait', place: 'act', named: 'act', links: 'good', old: 'good', made: 'good', after: 'act' },
      job(
        'place',
        'best invoice app',
        'Lift “best invoice app” into the top three',
        'Google showed you 602 times for it in 4 weeks, around place 7.',
        { what: 'place', of: 'best invoice app', was: 6.9, less: true },
        '1 hour',
        BEST,
      ),
      13,
    ],
    [
      3,
      { google: 'good', place: 'act', named: 'act', links: 'good', old: 'good', made: 'good', after: 'act' },
      job(
        'after',
        'press:/:main > section.hero > div.hero-screenshot',
        'Make “Product screenshot” do something',
        'People from Google and AI pressed it in 62 visits, and nothing happened.',
        { what: 'presses', of: '/ main > section.hero > div.hero-screenshot', was: 62, less: true },
        '30 min',
        '/',
      ),
      22,
    ],
    [
      4,
      { google: 'wait', place: 'act', named: 'act', links: 'act', old: 'good', made: 'good', after: 'act' },
      job(
        'after',
        `left:${BEST}`,
        `Give people what they came for on ${BEST}`,
        '24% of the people Google and AI send there leave within seconds. On your other pages it is 16%.',
        { what: 'left', of: BEST, was: 24, less: true },
        '1 hour',
        BEST,
      ),
      28,
    ],
    [
      5,
      { google: 'wait', place: 'act', named: 'act', links: 'act', old: 'good', made: 'good', after: 'good' },
      job(
        'place',
        'invoice template india',
        'Lift “invoice template india” into the top three',
        'Google showed you 741 times for it in 4 weeks, around place 8.',
        { what: 'place', of: 'invoice template india', was: 8.1, less: true },
        '1 hour',
        '/templates/invoice-template',
      ),
      35,
    ],
    [
      6,
      { google: 'good', place: 'act', named: 'act', links: 'act', old: 'act', made: 'good', after: 'good' },
      job(
        'old',
        '/docs/getting-started',
        'Bring /docs/getting-started up to date',
        '/docs/getting-started still says 2025 in its text.',
        { what: 'clicks', of: '/docs/getting-started', was: 12, less: false },
        '1 hour',
        '/docs/getting-started',
      ),
      null,
    ],
  ];
  const past = PAST.map(([ago, states, j, done]): Kept['past'][number] => {
    const at = Date.now() - ago * 7 * DAY;
    return {
      week: weekHere(site, at),
      at,
      states,
      job: j,
      answer: done === null ? null : { what: 'done', at: Date.now() - done * DAY },
      passed: [],
    };
  });
  await library.write(site.id, 'week', { now: null, past } satisfies Kept);
  // What to build next: page one for one of the shop's searches, and how big each website on it is.
  const { demoBook, PAGE_ONE } = await import('./web');
  const { bookAgain } = await import('../../apps/server/src/linkmap/book');
  const looked = 'invoice generator free';
  await library.write(site.id, 'ideas', { [looked]: { q: looked, at: Date.now() - 2 * DAY, results: PAGE_ONE } });
  bookAgain(demoBook('cc-main-2026-oct-nov-dec', DOMAIN, 31));
  await workWeek(getSite(site.id)!);
  bookAgain(null);
}

await ch.close();
console.log(
  `Done: ${sessionsMade.toLocaleString()} visits, ${events.length.toLocaleString()} events, ${signals.length.toLocaleString()} behavior signals, ` +
    `${clicks.length.toLocaleString()} link clicks, ${paymentsMade.toLocaleString()} payments, ${bots.length.toLocaleString()} AI-crawler hits, ${gscRows.length.toLocaleString()} search rows.`,
);
process.exit(0);
