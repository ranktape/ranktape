import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { FailContext, HoldContext, OnscreenContext, type Onscreen } from './onscreen';
import { listen } from './live';
import { retryAfterSeconds, retryWait, stillFresh } from './steady';
import { leaveThisBrowser } from './push';
import { FIRST_MAX, addressesFor, readFirst, safeAddress, withRoute } from './first';
import { sharing } from './share';
import { EARLY_FRESH_MS, earlyAnswers } from './early';
import { say } from './toasts';

// Types (mirror the server responses)

export type Role = 'owner' | 'admin' | 'member' | 'viewer';

export interface SiteSettings {
  allowedHosts?: string[];
  trackLocalhost?: boolean;
  excludePaths?: string[];
  excludeIps?: string[];
  keyPages?: string;
  revenueSource?: 'client' | 'server';
  public?: boolean;
  share?: { live?: boolean; money?: boolean };
  /** sealed recordings: the public half of the owner's key, and how many visits are recorded */
  rec?: { on: boolean; key: string; keySince: number; rate: number; text: 'show' | 'hide' };
}

export interface Site {
  id: string;
  domain: string;
  name: string;
  timezone: string;
  currency: string;
  team_id?: string | null;
  role?: Role | null;
  created_at?: number;
  public_key?: string;
  settings?: SiteSettings;
  share_url?: string | null;
  online?: number;
  /** who outside the team can see it (a link, or everyone), and the extras the owner allowed */
  shared?: { link: boolean; public: boolean; live: boolean; money: boolean };
  basic?: boolean;
  paused?: boolean;
}

export interface Totals {
  visitors: number;
  pageviews: number;
  sessions: number;
  revenue: number;
  refunds: number;
  orders: number;
  customers: number;
  converted: number;
  bounce_rate: number;
  avg_engaged_s: number;
  conversion_rate: number;
  revenue_per_visitor: number;
  avg_order_value: number;
  goal_converted?: number;
  goal_conversion_rate?: number;
  has_goals?: boolean;
}
export interface Overview {
  current: Totals;
  previous: Totals;
  currency: string;
  /**
   * when the site got its first visit, whatever dates are on screen. null: it never had one. Missing: can't
   * tell right now.
   */
  first_visit_at?: number | null;
  /**
   * false: not all of the days it is held against were counted (a new site), so growth against them would
   * mean nothing
   */
  counted_before?: boolean;
  /**
   * hits of robots kept out of these numbers, for the whole site. Missing: filters are on, or not known right
   * now.
   */
  robot_hits_kept_out?: number;
}
export interface Point {
  bucket: string;
  visitors: number;
  pageviews: number;
  revenue: number;
}
export interface Note {
  id: string;
  ts: number;
  text: string;
  kind: 'note' | 'link' | 'auto';
  ref: string | null;
}
export interface Timeseries {
  interval: 'hour' | 'day';
  points: Point[];
  previous?: Point[];
  notes?: Note[];
  /** what went live in these dates, oldest first (the team's own: a guest gets none) */
  releases?: ReleaseMark[];
}
export interface ReleaseMark {
  id: string;
  at: number;
  source: 'tracker' | 'cli' | 'agent' | 'vercel' | 'github';
  message: string;
}
export interface Row {
  name: string;
  visitors: number;
  pageviews: number;
  revenue: number;
  customers: number;
  conversion_rate: number;
  /** pages only: opened, but there is no page at this address */
  missing?: true;
  /**
   * asked with compare=1: how many came in the days it is held against; null when nobody was counting for all
   * of them
   */
  before?: number | null;
}
export interface Element {
  kind: string;
  selector: string;
  label: string;
  path: string;
  count: number;
  sessions: number;
  avg_value: number;
}
export interface Behavior {
  scores: {
    sessions: number;
    few_visits: boolean;
    high_intent: number;
    high_intent_pct: number;
    hesitating: number;
    hesitating_pct: number;
    frustrated: number;
    frustrated_pct: number;
    high_intent_no_purchase_pct: number;
    high_intent_no_purchase: number;
    avg_intent: number;
  };
  byChannel: Array<{
    channel: string;
    sessions: number;
    avg_intent: number;
    avg_friction: number;
    conversion_rate: number;
  }>;
  pages: Array<{
    path: string;
    views: number;
    rage: number;
    dead: number;
    errors: number;
    hesitations: number;
    friction_per_100: number;
    /** null: nobody has scrolled or looked long enough for a fair answer */
    avg_scroll: number | null;
    avg_time_s: number | null;
    /** when the main part of it shows, for 3 in 4 people, and on how many views that rests */
    lcp_p75: number;
    speed_samples: number;
  }>;
  vitals: Array<{ path: string; lcp_p75: number; cls_p75: number; inp_p75: number }>;
  rage: Element[];
  dead: Element[];
  hesitate: Element[];
  copies: Array<{ type: string; path: string; count: number }>;
  errors: Array<{ message: string; path: string; count: number; sessions: number }>;
  typed: Array<{ what: 'password' | 'email' | 'phone'; name: string; path: string; count: number; sessions: number }>;
}
export interface Insight {
  id: string;
  kind: 'opportunity' | 'warning' | 'win';
  cause?: 'Motivation' | 'Ability' | 'Prompt';
  title: string;
  detail: string;
  fix?: string;
  principle?: string;
  impact?: number;
  confidence?: 'high' | 'medium' | 'low';
  action?: {
    label: string;
    view: string;
    filters?: Record<string, string>;
    params?: Record<string, string>;
    dates?: { from: string; to: string };
  };
  /** 2-4 word headline for a tile */
  short?: string;
  /** the one big number for a tile */
  stat?: { value: string; label: string };
  /** what the finding is about (drives the logo/flag on the tile) */
  subject?: { dim: string; value: string };
  /** what the brain checked before saying it (server notice/doubt.ts) */
  checks?: Array<{ label: string; state: 'ok' | 'doubt' | 'unknown' }>;
  /** the day against its normal range, and the 28 days up to it (the last is the day) */
  band?: { day: string; value: number; low: number; high: number; recent: number[] };
  /** the finding's receipt id (GET /:site/noticed/:id) */
  receipt?: string;
}
export interface Crawler {
  org: string;
  bot: string;
  purpose: string;
  hits: number;
  pages: number;
}
export interface Checklist {
  tracking: boolean;
  payments: boolean;
  goals: boolean;
  links: boolean;
  search: boolean;
  alerts: boolean;
  ai: boolean;
  widget: boolean;
  pageviews30d: number;
  /** a sale has come in, whichever way it was sent */
  paid?: boolean;
  found?: Array<{ name: string; path: string; at: number }>;
}

export interface Me {
  user: {
    id: string;
    email: string;
    name: string | null;
    email_verified_at?: number | null;
    has_password?: boolean;
    pro?: boolean;
    proOnPhone?: boolean;
    toured?: boolean;
  } | null;
  teams?: Array<{
    id: string;
    name: string;
    role: Role;
  }>;
  /** runs this server, so sees its keys */
  owner?: boolean;
  features: {
    google: boolean;
    googleChecking?: boolean;
    googleSearch?: boolean;
    email?: boolean;
    demo: boolean;
    signup: boolean;
    first?: boolean;
    appUrl?: string;
    local?: boolean;
    cli?: string;
    contact?: string | null;
  };
}

// Fetching

/** Share links (?share=token) give read-only access without an account; pass the token along. */
export function withShare(url: string): string {
  const share = new URLSearchParams(window.location.search).get('share');
  if (!share || !url.startsWith('/api/sites/')) return url;
  return url + (url.includes('?') ? '&' : '?') + 'share=' + encodeURIComponent(share);
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    /** The server asked us to wait this many seconds before asking again (Retry-After). */
    public retryAfter?: number,
  ) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401) window.dispatchEvent(new Event('rt:unauthenticated'));
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    const err = new ApiError(
      body?.error ?? `${res.status} ${res.statusText}`,
      res.status,
      body?.code,
      retryAfterSeconds(res.headers.get('retry-after')),
    );
    if (body?.code === 'demo') say({ text: err.message, tone: 'info' });
    if (res.status === 402 && body?.code) window.dispatchEvent(new Event('rt:plan'));
    throw err;
  }
  const type = res.headers.get('content-type') || '';
  return (type.includes('json') ? res.json() : res.text()) as Promise<T>;
}

const NO_LINE = "Can't reach RankTape right now. Check your internet. This page keeps trying.";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Reading never fails on a moment's drop. When Wi-Fi changes or a laptop wakes up, the browser cancels
 * whatever was on its way ("Failed to fetch"), and the same request works a moment later.
 */
async function reach(u: string, signal?: AbortSignal): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      return await fetch(u, { credentials: 'same-origin', signal });
    } catch (e) {
      // Called off because nobody waits for it any more: not a problem with the line, so no retry.
      if (signal?.aborted) throw e;
      if (i >= 2) throw new ApiError(NO_LINE, 0, 'offline');
      await wait(i ? 900 : 300);
    }
  }
}

/** Requests started before the page that needs them is on screen (early.ts). */
const early = earlyAnswers((u) => fetch(u, { credentials: 'same-origin' }));

/** Start loading a page's data now, alongside what wraps it, instead of one after the other. */
export const warm = (url: string): void => early.warm(withShare(url));

async function ask<T>(u: string, signal?: AbortSignal): Promise<T> {
  const res = await early.take(u)?.catch(() => null);
  return handle<T>(res ?? (await reach(u, signal)));
}

/**
 * The same question asked by several cards at the same moment goes to the server once (share.ts). A visit
 * arriving, something being saved or a "look again" all count as a change: whoever asks after one gets a new
 * trip, never an answer that was already on its way.
 */
const shared = sharing((u: string, signal: AbortSignal) => ask<unknown>(u, signal));

/** `signal`: the asker may stop waiting (a tab left); once every asker has, the trip is called off (share.ts). */
export function getJSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const u = withShare(url);
  note(u);
  return shared.ask(u, signal) as Promise<T>;
}

/**
 * A question called off because nobody waits for its answer any more. Not an error: nothing to show or
 * report.
 */
const calledOff = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

// the first screen's questions, asked early

/**
 * Opening the dashboard was a queue: the page, its code, "who is signed in", "which websites", the screen's
 * code, its numbers, its lists, each waiting for the one before. But what a screen asks for when it opens is
 * the same each time it is opened. So the addresses it asked for (never the answers) are written down in this
 * browser, and the next time the dashboard is opened at the same address they are all asked at once, beside
 * the sign-in check and the code. Every number on screen still comes from the server, just now: nothing is
 * shown from memory.
 */
const FIRST_KEY = 'rt_first_v1';
const SIGNED_KEY = 'rt_in';
const LATER_MS = 250;
/** What was in the address bar when this page was opened (the app tidies it a moment later). */
const openedAt = location.pathname + location.search;
/** Only the dashboard itself, signed in: a share link keeps no list. */
let noting: string[] | null =
  location.pathname === '/' && !new URLSearchParams(location.search).get('share') ? [] : null;
/** The first real screen is up: from here on the list is written down as it grows. */
let shown = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function note(u: string): void {
  if (!noting || !safeAddress(u) || noting.includes(u) || noting.length >= FIRST_MAX) return;
  noting.push(u);
  if (shown) saveSoon();
}

function saveSoon(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveFirst, 400);
}

/** Written a moment after each new question, so closing the tab early loses nothing that was already asked. */
function saveFirst(): void {
  if (!noting?.length) return;
  try {
    if (localStorage.getItem(SIGNED_KEY) !== '1') return;
    localStorage.setItem(
      FIRST_KEY,
      JSON.stringify(withRoute(readFirst(localStorage.getItem(FIRST_KEY)), openedAt, noting)),
    );
  } catch {}
}

/**
 * From the first press or scroll on, what is asked for is the person's doing, not the screen's: the list is
 * complete. (Cards further down load as they come near, so a scroll asks for more; those never belong on the
 * list.)
 */
function stopNoting(): void {
  if (!noting) return;
  clearTimeout(saveTimer);
  saveFirst();
  noting = null;
  setTimeout(early.dropStale, EARLY_FRESH_MS);
  window.removeEventListener('pointerdown', stopNoting, true);
  window.removeEventListener('keydown', stopNoting, true);
  window.removeEventListener('wheel', stopNoting, true);
}

/** The first real screen is up. What it goes on to ask for in the next moments still belongs to it. */
export function firstScreenShown(): void {
  if (!noting || shown) return;
  shown = true;
  saveSoon();
  window.addEventListener('pointerdown', stopNoting, true);
  window.addEventListener('keydown', stopNoting, true);
  window.addEventListener('wheel', stopNoting, { capture: true, passive: true });
  // Never noting for long, however slow the connection.
  setTimeout(stopNoting, 10_000);
}

/**
 * Someone was signed in the last time this browser opened the dashboard. Says nothing about now: the server
 * decides.
 */
export function signedBefore(): boolean {
  try {
    return localStorage.getItem(SIGNED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Called when the sign-in check answers. Signed out: the list goes too. */
export function signedNow(yes: boolean): void {
  try {
    if (yes) localStorage.setItem(SIGNED_KEY, '1');
    else {
      localStorage.removeItem(SIGNED_KEY);
      localStorage.removeItem(FIRST_KEY);
    }
  } catch {}
}

/**
 * Called once, the moment the code starts: asks now for what this screen asked for last time. A new release
 * may ask for other things; then a few of these go unused, and the list is written again from what was really
 * asked.
 */
export function warmFirst(): void {
  if (!noting || !signedBefore()) return;
  // Every signed-in screen needs the list of websites: asked beside the sign-in check, not after it.
  warm('/api/sites?v=0');
  try {
    const { now, later } = addressesFor(readFirst(localStorage.getItem(FIRST_KEY)), openedAt);
    now.forEach(warm);
    // By then the screen may have asked for some of them itself.
    if (later.length) setTimeout(() => later.filter((u) => !noting?.includes(withShare(u))).forEach(warm), LATER_MS);
  } catch {}
}

/** POST/PATCH/PUT/DELETE with a JSON body. Throws ApiError with the server's message. */
export async function send<T = unknown>(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<T> {
  // What is read after this must be read after it: an answer already on its way was made before the change.
  shared.changed();
  early.dropAll();
  if (url === '/api/auth/logout') {
    signedNow(false);
    // Signing out of this browser also switches its notifications off.
    await leaveThisBrowser();
  }
  const go = () =>
    fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const dropped = () => new ApiError("Couldn't reach RankTape. Check your internet and try again.", 0, 'offline');
  // A PUT only sets a value, so sending it twice does no harm. Anything else may already have happened: the
  // person decides.
  const res = await go().catch(async () => {
    if (method !== 'PUT') throw dropped();
    await wait(600);
    return go().catch(() => {
      throw dropped();
    });
  });
  shared.changed();
  early.dropAll();
  // What somebody saved themselves shows on the very next screen: an answer from the moment before it is old,
  // however young.
  seenAt.clear();
  return handle<T>(res);
}

/** Small app-wide toast, from anywhere. */
export function toast(text: string, tone: 'good' | 'bad' | 'info' = 'good'): void {
  say({ text, tone });
}

/** Run an action, toast the error (if any), return whether it worked. */
export async function attempt(fn: () => Promise<unknown>, success?: string): Promise<boolean> {
  try {
    await fn();
    if (success) toast(success);
    return true;
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    return false;
  }
}

interface DataState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  status: number | null;
  reload: () => void;
}

/** Reports that change when visits arrive. They refresh by themselves the moment the server has new data. */
const LIVE_REPORT =
  /^(\/api\/sites\/[^/]+)\/(overview|timeseries|breakdown|sources|flow|rhythm|retention|journeys|behavior|insights|goals|revenue|payments|ai|ai-crawlers|posts|realtime|live|sessions|verdicts|visitors|places|normal|watch\/pages?)(\?|$)/;
/**
 * The numbers people watch change first. The deep reports (each many queries) follow, so they never hold
 * these up.
 */
const FIRST = /\/(overview|timeseries|breakdown|realtime|live|sessions|verdicts|visitors|payments|watch\/pages?)(\?|$)/;
const DEEP_WAIT_MS = 1500;
const DEEP_GAP_MS = 10_000;
/** Periods that are over can't change. */
const PERIOD_OVER = /[?&]period=(yesterday|lastmonth|custom)(&|$)/;
/**
 * On a busy site a report refreshes about once a second. One that really is slow waits longer, so they can't
 * pile up.
 */
const LIVE_GAP_MS = 1000;
const SLOW_MS = 2000;
/** In case the live line is down. */
const LIVE_FALLBACK_MS = 60_000;

/**
 * Fetch hook that keeps showing the previous data while new data loads (no skeleton flash; the caller dims
 * the old render instead).
 */
/**
 * Answers already seen, by address. A screen opened again shows its last answer at once while a fresh one
 * loads quietly, so moving between pages never flashes empty. Kept in memory only, for this tab.
 */
const seen = new Map<string, unknown>();
/** When each answer arrived, and how many changes had been heard of by then (share.ts `version`). */
const seenAt = new Map<string, { at: number; version: number }>();
const SEEN_MAX = 160;
function remember(url: string, d: unknown, version: number): void {
  seen.delete(url);
  seen.set(url, d);
  seenAt.set(url, { at: Date.now(), version });
  if (seen.size > SEEN_MAX) {
    const oldest = seen.keys().next().value!;
    seen.delete(oldest);
    seenAt.delete(oldest);
  }
}

/** Whether this question was answered before in this tab: what it said shows at once, with no trip. */
export const answered = (url: string): boolean => seen.has(url);

/**
 * `near`: the part of the page this belongs to (onscreen.ts). Left out, it is the card it sits in, if any.
 * While that is out of sight nothing is asked: the first time when it comes near, and afterwards it catches
 * up when it's back.
 */
export function useData<T>(url: string | null, refreshMs?: number, near?: Onscreen | null): DataState<T> {
  const inCard = useContext(OnscreenContext);
  const where = near === undefined ? inCard : near;
  // The card this belongs to hears when its answer can't be had, and shows "Couldn't load this"
  // (components/ui.tsx).
  const card = useContext(FailContext);
  const me = useId();
  const [data, setData] = useState<T | null>(() => (url ? ((seen.get(url) as T | undefined) ?? null) : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const shown = useRef('');
  // On a page shown at once (AtOnce.tsx): what isn't known yet is waited for, and the first answer, or none,
  // ends it.
  const hold = useContext(HoldContext);
  const here = !url || data !== null || error !== null;
  if (hold && !here && (!where || where.now)) hold.asks(me);
  useEffect(() => {
    if (here) hold?.came(me);
  }, [hold, here, me]);
  /**
   * The `tick` the last load ran for: a new one means "look again" was asked, so a fresh answer is not
   * enough.
   */
  const ranTick = useRef(tick);

  useEffect(() => {
    if (!url) {
      setData(null);
      return;
    }
    let took = 0;
    // A dropped connection or a server that is restarting (a release going out): try again by itself, a
    // little later each time, so the screen fills in on its own.
    let retries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let waitingOn = false;
    // Leaving (another tab, another period) calls off what this was waiting for, unless another card still
    // waits.
    const leave = new AbortController();
    /** An answer for this address is on screen (now, or from before). */
    let have = false;
    // Asked above its card (a `near` handed in), the card hears through that; asked inside a card, through
    // the card.
    const failed = (f: { retry: () => void } | null) => (near?.fail ? near.fail(me, f) : card?.fail(me, f));
    /** quiet: a refresh in the background. No dimming, and a network blip doesn't replace what's on screen. */
    const load = (quiet = false) => {
      const id = ++seq.current;
      waitingOn = false;
      const started = performance.now();
      const version = shared.version();
      if (!quiet) setLoading(true);
      getJSON<T>(url, leave.signal)
        .then((d) => {
          if (id !== seq.current || leave.signal.aborted) return;
          // The same answer again: nothing on screen needs to move.
          remember(url, d, version);
          have = true;
          failed(null);
          const text = JSON.stringify(d);
          if (text !== shown.current) {
            shown.current = text;
            setData(d);
          }
          setError(null);
          setStatus(200);
          retries = 0;
        })
        .catch((e: Error) => {
          if (id !== seq.current || leave.signal.aborted || calledOff(e)) return;
          const code = e instanceof ApiError ? e.status : 0;
          // The server's database had a line too long to wait in (server db/line.ts), or it asked us to slow
          // down (429). Every screen told so at the same moment must not come back at the same moment, so
          // each waits a little differently, and never sooner than the server asked.
          const busy = e instanceof ApiError && (e.code === 'busy' || code === 429);
          if ((code === 0 || code >= 500 || code === 429) && retries < 8) {
            clearTimeout(retry);
            const tries = retries++;
            // Only the connection dropped, or the server asked for a moment, and nothing is on screen yet:
            // keep waiting. The error shows only if it lasts.
            waitingOn = (code === 0 || busy) && !quiet && tries < 4;
            retry = setTimeout(() => load(!waitingOn), retryWait(e instanceof ApiError ? e : null, code, tries));
            if (waitingOn) return;
          }
          if (quiet) return;
          setError(e instanceof ApiError ? e.message : NO_LINE);
          setStatus(code);
          // Nothing to show at all: the card says it couldn't load, with a way to try again.
          if (!have) failed({ retry: () => (clearTimeout(retry), (retries = 0), load()) });
        })
        .finally(() => {
          took = performance.now() - started;
          if (id === seq.current && !waitingOn) setLoading(false);
        });
    };
    // Seen before: show it now, and refresh it without dimming the screen.
    const known = seen.get(url);
    have = known !== undefined;
    if (known !== undefined) {
      const text = JSON.stringify(known);
      if (text !== shown.current) {
        shown.current = text;
        setData(known as T);
      }
    }
    // Back on a screen moments after its answer came (tabs pressed quickly): that answer stands, no new trip.
    const when = seenAt.get(url);
    const lookAgain = tick !== ranTick.current;
    ranTick.current = tick;
    const fresh =
      !lookAgain && known !== undefined && !!when && stillFresh(Date.now() - when.at, when.version, shared.version());
    // Out of sight: asked when it comes near.
    const away = () => where !== null && !where.now;
    let notYet = away();
    if (!notYet && !fresh) load(known !== undefined);

    const live = PERIOD_OVER.test(url) ? null : LIVE_REPORT.exec(url);
    const every = refreshMs ?? (live ? LIVE_FALLBACK_MS : undefined);
    // "Look again" always means a new trip to the server, never an answer that was already on its way.
    const again = () => {
      shared.changed();
      load(true);
    };
    // Something changed while this was out of sight (the browser tab hidden, or the card scrolled away).
    let missed = false;
    const timer = every
      ? setInterval(() => {
          if (document.visibilityState !== 'visible') return;
          if (away()) missed = true;
          else again();
        }, every)
      : undefined;
    const offWhere = where?.watch(() => {
      if (!where.now) return;
      if (notYet) {
        notYet = false;
        if (!fresh) load(known !== undefined);
      } else if (missed) {
        missed = false;
        again();
      }
    });
    const backOnline = () => {
      retries = 0;
      clearTimeout(retry);
      again();
    };
    window.addEventListener('online', backOnline);
    if (!live)
      return () => {
        leave.abort();
        failed(null);
        clearInterval(timer);
        clearTimeout(retry);
        offWhere?.();
        window.removeEventListener('online', backOnline);
      };

    const first = FIRST.test(url);
    const mounted = Date.now();
    let last = 0;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      // The data changed just now: whatever is on its way was asked before that.
      shared.changed();
      if (document.visibilityState !== 'visible' || away()) {
        missed = true;
        return;
      }
      if (waiting) return;
      waiting = setTimeout(
        () => {
          waiting = undefined;
          last = Date.now();
          load(true);
        },
        first
          ? Math.max(0, (took > SLOW_MS ? took : LIVE_GAP_MS) - (Date.now() - last))
          : Math.max(DEEP_WAIT_MS, DEEP_GAP_MS - (Date.now() - last)),
      );
    };
    const backOnTab = () => {
      if (missed && document.visibilityState === 'visible') {
        missed = false;
        refresh();
      }
    };
    document.addEventListener('visibilitychange', backOnTab);
    const offData = listen(live[1]!, 'data', refresh);
    // The line also opens when the page does, and that load has already happened. After that, it means we
    // were cut off.
    const offOpen = listen(live[1]!, 'open', () => Date.now() - mounted > 3000 && refresh());
    return () => {
      leave.abort();
      failed(null);
      clearInterval(timer);
      clearTimeout(retry);
      clearTimeout(waiting);
      offWhere?.();
      document.removeEventListener('visibilitychange', backOnTab);
      window.removeEventListener('online', backOnline);
      offData();
      offOpen();
    };
  }, [url, refreshMs, tick, where, near, card, me]);

  const reload = useCallback(() => {
    shared.changed();
    setTick((t) => t + 1);
  }, []);
  return { data, loading, error, status, reload };
}
