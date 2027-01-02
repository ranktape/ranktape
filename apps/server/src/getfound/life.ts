import { keyOf } from './paths';
import type { MapPage, Stage } from './pages';

/**
 * A page's life in Google, from Google's own answer about it (the URL Inspection API of Search Console, 2,000
 * questions a day for one property): not known, known, read, kept. Or stopped, by one thing that can be named
 * and taken away.
 *
 * Google answers in enums and in one English line. The enums decide; its line is only kept to be shown.
 * developers.google.com/webmaster-tools/v1/urlInspection.index/UrlInspectionResult
 */
export interface Inspected {
  verdict?: string;
  coverageState?: string;
  robotsTxtState?: string;
  indexingState?: string;
  pageFetchState?: string;
  lastCrawlTime?: string;
  googleCanonical?: string;
  userCanonical?: string;
}

export type Stop = 'noindex' | 'robots' | 'gone' | 'empty' | 'server' | 'door' | 'moved' | 'double';

export interface Answer {
  stage: Stage;
  stop: Stop | null;
  /** Google's own line about it */
  said: string;
  read: number | null;
  /** the page Google shows in its place */
  canonical?: string;
}

const FETCH: Record<string, Stop> = {
  SOFT_404: 'empty',
  NOT_FOUND: 'gone',
  BLOCKED_ROBOTS_TXT: 'robots',
  ACCESS_DENIED: 'door',
  ACCESS_FORBIDDEN: 'door',
  BLOCKED_4XX: 'door',
  SERVER_ERROR: 'server',
  INTERNAL_CRAWL_ERROR: 'server',
  REDIRECT_ERROR: 'moved',
};

const same = (a: string, b: string): boolean => {
  if (!URL.canParse(a) || !URL.canParse(b)) return true;
  const [x, y] = [new URL(a), new URL(b)];
  return x.host.replace(/^www\./, '') === y.host.replace(/^www\./, '') && keyOf(x.pathname) === keyOf(y.pathname);
};

export function answerOf(url: string, r: Inspected): Answer {
  const at = r.lastCrawlTime ? Date.parse(r.lastCrawlTime) : NaN;
  const base = { said: (r.coverageState ?? '').slice(0, 120), read: Number.isFinite(at) ? at : null };
  if (r.verdict === 'PASS' || r.verdict === 'PARTIAL') return { ...base, stage: 'kept', stop: null };
  if (/^BLOCKED_BY_(META_TAG|HTTP_HEADER)$/.test(r.indexingState ?? ''))
    return { ...base, stage: 'stopped', stop: 'noindex' };
  if (r.robotsTxtState === 'DISALLOWED') return { ...base, stage: 'stopped', stop: 'robots' };
  const fetched = FETCH[r.pageFetchState ?? ''];
  if (fetched) return { ...base, stage: 'stopped', stop: fetched };
  if (r.googleCanonical && !same(r.googleCanonical, url))
    return { ...base, stage: 'stopped', stop: 'double', canonical: r.googleCanonical };
  if (/redirect/i.test(base.said)) return { ...base, stage: 'stopped', stop: 'moved' };
  if (base.read) return { ...base, stage: 'read', stop: null };
  return { ...base, stage: /unknown/i.test(base.said) ? 'unknown' : 'known', stop: null };
}

/** What stands in the way, and what to do about it. Said as one person tells another. */
export const STOPS: Record<Stop, { says: string; fix: string }> = {
  noindex: {
    says: 'The page itself says "don\'t list me"',
    fix: 'Take the noindex tag (or the X-Robots-Tag header) off this page.',
  },
  robots: { says: 'Your robots.txt keeps Google out', fix: 'Allow this address in robots.txt.' },
  gone: {
    says: 'Google got "not found"',
    fix: 'Bring the page back, or send its address to the page that replaced it (301).',
  },
  empty: {
    says: 'Google opened it and saw nothing',
    fix: 'Put the words of the page in its first HTML (server rendering or prerendering), not only in code that runs later.',
  },
  server: {
    says: 'Your server failed when Google came',
    fix: 'Find what makes this address answer 5xx, and make it answer 200.',
  },
  door: {
    says: 'Google was asked to sign in',
    fix: 'Let the page open without signing in, or leave it out of your links.',
  },
  moved: {
    says: 'It sends Google somewhere else',
    fix: 'Link straight to the address it ends at, and send the old one there in one step (301).',
  },
  double: {
    says: 'Google shows another page in its place',
    fix: 'Say what only this page says, and point its canonical tag at itself. Or drop it, if the other page is enough.',
  },
};
export const WAITS: Record<Exclude<Stage, 'kept' | 'stopped'>, { says: string; fix: string }> = {
  unknown: { says: "Google hasn't heard of it", fix: 'Nothing to do: it is on your map now.' },
  known: {
    says: "Google knows it, and hasn't come yet",
    fix: 'Link to it from your home page. Google comes sooner to a page that others point to.',
  },
  read: {
    says: "Google read it, and didn't keep it",
    fix: 'Give it something no other page says: your own numbers, pictures or answer. Then link to it from a page Google keeps.',
  },
};

const DAY = 86_400_000;
/**
 * Which pages to ask Google about now. New ones first; then those not kept yet, a day after the last
 * question; then the kept ones, the most visited of them every other day and the rest every week.
 */
export function toAsk(pages: MapPage[], now: number, most: number): MapPage[] {
  const due = (p: MapPage): number => {
    if (p.is === 'new') return -1;
    const g = p.google;
    if (!g) return p.is === 'ok' ? 4 : -1;
    const age = now - g.asked;
    if (g.stage !== 'kept') return p.is === 'ok' && age > DAY ? 3 : -1;
    if (age > 7 * DAY) return 2;
    return p.people > 0 && age > 2 * DAY ? 1 : -1;
  };
  return pages
    .map((p) => ({ p, d: due(p) }))
    .filter((x) => x.d >= 0)
    .sort((a, b) => b.d - a.d || (a.p.google?.asked ?? 0) - (b.p.google?.asked ?? 0) || b.p.people - a.p.people)
    .slice(0, most)
    .map((x) => x.p);
}

export interface Move {
  path: string;
  was: Stage | 'new';
  now: Stage;
  why: string;
  from: number;
  at: number;
}

/** Write Google's answer on the page. Returns the move, when the page is somewhere else than before. */
export function take(p: MapPage, a: Answer, now: number): Move | null {
  const before = p.google;
  p.google = {
    stage: a.stage,
    said: a.stop ? STOPS[a.stop].says : a.said,
    asked: now,
    read: a.read,
    ...(a.canonical ? { canonical: a.canonical } : {}),
  };
  if (before?.stage === a.stage) return null;
  return {
    path: p.path,
    was: before?.stage ?? 'new',
    now: a.stage,
    why: a.stop ? STOPS[a.stop].says : a.stage === 'kept' ? '' : WAITS[a.stage as 'read'].says,
    from: before?.asked ?? now,
    at: now,
  };
}
