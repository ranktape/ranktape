import { useSyncExternalStore } from 'react';

/**
 * Everything you see is in the URL (?site=…&view=…&period=…&f.channel=…), so any screen can be bookmarked or
 * shared, and the browser's back button works.
 */
export const VIEWS = [
  'sites',
  'overview',
  'watch',
  'live',
  'ai',
  'crawls',
  'revenue',
  'sources',
  'links',
  'visitors',
  'onboarded',
  'behaviour',
  'funnels',
  'journeys',
  'goals',
  'retention',
  'seo',
  'audit',
  'grow',
  'alerts',
  'settings',
] as const;
export type View = (typeof VIEWS)[number];

export const PERIODS = [
  'today',
  'yesterday',
  '24h',
  '7d',
  '30d',
  '90d',
  '12m',
  'month',
  'lastmonth',
  'custom',
] as const;
export type Period = (typeof PERIODS)[number];

export interface Route {
  view: View;
  site?: string;
  period: Period;
  from?: string;
  to?: string;
  filters: Record<string, string>;
  /** page-specific state: tab, open link, open visit… */
  params: Record<string, string>;
}

const RESERVED = new Set(['site', 'view', 'period', 'from', 'to', 'share']);

/**
 * The dates an address without any means. The dashboard opens on the week, beside the week before it: that is
 * what somebody looks at every day. Every other screen keeps 30 days. From screen to screen the dates go
 * along, so one number stays one number.
 */
export const startDates = (view: View): Period => (view === 'overview' ? '7d' : '30d');
/**
 * A longer look somebody chose for their dashboard is there the next time too. A day isn't: it is empty every
 * morning.
 */
const KEPT = 'rt-dates';
const KEEP: ReadonlySet<Period> = new Set(['7d', '30d', '90d', '12m']);
const shared = (): boolean => window.location.pathname.startsWith('/share/');
function datesKept(view: View): Period {
  if (view !== 'overview' || shared()) return startDates(view);
  try {
    const p = localStorage.getItem(KEPT) as Period | null;
    return p && KEEP.has(p) ? p : startDates(view);
  } catch {
    return startDates(view);
  }
}
function keepDates(r: Route): void {
  if (r.view !== 'overview' || !KEEP.has(r.period) || shared()) return;
  try {
    localStorage.setItem(KEPT, r.period);
  } catch {}
}

function parse(): Route {
  const q = new URLSearchParams(window.location.search);
  const filters: Record<string, string> = {};
  const params: Record<string, string> = {};
  q.forEach((v, k) => {
    if (k.startsWith('f.')) filters[k.slice(2)] = v;
    else if (!RESERVED.has(k)) params[k] = v;
  });
  const rawView = q.get('view') || 'overview';
  const view = (VIEWS as readonly string[]).includes(rawView) ? (rawView as View) : 'overview';
  const p = q.get('period');
  return {
    view,
    site: q.get('site') ?? undefined,
    period: p && (PERIODS as readonly string[]).includes(p) ? (p as Period) : datesKept(view),
    from: q.get('from') ?? undefined,
    to: q.get('to') ?? undefined,
    filters,
    params,
  };
}

function toSearch(r: Route): string {
  const q = new URLSearchParams();
  const share = new URLSearchParams(window.location.search).get('share');
  if (r.site) q.set('site', r.site);
  if (r.view !== 'overview') q.set('view', r.view);
  if (r.period !== startDates(r.view)) q.set('period', r.period);
  if (r.period === 'custom') {
    if (r.from) q.set('from', r.from);
    if (r.to) q.set('to', r.to);
  }
  for (const [k, v] of Object.entries(r.filters)) q.set(`f.${k}`, v);
  for (const [k, v] of Object.entries(r.params)) if (v !== '' && v !== undefined) q.set(k, v);
  if (share) q.set('share', share);
  const s = q.toString();
  return s ? `?${s}` : '';
}
/**
 * The address of a route. With nothing to say about it that is the page alone: "//" would be another
 * website's, and a browser refuses to go there.
 */
const addressOf = (r: Route): string => window.location.pathname + toSearch(r);

let current = parse();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/**
 * A screen whose code hasn't arrived yet is waited for with the old screen still up, so moving between tabs
 * never blanks the page for a spinner. `held` is where a press asked to go meanwhile (the tabs show it at
 * once).
 */
type History = 'push' | 'replace' | 'none';
let held: { route: Route; history: History } | null = null;
let heldFor = 0;
/** Given a screen, the promise of its code when that isn't ready yet (App.tsx says which). */
let gate: ((view: View) => Promise<unknown> | null) | null = null;
/**
 * Never wait longer than this: on a broken connection the screen comes, with its own spinner, rather than
 * nothing.
 */
export const HOLD_MAX_MS = 4000;

export function holdUntilReady(g: typeof gate): void {
  gate = g;
}

function apply(next: Route, history: History): void {
  const viewChange = next.view !== current.view;
  current = next;
  const url = addressOf(next);
  if (history === 'push') window.history.pushState(null, '', url);
  else if (history === 'replace') window.history.replaceState(null, '', url);
  if (viewChange && history !== 'none') window.scrollTo({ top: 0 });
  emit();
}

/** Go to `next`, or, if its screen's code is still on its way, keep this screen up until it's there. */
function arrive(next: Route, history: History, viewChange: boolean): void {
  const code = viewChange ? (gate?.(next.view) ?? null) : null;
  if (code) {
    held = { route: next, history };
    const mine = ++heldFor;
    emit();
    void Promise.race([code.catch(() => undefined), new Promise((r) => setTimeout(r, HOLD_MAX_MS))]).then(() => {
      if (mine !== heldFor || !held) return;
      const h = held;
      held = null;
      apply(h.route, h.history);
    });
    return;
  }
  if (held && !viewChange) {
    // Still waiting for the same screen: this change goes with it.
    held = { route: next, history: history === 'none' ? 'none' : held.history === 'push' ? 'push' : history };
    emit();
    return;
  }
  held = null;
  heldFor++;
  apply(next, history);
}

window.addEventListener('popstate', () => {
  // The address already changed: only the screen waits.
  const next = parse();
  arrive(next, 'none', next.view !== (held?.route ?? current).view);
});

export function getRoute(): Route {
  return current;
}

/**
 * Change the route. Switching view starts a new history entry (back button works) and clears page-specific
 * params unless given; other changes replace the current entry.
 */
export function navigate(patch: Partial<Route>, opts: { replace?: boolean } = {}): void {
  const from = held?.route ?? current;
  const viewChange = patch.view !== undefined && patch.view !== from.view;
  const next: Route = {
    ...from,
    ...patch,
    filters: patch.filters ?? from.filters,
    params: patch.params ?? (viewChange ? {} : from.params),
  };
  if (patch.period) keepDates(next);
  arrive(next, viewChange && !opts.replace ? 'push' : 'replace', viewChange);
}

/**
 * Where you asked to go: the route on screen, or the one a press asked for while its screen's code arrives.
 * The tabs follow this, so the selection moves the moment you press.
 */
export function useAskedRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => held?.route ?? current,
  );
}

/** Update one page param (null removes it). */
export function setParam(key: string, value: string | null): void {
  const params = { ...(held?.route ?? current).params };
  if (value === null || value === '') delete params[key];
  else params[key] = value;
  navigate({ params });
}

/** Update several page params at once (null removes). */
export function setParams(patch: Record<string, string | null>): void {
  const params = { ...(held?.route ?? current).params };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === '') delete params[k];
    else params[k] = v;
  }
  navigate({ params });
}

export function useRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** Query string for stats endpoints: period (+ custom range) and filters. */
export function statsQuery(
  r: Pick<Route, 'period' | 'from' | 'to' | 'filters'>,
  extra: Record<string, string> = {},
): string {
  const q = new URLSearchParams({ period: r.period });
  if (r.period === 'custom') {
    if (r.from) q.set('from', r.from);
    if (r.to) q.set('to', r.to);
  }
  for (const [k, v] of Object.entries(r.filters)) q.set(`f.${k}`, v);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}
