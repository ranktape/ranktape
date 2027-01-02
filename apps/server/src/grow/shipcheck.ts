import { pathOf, type SearchData } from '@ranktape/engine';
import type { Site } from '../db/app';
import { ours, searchFor } from './traffic';

/**
 * Ship Check: before a release, what the pages it removes or moves bring today, and one answer: go, careful
 * or stop. The warning clipfen needed: "Stop.
 */

interface ShipPlan {
  /** pages the release deletes: paths or addresses; "/tools/*" covers a whole section */
  removed?: string[];
  /** pages that move to a new address (with a redirect, or not) */
  moved?: Array<{ from: string; to: string; redirect?: boolean }>;
  /** pages whose words or layout change a lot */
  changed?: string[];
  /**
   * instead of removed: every page the site will have after the release; any page bringing people that isn't
   * listed is removed
   */
  after?: string[];
}

interface PageAtRisk {
  page: string;
  how: 'removed' | 'moved' | 'moved_no_redirect' | 'changed';
  to?: string;
  google_clicks: number;
  google_views: number;
  search_visits: number;
  ai_visits: number;
  sales: number;
}

interface ShipVerdict {
  verdict: 'go' | 'careful' | 'stop' | 'unknown';
  /** the answer, in one sentence */
  say: string;
  /** what removed pages (and moves without a redirect) carry of the whole site, 0 to 1 */
  share: { google_views: number; google_clicks: number; search_visits: number };
  sales_at_risk: number;
  pages: PageAtRisk[];
  /** what was known: Google's numbers, our visits, both or neither */
  seen: { google: string | null; visits: boolean };
  next: string;
}

interface PageNumbers {
  clicks: number;
  views: number;
  visits: number;
  ai: number;
  sales: number;
}

const MAX_PAGES = 2000;

/** "/pricing/" and "https://site.com/pricing?x" are the page "/pricing". */
function cleanPath(raw: string): string {
  const p = pathOf(raw.trim());
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/** A page given as "/tools/*" covers every page under /tools/. */
function matcher(raw: string): (page: string) => boolean {
  const t = raw.trim();
  if (t.endsWith('*')) {
    const prefix = cleanPath(t.slice(0, -1) || '/');
    return (page) => page === prefix || page.startsWith(prefix === '/' ? '/' : `${prefix}/`);
  }
  const exact = cleanPath(t);
  return (page) => page === exact;
}

/**
 * Google's numbers per page: the two windows Search Console gave (the last 7 days and the 14 before), or the
 * searches.
 */
function googleByPage(search: SearchData | null): Map<string, { clicks: number; views: number }> {
  const by = new Map<string, { clicks: number; views: number }>();
  const add = (page: string, clicks: number, views: number) => {
    const p = cleanPath(page);
    const had = by.get(p) ?? { clicks: 0, views: 0 };
    by.set(p, { clicks: had.clicks + (Number(clicks) || 0), views: had.views + (Number(views) || 0) });
  };
  const windows = [search?.now, search?.before].filter((w): w is NonNullable<typeof w> => Boolean(w?.pages?.length));
  if (windows.length) for (const w of windows) for (const r of w.pages) add(r.page, r.clicks, r.impressions);
  else for (const r of search?.queries ?? []) add(r.page, r.clicks, r.impressions);
  return by;
}

/** "2 of every 3", "1 in 12", "almost all": a share as people say it. */
export function asPeopleSay(share: number): string {
  if (share >= 0.95) return 'almost all';
  if (share >= 0.25) {
    let best = { n: 1, d: 2, off: 1 };
    for (let d = 2; d <= 5; d++)
      for (let n = 1; n < d; n++) {
        const off = Math.abs(n / d - share);
        if (off < best.off - 1e-9) best = { n, d, off };
      }
    return `${best.n} of every ${best.d}`;
  }
  return `1 in ${Math.max(2, Math.round(1 / Math.max(share, 0.001)))}`;
}

export function judgeShip(plan: ShipPlan, numbers: Map<string, PageNumbers>, seen: ShipVerdict['seen']): ShipVerdict {
  const all = [...numbers.values()];
  const total = all.reduce(
    (t, n) => ({ clicks: t.clicks + n.clicks, views: t.views + n.views, visits: t.visits + n.visits }),
    { clicks: 0, views: 0, visits: 0 },
  );
  const pages: PageAtRisk[] = [];
  const taken = new Set<string>();
  const of = (page: string): PageNumbers => numbers.get(page) ?? { clicks: 0, views: 0, visits: 0, ai: 0, sales: 0 };
  const push = (page: string, how: PageAtRisk['how'], to?: string) => {
    if (taken.has(page) || pages.length >= MAX_PAGES) return;
    taken.add(page);
    const n = of(page);
    pages.push({
      page,
      how,
      ...(to ? { to } : {}),
      google_clicks: n.clicks,
      google_views: n.views,
      search_visits: n.visits,
      ai_visits: n.ai,
      sales: n.sales,
    });
  };
  for (const raw of (plan.removed ?? []).slice(0, MAX_PAGES)) {
    const hit = matcher(raw);
    const known = [...numbers.keys()].filter(hit);
    if (known.length) for (const p of known) push(p, 'removed');
    else if (!raw.trim().endsWith('*')) push(cleanPath(raw), 'removed');
  }
  if (plan.after?.length) {
    const keep = plan.after.slice(0, 20_000).map(matcher);
    for (const [page, n] of numbers)
      if ((n.views || n.visits || n.clicks || n.ai) && !keep.some((k) => k(page))) push(page, 'removed');
  }
  for (const m of (plan.moved ?? []).slice(0, MAX_PAGES))
    push(cleanPath(m.from), m.redirect === false ? 'moved_no_redirect' : 'moved', cleanPath(m.to));
  for (const raw of (plan.changed ?? []).slice(0, MAX_PAGES)) {
    const hit = matcher(raw);
    for (const p of [...numbers.keys()].filter(hit)) push(p, 'changed');
    if (!raw.trim().endsWith('*')) push(cleanPath(raw), 'changed');
  }
  pages.sort((a, b) => b.google_views - a.google_views || b.search_visits - a.search_visits || b.sales - a.sales);

  const lost = pages.filter((p) => p.how === 'removed' || p.how === 'moved_no_redirect');
  const sum = (list: PageAtRisk[], k: 'google_clicks' | 'google_views' | 'search_visits' | 'sales') =>
    list.reduce((t, p) => t + p[k], 0);
  const share = {
    google_views: total.views ? sum(lost, 'google_views') / total.views : 0,
    google_clicks: total.clicks ? sum(lost, 'google_clicks') / total.clicks : 0,
    search_visits: total.visits ? sum(lost, 'search_visits') / total.visits : 0,
  };
  const moved = pages.filter((p) => p.how === 'moved');
  const movedShare = total.views
    ? sum(moved, 'google_views') / total.views
    : total.visits
      ? sum(moved, 'search_visits') / total.visits
      : 0;
  const changedShare = total.views
    ? sum(
        pages.filter((p) => p.how === 'changed'),
        'google_views',
      ) / total.views
    : 0;
  const sales = sum(lost, 'sales');
  const worst = Math.max(share.google_views, share.google_clicks, share.search_visits);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  const n = lost.length;
  const pagesWord = `${n} page${n === 1 ? '' : 's'}`;
  const bring = n === 1 ? 'brings' : 'bring';
  const what =
    share.google_views >= share.search_visits && total.views
      ? `${asPeopleSay(share.google_views)} Google views`
      : `${asPeopleSay(share.search_visits)} visits from search`;

  let verdict: ShipVerdict['verdict'];
  let say: string;
  if (!seen.google && !seen.visits) {
    verdict = 'unknown';
    say =
      "We can't see what these pages bring yet: no Google numbers and no visits recorded. Check Search Console before removing pages.";
  } else if (worst >= 0.2 || sales > 0) {
    verdict = 'stop';
    say = `Stop. This update removes ${pagesWord} that ${bring} ${what}${sales ? `, and ${sales} sale${sales === 1 ? '' : 's'} in 28 days` : ''}.`;
  } else if (worst >= 0.05 || movedShare >= 0.2 || changedShare >= 0.5) {
    verdict = 'careful';
    say =
      worst >= 0.05
        ? `Careful. This update removes ${pagesWord} that ${bring} ${what}.`
        : movedShare >= 0.2
          ? `Careful. Pages that bring ${asPeopleSay(movedShare)} Google views move to new addresses: each needs a permanent redirect (301).`
          : `Careful. This update rewrites the pages that bring ${asPeopleSay(changedShare)} Google views. Keep the words people search for.`;
  } else {
    verdict = 'go';
    say = n
      ? `Go. The ${pagesWord} this update removes ${bring} ${worst ? what : 'nothing we can see'}.`
      : 'Go. Nothing this update changes brings many people today.';
  }
  const next =
    verdict === 'stop'
      ? 'Keep these pages, or move each one with a permanent redirect (301) to the closest page that still answers the same search. Then check again.'
      : verdict === 'careful'
        ? 'Give every moved or removed page that brings people a permanent redirect (301) to the closest page, and keep its title and main words. After going live, call ship with live: true.'
        : verdict === 'unknown'
          ? 'Read Search Console for these pages (send_search_console_data), then check again.'
          : 'Go live, then call ship with live: true so results are measured from today.';
  return {
    verdict,
    say,
    share: {
      google_views: r(share.google_views),
      google_clicks: r(share.google_clicks),
      search_visits: r(share.search_visits),
    },
    sales_at_risk: sales,
    pages: pages.slice(0, 50),
    seen,
    next,
  };
}

/** Ship Check for a site, from what we know of its pages today. */
export async function shipCheck(site: Site, plan: ShipPlan): Promise<ShipVerdict> {
  const [search, signals] = await Promise.all([searchFor(site), ours.signals(site)]);
  const numbers = new Map<string, PageNumbers>();
  for (const [page, g] of googleByPage(search))
    numbers.set(page, { clicks: g.clicks, views: g.views, visits: 0, ai: 0, sales: 0 });
  for (const s of signals ?? []) {
    const page = cleanPath(s.page);
    const had = numbers.get(page) ?? { clicks: 0, views: 0, visits: 0, ai: 0, sales: 0 };
    numbers.set(page, { ...had, visits: had.visits + s.fromSearch, ai: had.ai + s.fromAi, sales: had.sales + s.sales });
  }
  return judgeShip(plan, numbers, {
    google: search ? search.source : null,
    visits: signals !== null && signals.length > 0,
  });
}
