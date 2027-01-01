import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { FailContext, HoldContext, OnscreenContext, type Onscreen } from './onscreen';
import { listen } from './live';
import { retryAfterSeconds, retryWait, stillFresh } from './steady';
import { leaveThisBrowser } from './push';
import { FIRST_MAX, addressesFor, readFirst, safeAddress, withRoute } from './first';
import { sharing } from './share';
import { EARLY_FRESH_MS, earlyAnswers } from './early';
import { say } from './toasts';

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
  first_visit_at?: number | null;
  counted_before?: boolean;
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
  missing?: true;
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
    avg_scroll: number | null;
    avg_time_s: number | null;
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
  short?: string;
  stat?: { value: string; label: string };
  subject?: { dim: string; value: string };
  checks?: Array<{ label: string; state: 'ok' | 'doubt' | 'unknown' }>;
  band?: { day: string; value: number; low: number; high: number; recent: number[] };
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
    plan: string;
    planName: string;
    full: boolean;
    status: string;
    access: string;
    trialEnds: number | null;
    billingMessage: string | null;
    ended: 'trial' | 'plan' | 'payment' | null;
    outgrown: boolean;
    pick: boolean;
    soon: boolean;
  }>;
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
    public retryAfter?: number,
  ) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401) window.dispatchEvent(new Event('omh:unauthenticated'));
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    const err = new ApiError(
      body?.error ?? `${res.status} ${res.statusText}`,
      res.status,
      body?.code,
      retryAfterSeconds(res.headers.get('retry-after')),
    );
    if (body?.code === 'demo') say({ text: err.message, tone: 'info' });
    if (res.status === 402 && body?.code) window.dispatchEvent(new Event('omh:plan'));
    throw err;
  }
  const type = res.headers.get('content-type') || '';
  return (type.includes('json') ? res.json() : res.text()) as Promise<T>;
}

const screenNow = (): Record<string, string> => ({
  'x-omh-view': new URLSearchParams(window.location.search).get('view') || 'overview',
});

const NO_LINE = "Can't reach RankTape right now. Check your internet. This page keeps trying.";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function reach(u: string, signal?: AbortSignal): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      return await fetch(u, { credentials: 'same-origin', headers: screenNow(), signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      if (i >= 2) throw new ApiError(NO_LINE, 0, 'offline');
      await wait(i ? 900 : 300);
    }
  }
}

const early = earlyAnswers((u) => fetch(u, { credentials: 'same-origin', headers: screenNow() }));

export const warm = (url: string): void => early.warm(withShare(url));

async function ask<T>(u: string, signal?: AbortSignal): Promise<T> {
  const res = await early.take(u)?.catch(() => null);
  return handle<T>(res ?? (await reach(u, signal)));
}

const shared = sharing((u: string, signal: AbortSignal) => ask<unknown>(u, signal));

export function getJSON<T>(url: string, signal?: AbortSignal): Promise<T> {
  const u = withShare(url);
  note(u);
  return shared.ask(u, signal) as Promise<T>;
}

const calledOff = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

const FIRST_KEY = 'omh_first_v1';
const SIGNED_KEY = 'omh_in';
const LATER_MS = 250;
const openedAt = location.pathname + location.search;
let noting: string[] | null =
  location.pathname === '/' && !new URLSearchParams(location.search).get('share') ? [] : null;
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

export function firstScreenShown(): void {
  if (!noting || shown) return;
  shown = true;
  saveSoon();
  window.addEventListener('pointerdown', stopNoting, true);
  window.addEventListener('keydown', stopNoting, true);
  window.addEventListener('wheel', stopNoting, { capture: true, passive: true });
  setTimeout(stopNoting, 10_000);
}

export function signedBefore(): boolean {
  try {
    return localStorage.getItem(SIGNED_KEY) === '1';
  } catch {
    return false;
  }
}

export function signedNow(yes: boolean): void {
  try {
    if (yes) localStorage.setItem(SIGNED_KEY, '1');
    else {
      localStorage.removeItem(SIGNED_KEY);
      localStorage.removeItem(FIRST_KEY);
    }
  } catch {}
}

export function warmFirst(): void {
  if (!noting || !signedBefore()) return;
  warm('/api/sites?v=0');
  try {
    const { now, later } = addressesFor(readFirst(localStorage.getItem(FIRST_KEY)), openedAt);
    now.forEach(warm);
    if (later.length) setTimeout(() => later.filter((u) => !noting?.includes(withShare(u))).forEach(warm), LATER_MS);
  } catch {}
}

export async function send<T = unknown>(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<T> {
  shared.changed();
  early.dropAll();
  if (url === '/api/auth/logout') {
    signedNow(false);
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
  const res = await go().catch(async () => {
    if (method !== 'PUT') throw dropped();
    await wait(600);
    return go().catch(() => {
      throw dropped();
    });
  });
  shared.changed();
  early.dropAll();
  seenAt.clear();
  return handle<T>(res);
}

export function toast(text: string, tone: 'good' | 'bad' | 'info' = 'good'): void {
  say({ text, tone });
}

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

const LIVE_REPORT =
  /^(\/api\/sites\/[^/]+)\/(overview|timeseries|breakdown|sources|flow|rhythm|retention|journeys|behavior|insights|goals|revenue|payments|ai|ai-crawlers|posts|realtime|live|sessions|verdicts|visitors|places|normal|watch\/pages?)(\?|$)/;
const FIRST = /\/(overview|timeseries|breakdown|realtime|live|sessions|verdicts|visitors|payments|watch\/pages?)(\?|$)/;
const DEEP_WAIT_MS = 1500;
const DEEP_GAP_MS = 10_000;
const PERIOD_OVER = /[?&]period=(yesterday|lastmonth|custom)(&|$)/;
const LIVE_GAP_MS = 1000;
const SLOW_MS = 2000;
const LIVE_FALLBACK_MS = 60_000;

const seen = new Map<string, unknown>();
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

export const answered = (url: string): boolean => seen.has(url);

export function useData<T>(url: string | null, refreshMs?: number, near?: Onscreen | null): DataState<T> {
  const inCard = useContext(OnscreenContext);
  const where = near === undefined ? inCard : near;
  const card = useContext(FailContext);
  const me = useId();
  const [data, setData] = useState<T | null>(() => (url ? ((seen.get(url) as T | undefined) ?? null) : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const shown = useRef('');
  const hold = useContext(HoldContext);
  const here = !url || data !== null || error !== null;
  if (hold && !here && (!where || where.now)) hold.asks(me);
  useEffect(() => {
    if (here) hold?.came(me);
  }, [hold, here, me]);
  const ranTick = useRef(tick);

  useEffect(() => {
    if (!url) {
      setData(null);
      return;
    }
    let took = 0;
    let retries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let waitingOn = false;
    const leave = new AbortController();
    let have = false;
    const failed = (f: { retry: () => void } | null) => (near?.fail ? near.fail(me, f) : card?.fail(me, f));
    const load = (quiet = false) => {
      const id = ++seq.current;
      waitingOn = false;
      const started = performance.now();
      const version = shared.version();
      if (!quiet) setLoading(true);
      getJSON<T>(url, leave.signal)
        .then((d) => {
          if (id !== seq.current || leave.signal.aborted) return;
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
          const busy = e instanceof ApiError && (e.code === 'busy' || code === 429);
          if ((code === 0 || code >= 500 || code === 429) && retries < 8) {
            clearTimeout(retry);
            const tries = retries++;
            waitingOn = (code === 0 || busy) && !quiet && tries < 4;
            retry = setTimeout(() => load(!waitingOn), retryWait(e instanceof ApiError ? e : null, code, tries));
            if (waitingOn) return;
          }
          if (quiet) return;
          setError(e instanceof ApiError ? e.message : NO_LINE);
          setStatus(code);
          if (!have) failed({ retry: () => (clearTimeout(retry), (retries = 0), load()) });
        })
        .finally(() => {
          took = performance.now() - started;
          if (id === seq.current && !waitingOn) setLoading(false);
        });
    };
    const known = seen.get(url);
    have = known !== undefined;
    if (known !== undefined) {
      const text = JSON.stringify(known);
      if (text !== shown.current) {
        shown.current = text;
        setData(known as T);
      }
    }
    const when = seenAt.get(url);
    const lookAgain = tick !== ranTick.current;
    ranTick.current = tick;
    const fresh =
      !lookAgain && known !== undefined && !!when && stillFresh(Date.now() - when.at, when.version, shared.version());
    const away = () => where !== null && !where.now;
    let notYet = away();
    if (!notYet && !fresh) load(known !== undefined);

    const live = PERIOD_OVER.test(url) ? null : LIVE_REPORT.exec(url);
    const every = refreshMs ?? (live ? LIVE_FALLBACK_MS : undefined);
    const again = () => {
      shared.changed();
      load(true);
    };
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
