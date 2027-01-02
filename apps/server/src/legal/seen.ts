/**
 * What we can see: every column RankTape keeps about a website's visitors, and who can read it. The public
 * page /what-we-can-see is drawn from this list, and seen.test.ts compares it with the tables themselves
 * (db/clickhouse.ts and db/schema.ts): a column added to a visitor table, or a new table that holds visitors,
 * fails the test until it is listed here with plain words. So the page can't fall behind the code.
 *
 * Every sentence says what the code does today, with the file that does it beside it.
 */

/**
 * locked: only the site's owner can open it; we keep a box we can't open. counted: we read it to draw the
 * owner's charts. No names, no IP addresses. sent: what the owner's own site or payment provider sends us
 * about their people. We can read it.
 */
export type Who = 'locked' | 'counted' | 'sent';

export interface Kept {
  id: string;
  who: Who;
  /** what it is, in a few words */
  what: string;
  /** how it is made safe, or what it really holds */
  how: string;
  /** days before it is dropped by itself; left out when it stays until the owner deletes it */
  days?: number;
  clickhouse?: Record<string, string[]>;
  postgres?: Record<string, string[]>;
}

export const KEPT: Kept[] = [
  {
    id: 'recordings',
    who: 'locked',
    what: 'Recordings of visits',
    // packages/tracker/src/rec.ts, packages/shared/src/seal.ts, rec/rec.ts
    how: "Locked in the visitor's browser with the owner's key before it is sent. We keep the locked box and have no key that opens it.",
    days: 30,
    clickhouse: { recordings: ['box'] },
  },
  {
    id: 'recording-label',
    who: 'counted',
    what: 'What a recording is attached to',
    how: 'Which visit and page a locked box belongs to, its size and when it came. Nothing inside it.',
    days: 30,
    clickhouse: { recordings: ['site_id', 'ts', 'session_id', 'visitor_id', 'part', 'n', 'path', 'bytes'] },
  },
  {
    id: 'when',
    who: 'counted',
    what: 'Which website, and when',
    how: 'The site, the moment, and an id for each hit so one sent twice counts once.',
    clickhouse: {
      events: ['site_id', 'ts', 'eid', 'hostname'],
      signals: ['site_id', 'ts'],
      link_clicks: ['site_id', 'ts'],
    },
  },
  {
    // ingest/loss.ts, the loss meter
    id: 'hit-number',
    who: 'counted',
    what: 'Which hits arrived',
    how: "A random number made fresh for each page load, and each hit's place in it (1, 2, 3…), so we can count the hits that never reached us. It isn't the visitor number and can't be tied to it.",
    days: 35,
    clickhouse: { hit_numbers: ['site_id', 'ts', 'load_id', 'n'] },
  },
  {
    // ingest/arrivals.ts, the flight recorder
    id: 'arrival',
    who: 'counted',
    what: 'How each visit arrived',
    how: "What decided where a visit came from: the address of the page that sent it without its query, the marketing tags on the link, whether the browser was inside an app (never the browser's own string), the words the link pointed at, whether a link on another website opened the page (never which one, when that is hidden), and which version of our code decided. So a number someone doubts can be worked out again.",
    days: 35,
    clickhouse: {
      arrivals: [
        'site_id',
        'ts',
        'session_id',
        'visitor_id',
        'referrer',
        'page_host',
        'query',
        'app',
        'in_app',
        'pointed',
        'reopened',
        'sent',
        'channel',
        'source',
        'ai_engine',
        'via',
        'build',
      ],
    },
  },
  {
    // robots/keepout.ts
    id: 'aside',
    who: 'counted',
    what: 'Visits that were one robot',
    how: 'When visits together turn out to be one robot under many names, they are taken out of the numbers and set aside, as they were. You can put them back.',
    clickhouse: { set_aside: ['site_id', 'robot', 'from_table', 'ts', 'session_id', 'was'] },
    postgres: {
      robots: [
        'id',
        'site_id',
        'shape',
        'state',
        'make',
        'visits',
        'pages',
        'countries',
        'look',
        'sids',
        'odds',
        'first_at',
        'last_at',
        'found_at',
        'decided_at',
        'decided_by',
      ],
    },
  },
  {
    id: 'visitor',
    who: 'counted',
    what: 'A random visitor number',
    // ingest/collect.ts hashVisitor and cookielessVisitor, db/app.ts dailySalt, links/redirect.ts
    how: "Made from the IP address and browser with a key that changes every day and is deleted after two, so today's number can't be tied to yesterday's. The address isn't kept. With attribution mode on, a random number kept in the visitor's browser instead (never for browsers that send Global Privacy Control).",
    clickhouse: {
      events: ['visitor_id', 'session_id', 'pageview_id'],
      signals: ['visitor_id', 'session_id', 'pageview_id'],
      link_clicks: ['visitor_hash', 'click_id'],
    },
    postgres: { salts: ['day', 'salt'] },
  },
  {
    id: 'page',
    who: 'counted',
    what: 'Pages and events',
    how: 'The page address without its query, the first page of the visit, and the name of each event. Some the tag names by itself: that a sign-up, log-in, email or contact form was sent, that somebody left for the checkout, or went to sign in with Google or another company. Never what they typed there.',
    clickhouse: { events: ['type', 'name', 'path', 'entry_path', 'status'], signals: ['path'] },
  },
  {
    id: 'source',
    who: 'counted',
    what: 'Where the visit came from',
    how: 'The site that linked here and its page, campaign tags, the AI app or search engine, and the tracked link or QR code it came through.',
    clickhouse: {
      events: [
        'channel',
        'source',
        'ai_engine',
        'referrer_host',
        'referrer_path',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_term',
        'utm_content',
        'link_id',
        'click_id',
        'via',
      ],
      link_clicks: ['link_id', 'referrer_host', 'qr', 'variant', 'bot', 'bot_name'],
    },
  },
  {
    id: 'place',
    who: 'counted',
    what: 'Rough place',
    // lib/http.ts readGeo
    how: "Country, region and city, guessed from the IP address with a list we keep on our own server (by DB-IP), with that city's own map point. Never the address.",
    clickhouse: {
      events: ['country', 'region', 'city', 'lat', 'lon'],
      link_clicks: ['country', 'region', 'city', 'lat', 'lon'],
    },
  },
  {
    id: 'device',
    who: 'counted',
    what: 'Device',
    how: 'Phone, tablet or computer, the browser and system by name, screen width and language. Not the full browser string.',
    clickhouse: { events: ['device', 'browser', 'os', 'screen_w', 'lang'], link_clicks: ['device', 'browser', 'os'] },
  },
  {
    id: 'use',
    who: 'counted',
    what: 'How the page was used',
    how: "Time on page, scrolling, whether a hand moved the mouse, touched the screen or pressed a key (yes or no, never which), and the visible name of a clicked link or button (emails and long numbers taken out). Never what someone types or copies: a copy only says whether it was a price, an email, a number or text. Script errors, with their links taken out. If a form puts a password, an email or a phone number in the page's address, we note that it was there; what it was is taken out before anything leaves the browser.",
    clickhouse: {
      events: [
        'engaged_ms',
        'scroll_pct',
        'rage_clicks',
        'dead_clicks',
        'hesitations',
        'tab_aways',
        'copies',
        'errors',
        'exit_intent',
        'hand',
      ],
      signals: ['kind', 'selector', 'label', 'value'],
    },
  },
  {
    id: 'clicks',
    who: 'counted',
    what: 'Where people click',
    how: 'Which element and where on it, for heatmaps, with the page, the visitor number, the country, the device and where the visit came from. No mouse trail.',
    days: 180,
    clickhouse: {
      clicks: [
        'site_id',
        'ts',
        'session_id',
        'visitor_id',
        'pageview_id',
        'path',
        'kind',
        'selector',
        'label',
        'interactive',
        'ex',
        'ey',
        'px',
        'py',
        'device',
        'country',
        'source',
        'channel',
      ],
    },
  },
  {
    id: 'speed',
    who: 'counted',
    what: 'Page speed',
    how: "How fast the page showed, how much it jumped and how fast it answered a tap, from the visitor's browser.",
    clickhouse: { events: ['lcp_ms', 'cls', 'inp_ms'] },
  },
  {
    id: 'private',
    who: 'counted',
    what: 'Who opens your private pages',
    // private/private.ts whoOf, KEEP_MS
    how: "Place and device only, under a number made from the IP address and device with our own secret key, so the same person is recognised. The address isn't kept.",
    days: 180,
    postgres: {
      private_people: [
        'site_id',
        'who',
        'area',
        'first_at',
        'last_at',
        'visits',
        'opened',
        'country',
        'region',
        'city',
        'device',
        'browser',
        'os',
        'last_path',
        'fresh',
        'told',
      ],
    },
  },
  {
    id: 'events',
    who: 'sent',
    what: 'Event details your site sends',
    // ingest/collect.ts: 30 details, 300 letters each
    how: 'Up to 30 details per event and its amount, as your site sends them.',
    clickhouse: { events: ['props', 'revenue', 'currency'] },
  },
  {
    id: 'users',
    who: 'locked',
    what: 'Who your signed-in users are',
    how: "The user id and details your site sends with identify() are locked in the visitor's browser with your key before they are sent. We keep the locked box and have no key that opens it. An older script, or a page without encryption (plain http), sends them as they are: we lock them the moment they arrive and keep only the locked copy. Without your key, we keep no box at all.",
    postgres: { profiles: ['box'] },
  },
  {
    id: 'user-fingerprint',
    who: 'counted',
    what: 'A fingerprint for each signed-in user',
    how: "A one-way fingerprint of the user id, so one person's visits on several devices join up, and of an email, to find a buyer's visits. Anyone who already knows an id or an email could check whether it is here; nobody can turn a fingerprint back into one. The roles your site gives (admin, seller) stay readable, so you can choose which kinds of user count. The old details column is emptied and no longer written.",
    clickhouse: { events: ['user_id'] },
    postgres: {
      identities: ['site_id', 'visitor_id', 'user_id', 'updated_at', 'sealed'],
      profiles: ['site_id', 'user_id', 'roles', 'email_hash', 'traits', 'sealed', 'first_seen', 'last_seen'],
    },
  },
  {
    id: 'posthog',
    who: 'sent',
    what: 'Your PostHog id for each browser',
    how: 'Only if you connect PostHog: the id PostHog gave a browser, kept with its page views, so the events PostHog sends us find the visit that led to them. For every other site it is dropped as it arrives.',
  },
  {
    id: 'accounts',
    who: 'sent',
    what: 'How many new accounts you got each day',
    // connect/supabase.ts NEW_ACCOUNTS
    how: 'Only if you connect Supabase: a number for each day, counted inside your own database. No name, email or id leaves it.',
  },
  {
    id: 'payments',
    who: 'sent',
    what: 'Payments you connect',
    // revenue/attribution.ts customerKey, emailHash
    how: "Amount, currency, product, the provider's customer number and the visit that brought it. A buyer's email is only ever kept hashed.",
    postgres: {
      payments: [
        'site_id',
        'provider',
        'tx_id',
        'kind',
        'name',
        'amount',
        'currency',
        'amount_site',
        'at',
        'customer_id',
        'visitor_id',
        'session_id',
        'channel',
        'source',
        'attributed',
        'touch',
        'original_tx',
      ],
      customers: [
        'site_id',
        'provider',
        'customer_id',
        'email_hash',
        'visitor_id',
        'first_attrs',
        'first_paid_at',
        'last_paid_at',
        'total',
        'refunds',
        'payments',
        'subscription_id',
      ],
      payment_returns: ['site_id', 'ref_id', 'visitor_id', 'session_id', 'touch', 'at'],
      payment_unmatched: ['site_id', 'provider', 'tx_id', 'ids', 'facts', 'at', 'retry_at', 'tries', 'created_at'],
    },
  },
];

/** What we never keep about a visitor. seen.test.ts checks no visitor table has a column for the first two. */
export const NEVER = [
  'IP addresses',
  'the full browser string',
  'what people type or copy',
  'cookies',
  'names, unless your site sends them',
];

/**
 * Tables that hold no single visitor, and why. A table in neither list fails seen.test.ts, so a new one is
 * decided on the day it is made.
 */
export const NOT_VISITORS: Record<string, string> = {
  bot_hits: 'search robots and AI crawlers reading pages, by name',
  gsc: "Google's own daily totals per search and page",
  gsc_ai: "Google's own daily totals for its AI answers",
  gsc_ai_places: "Google's own daily totals for its AI answers in photo search and Discover",
  page_facts:
    "a website's own pages as anyone can open them: how many words, links and clicks from home, never the words",
  gsc_reads: "Google's daily totals as each read found them, to learn how much a day still grows",
  outside: 'daily totals from other platforms the owner connects, or brings as a file',
  ingest_ledger: 'how many hits arrived each hour and where each one went, as counts only',
};
