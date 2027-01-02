/**
 * The contract between the browser tracker (rt.js) and the ingest API. Keys are short on purpose: this is
 * sent on every pageview.
 */

/**
 * pageview / engagement / event: stored. ping: "still here" heartbeat while the tab is visible (live view
 * only, never stored, never billed). identify: links this visitor to the customer's own user id
 * (ranktape.identify). clicks: a small batch of clicks, for the live page view. No text anyone typed, no
 * mouse trail, no recording. Never billed.
 */
export type HitType = 'pageview' | 'engagement' | 'event' | 'ping' | 'identify' | 'clicks';

export type SignalKind = 'rage' | 'dead' | 'hesitate' | 'copy' | 'error' | 'exit';

export interface Signal {
  /** kind of signal */
  k: SignalKind;
  /** short CSS selector of the element (or error message for errors) */
  s: string;
  /** human label: button text, image alt, or copy type (price/email/number/text) */
  l?: string;
  /** numeric value, e.g. hover duration in ms */
  v?: number;
}

export interface Engagement {
  /** visible time since last flush, ms (additive) */
  ms: number;
  /** max scroll depth so far, 0–100 */
  sc: number;
  /** rage clicks, dead clicks, hesitations, tab-aways, copies, errors (all additive) */
  rc: number;
  dc: number;
  hz: number;
  ta: number;
  cp: number;
  er: number;
  ex: number;
  /** a hand was felt: a mouse that travels, a touch, a key. Left out until then. */
  hn?: 1;
  /** web vitals (latest values) */
  lcp?: number;
  cls?: number;
  inp?: number;
  /** individual signals for element-level reports */
  sig?: Signal[];
  /** why this was sent: 0 = still on the page, 1 = tab hidden, 2 = page closing (for the live view) */
  x?: 0 | 1 | 2;
}

/**
 * One click. Where it landed on the element is kept (not just on the screen), so it can be drawn on the same
 * spot of the real page at any window size.
 */
export interface ClickHit {
  /** short CSS selector of the element */
  s: string;
  /** visible name of a link or button only. Empty for anything else, so ordinary page text is never collected. */
  l?: string;
  /** where on the element, 0-1000 from its left and top */
  ex: number;
  ey: number;
  /** where on the page, 0-1000 of the page's width and height */
  px: number;
  py: number;
  /** c = normal click (default), r = angry repeat clicks, d = looked clickable but nothing happened */
  k?: 'c' | 'r' | 'd';
  /** 1 = a link or a button */
  i?: 1;
}

export interface TrackPayload {
  /** site domain as configured in RankTape */
  s: string;
  t: HitType;
  /** event name (for t = 'event') */
  n?: string;
  /** full page URL */
  u: string;
  /** referrer URL */
  r?: string;
  /** screen width */
  w?: number;
  /** pageview id (random per page view; links engagement to its pageview) */
  pid?: string;
  /** custom properties */
  p?: Record<string, string | number | boolean>;
  /** revenue: amount (major units, e.g. 29.99) + ISO currency */
  rv?: { a: number; c: string };
  /** attribution-mode visitor id (first-party, opt-in) */
  vid?: string;
  /** engagement data (for t = 'engagement') */
  e?: Engagement;
  /**
   * the customer's own user id (for t = 'identify'), from a tracker older than the sealed identity; locked on
   * arrival
   */
  uid?: string;
  /** identify, sealed in the browser: the user's key (sha256 of their id, never the id itself) */
  uk?: string;
  /** identify: sha256 of their email, only to match a payment's email; never the email */
  eh?: string;
  /** identify: the roles read from their details, the only details kept readable */
  ro?: string[];
  /** identify: their id and details locked with the owner's key; only the owner's dashboard opens it */
  bx?: string;
  /** page title (pageviews only; used for live view labels) */
  ti?: string;
  /** in-app browser only the page itself can detect (pageviews only): 'telegram' */
  ia?: string;
  /** clicks (for t = 'clicks') */
  c?: ClickHit[];
  /** browser language, e.g. "es" (pageviews only) */
  lg?: string;
  /** a short fingerprint of the site's own script and style files, so a new deploy is noticed (pageviews only) */
  fp?: string;
  /** the exact words the link pointed at (#:~:text=), which Google's AI answers add (first pageview only) */
  tx?: string;
  /**
   * 1: the page was reloaded or brought back by the browser (a tab left open), not newly arrived at (first
   * pageview only)
   */
  nt?: number;
  /**
   * 1: a link on another website opened this page, though it hides which one (first pageview only). Only the
   * site's own server hears that from the browser (Sec-Fetch-Site); the file `ranktape reads` adds passes it
   * on in a header.
   */
  hl?: number;
  /**
   * what the page itself answered when it is "not found", "not allowed" or an error (400 and up; first
   * pageview only, where the browser says)
   */
  st?: number;
  /**
   * signs that a program drives the browser, one bit each (packages/tracker/src/posing.ts); left out when
   * there are none
   */
  h?: number;
  /** this hit's own id: a hit sent again is dropped if it arrived */
  i?: string;
  /** when the hit happened (ms), sent with a repeat: it counts at that moment, not when it finally arrived */
  at?: number;
  /** how many times it was sent before: only a repeat has it */
  rt?: number;
  /** the page load that numbered this hit (random per load), and its number there: 1, 2, 3… (the loss meter) */
  ld?: string;
  lq?: number;
  /**
   * the checkout's own number (Stripe's cs_…), seen as this visitor left for it: what ties the sale to the
   * visit ("Checkout opened")
   */
  ck?: string;
  /**
   * PostHog's own browser id ($device_id) when PostHog runs on the same page; kept only if the site connected
   * PostHog
   */
  ph?: string;
}

export type Channel =
  | 'direct'
  | 'organic_search'
  | 'ai_search'
  | 'paid_search'
  | 'organic_social'
  | 'paid_social'
  | 'email'
  | 'referral'
  | 'affiliate'
  | 'display'
  | 'offline'
  | 'unattributed'
  | 'internal';

/** A PostHog browser or person id as posthog-js makes them (uuids, or a site's own user id after identify). */
export const POSTHOG_ID = /^[A-Za-z0-9_.:@+-]{1,80}$/;

export const CHANNEL_LABELS: Record<Channel, string> = {
  direct: 'Direct',
  organic_search: 'Organic Search',
  ai_search: 'AI Search',
  paid_search: 'Paid Search',
  organic_social: 'Social',
  paid_social: 'Paid Social',
  email: 'Email',
  referral: 'Referral',
  affiliate: 'Affiliate',
  display: 'Display Ads',
  offline: 'Offline & QR',
  unattributed: 'Unattributed',
  internal: 'Internal',
};

/**
 * The receipt under Home's numbers (apps/server/src/ingest/receipt.ts): how they were made, from the ledger
 * every hit is written in. arrived = every kept-out part + repeats + pings + counted; `off` is what is left
 * over, and is 0.
 */
export interface HitReceipt {
  /** the hours it covers, by when each hit arrived: [from, to) in ms */
  from: number;
  to: number;
  arrived: number;
  /** kept out of the numbers on purpose, biggest first (bots among them); `reason` is the ledger's word for it */
  keptOut: Array<{ reason: string; words: string; n: number }>;
  /** the browser sent it again, and we already had it */
  repeats: number;
  /** live pings and click batches: they keep a visit open, but are not a row of their own */
  pings: number;
  /** rows handed to the save queue: what every number on Home is worked out from */
  counted: number;
  /** counted, then dropped because the database and the disk both refused (0 unless something broke) */
  lostHere: number;
  /** hits that left a browser and never reached us (a floor); null when the database could not say */
  neverArrived: { sent: number; arrived: number; lost: number; share: number | null } | null;
  /** the newest saved row in these dates (ms), null with none */
  newest: number | null;
  /** the first hour this site's ledger has (ms): hits before it came before receipts began; null with none */
  since: number | null;
  /** arrived minus every part: 0 */
  off: number;
}
