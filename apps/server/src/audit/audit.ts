import { db, getSite, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { carriedBy } from '../spend/room';
import { busy } from '../lib/load';
import { randomId } from '../lib/crypto';
import {
  agedInput,
  agedPages,
  copyKeeper,
  hidesFromGoogle,
  madeCheckGently,
  meantToBeFound,
  neverDrawn,
  openForms,
  parsePage as readPage,
  type AgedPage,
  type AgedReport,
  type MadeReport,
  type OpenForm,
} from '@ranktape/engine';
import { ROBOT_NAMES, openPage, type FetchResult } from '../growth/safe-fetch';
import { isAllowed, parseRobots } from '../growth/robots';
import { knownPages, siteBase } from '../links/routes';
import { NET_REVENUE } from '../analytics/money';
import { orElse, tell } from '../lib/fellback';

export type Severity = 'error' | 'warning' | 'notice';

/**
 * What Site check looks for. `rule` is the claim in the engine's rulebook that stands behind the tip, shown
 * under it with the page it comes from. audit.test.ts fails on a tip that repeats something the rulebook
 * calls false.
 */
export const ISSUES: Record<string, { severity: Severity; title: string; fix: string; rule?: string }> = {
  broken: {
    severity: 'error',
    title: 'Page not found or broken',
    fix: 'Bring the page back, or redirect it (301) to the closest working page and update the links that point here. Gone for good is fine too: then remove the links.',
    rule: 'g-404-normal',
  },
  server_error: {
    severity: 'error',
    title: 'Server error',
    fix: 'The server failed (5xx). Check your hosting logs; search engines drop pages that keep failing.',
    rule: 'g-5xx-ignored',
  },
  broken_links: {
    severity: 'error',
    title: 'Links to broken pages',
    fix: 'Update or remove links that lead to missing pages. Visitors who click them leave.',
  },
  noindex_in_sitemap: {
    severity: 'error',
    title: 'In the sitemap but hidden from Google',
    fix: 'The sitemap says "list this page" and its noindex says "don\'t". Remove the noindex, or take the page out of the sitemap.',
  },
  blocked_in_sitemap: {
    severity: 'warning',
    title: 'In the sitemap but blocked by robots.txt',
    fix: 'Allow the page in robots.txt or remove it from the sitemap.',
    rule: 'g-tech-robots-unlikely',
  },
  missing_title: {
    severity: 'error',
    title: 'Missing page title',
    fix: 'Add a <title> that says what the page offers, in the words people search with.',
    rule: 'g-title-every-page',
  },
  duplicate_title: {
    severity: 'warning',
    title: 'Same title as other pages',
    fix: 'Give every page its own title, so people can tell them apart in the results.',
    rule: 'g-title-no-boilerplate',
  },
  long_title: {
    severity: 'notice',
    title: 'Title may be cut short in Google (over 60 characters)',
    fix: 'Put the words that matter first, so what is cut is the part you can lose.',
    rule: 'g-title-cut',
  },
  short_title: {
    severity: 'notice',
    title: 'Very short title',
    fix: 'Say what it is, and who it is for or what they get.',
    rule: 'g-title-concise',
  },
  missing_description: {
    severity: 'warning',
    title: 'Missing meta description',
    fix: 'Write a sentence or two: what people get here, and who it is for.',
    rule: 'g-description-used',
  },
  duplicate_description: {
    severity: 'notice',
    title: 'Same description as other pages',
    fix: 'Write each page its own. Short of time? Start with the home page and your busiest pages.',
    rule: 'g-description-unique',
  },
  long_description: {
    severity: 'notice',
    title: 'Description may be cut short (over 160 characters)',
    fix: 'Put the reason to click in the first sentence.',
    rule: 'g-description-cut',
  },
  missing_h1: {
    severity: 'warning',
    title: 'No main heading (H1)',
    fix: 'Add one H1 that says what the page is about.',
    rule: 'g-title-from-h1',
  },
  multiple_h1: {
    severity: 'notice',
    title: 'Several main headings (H1)',
    fix: 'Not a ranking problem. One clear H1 makes it easier for Google to pick the right title.',
    rule: 'g-title-from-h1',
  },
  slow: {
    severity: 'warning',
    title: 'Slow server response (over 1.5 s)',
    fix: 'Add caching or a CDN, or upgrade hosting. Slow pages lose visitors before they load.',
    rule: 'g-crawl-slows',
  },
  empty_html: {
    severity: 'warning',
    title: 'Arrives almost empty (under 40 words)',
    fix: "If you see text on the page but we don't, scripts are drawing it. Send it ready-made from the server (prerender or SSR), so readers that don't run scripts see it too.",
    rule: 'g-ssr',
  },
  missing_canonical: {
    severity: 'notice',
    title: 'No canonical link',
    fix: 'Add <link rel="canonical" href="(this page URL)">, so search engines know this is the main address, not a copy.',
    rule: 'g-canonical-strong',
  },
  canonical_elsewhere: {
    severity: 'notice',
    title: 'Canonical points to another page',
    fix: 'Fine if this page is a copy. If not, point the canonical to the page itself.',
    rule: 'g-canonical-strong',
  },
  redirect_links: {
    severity: 'notice',
    title: 'Links that go through a redirect',
    fix: 'Link straight to the final URL, so visitors skip the extra hop.',
  },
  img_alt: {
    severity: 'notice',
    title: 'Images without alt text',
    fix: "Say what each picture shows. It helps people who can't see it, and image search.",
    rule: 'g-alt-text',
  },
  mixed_content: {
    severity: 'warning',
    title: 'Loads insecure (http) files on a secure page',
    fix: 'Change those http:// links to https:// so browsers do not block them or warn visitors.',
  },
  password_in_address: {
    severity: 'error',
    title: 'A quick press shows the password in the address',
    fix: 'Add method="post" to the <form> tag. Without it, a press before the page\'s script has arrived (a slow phone) opens the page again with every field in its address, where your host\'s logs and every script on the page can read them.',
    rule: 'gh-form-get-leak',
  },
  typed_in_address: {
    severity: 'warning',
    title: 'A quick press shows what people typed in the address',
    fix: 'Add method="post" to the <form> tag. Without it, a press before the page\'s script has arrived (a slow phone) opens the page again with their email in its address, and the form does nothing.',
    rule: 'gh-form-get-leak',
  },
  bad_jsonld: {
    severity: 'warning',
    title: 'Broken structured data',
    fix: "Fix the JSON-LD so search engines can read it, then try it in Google's Rich Results Test.",
    rule: 'g-schema-test',
  },
  no_structured_data: {
    severity: 'notice',
    title: 'No structured data on the home page',
    fix: 'Add Organization (and Product or SoftwareApplication) JSON-LD that says who you are.',
    rule: 'g-schema-understand',
  },
  missing_og: {
    severity: 'notice',
    title: 'No social preview (Open Graph)',
    fix: 'Add og:title and og:image so links look good on X, LinkedIn, WhatsApp and Slack.',
    rule: 'fb-og-guess',
  },
  no_viewport: {
    severity: 'warning',
    title: 'Not set up for mobile (no viewport)',
    fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    rule: 'g-mobile',
  },
  no_lang: {
    severity: 'notice',
    title: 'No language set',
    fix: 'Add lang="en" (or your language) to the <html> tag, so screen readers say the words right.',
    rule: 'w3c-lang-assistive',
  },
  large_html: {
    severity: 'notice',
    title: 'Very large page HTML (over 1 MB)',
    fix: 'Trim inline data and scripts; large pages load slowly on phones.',
  },
  not_in_sitemap: {
    severity: 'notice',
    title: 'Indexable page missing from the sitemap',
    fix: 'Add it to sitemap.xml so search engines can find it.',
    rule: 'g-sitemap-discover',
  },
  copied_page: {
    severity: 'warning',
    title: 'One page with a word swapped',
    fix: 'Give each of these pages something true only there: a price, a photo, a customer, a number. If there is nothing to add, keep the one people use most and redirect (301) the others to it.',
    rule: 'g-no-doorways',
  },
  old_year: {
    severity: 'notice',
    title: 'Still says an old year',
    fix: 'Bring the page up to date first, then change the year. Keep its address.',
    rule: 'g-hc-no-fake-dates',
  },
  orphan: {
    severity: 'notice',
    title: 'No internal links point here',
    fix: 'Link to it from pages about the same thing.',
    rule: 'g-links-find-pages',
  },
};

/**
 * Fewer words than this in the HTML we were sent is an empty shell, not a short page (the checkout check's
 * line too).
 */
const EMPTY_WORDS = 40;

const WEIGHT: Record<Severity, number> = { error: 10, warning: 4, notice: 1 };
/** Pages compared with each other, word by word, in one check. Their words are held in memory until the end. */
const MOST_COMPARED = 600;
/** Letters kept of each: more than enough to know a copy. */
const LETTERS_KEPT = 12_000;
const SKIP_EXT =
  /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|json|xml|txt|zip|gz|rar|7z|mp4|webm|mp3|wav|woff2?|ttf|eot|dmg|exe|apk|csv|xlsx?|docx?|pptx?)$/i;

interface PageFacts {
  title: string;
  description: string;
  robots: string;
  canonical: string;
  ogTitle: boolean;
  ogImage: boolean;
  h1: number;
  lang: string;
  viewport: boolean;
  jsonLd: string[];
  imgNoAlt: number;
  links: string[];
  insecure: number;
  /** forms that would put what people type in the address (engine: forms.ts) */
  open: OpenForm[];
  words: number;
}

export async function parsePage(html: string, pageUrl: string): Promise<PageFacts> {
  const f: PageFacts = {
    title: '',
    description: '',
    robots: '',
    canonical: '',
    ogTitle: false,
    ogImage: false,
    h1: 0,
    lang: '',
    viewport: false,
    jsonLd: [],
    imgNoAlt: 0,
    links: [],
    insecure: 0,
    open: [],
    words: 0,
  };
  const secure = pageUrl.startsWith('https:');
  let inTitle = false;
  let ld: string | null = null;
  const rw = new HTMLRewriter()
    .on('html', { element: (e) => void (f.lang = e.getAttribute('lang') || '') })
    .on('title', {
      element: (e) => {
        inTitle = true;
        e.onEndTag(() => void (inTitle = false));
      },
      text: (t) => void (inTitle && (f.title += t.text)),
    })
    .on('meta', {
      element: (e) => {
        const name = (e.getAttribute('name') || e.getAttribute('property') || '').toLowerCase();
        const content = e.getAttribute('content') || '';
        if (name === 'description') f.description = content.trim();
        else if (name === 'robots' || name === 'googlebot') f.robots += ' ' + content.toLowerCase();
        else if (name === 'og:title') f.ogTitle = !!content;
        else if (name === 'og:image') f.ogImage = !!content;
        else if (name === 'viewport') f.viewport = true;
      },
    })
    .on('link', {
      element: (e) => {
        const rel = (e.getAttribute('rel') || '').toLowerCase();
        const href = e.getAttribute('href') || '';
        if (rel === 'canonical') f.canonical = href;
        if (secure && rel === 'stylesheet' && href.startsWith('http://')) f.insecure++;
      },
    })
    .on('h1', { element: () => void f.h1++ })
    .on('img', {
      element: (e) => {
        if (!e.hasAttribute('alt')) f.imgNoAlt++;
        if (secure && (e.getAttribute('src') || '').startsWith('http://')) f.insecure++;
      },
    })
    .on('script', {
      element: (e) => {
        if (secure && (e.getAttribute('src') || '').startsWith('http://')) f.insecure++;
        if ((e.getAttribute('type') || '').toLowerCase() === 'application/ld+json') {
          ld = '';
          e.onEndTag(() => {
            f.jsonLd.push(ld ?? '');
            ld = null;
          });
        }
      },
      text: (t) => void (ld !== null && (ld += t.text)),
    })
    .on('a', {
      element: (e) => {
        const href = e.getAttribute('href');
        if (href && f.links.length < 500) f.links.push(href);
      },
    });
  await rw.transform(new Response(html)).text();
  f.open = openForms(html);
  f.title = f.title.replace(/\s+/g, ' ').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ');
  f.words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  return f;
}

function normalizeUrl(href: string, base: string, hosts: Set<string>): string | null {
  if (/^(mailto|tel|javascript|data|sms|whatsapp):/i.test(href)) return null;
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  // host includes the port: another app on the same machine (localhost:3300) is not this site.
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !hosts.has(u.host)) return null;
  if (SKIP_EXT.test(u.pathname)) return null;
  u.hash = '';
  // Drop tracking parameters so /page?utm_source=x is the same page.
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_|rt_|ref$|fbclid|gclid|msclkid|ttclid|li_fat_id)/i.test(k)) u.searchParams.delete(k);
  return u.toString();
}

const pathKey = (url: string) => {
  try {
    const p = new URL(url).pathname;
    return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
  } catch {
    return url;
  }
};

async function sitemapUrls(
  base: string,
  extra: string[],
  fetcher: (u: string) => Promise<FetchResult>,
  max: number,
): Promise<string[]> {
  const queue = [...new Set([...extra, `${base}/sitemap.xml`])];
  const seen = new Set<string>();
  const urls: string[] = [];
  while (queue.length && seen.size < 20 && urls.length < max) {
    const sm = queue.shift()!;
    if (seen.has(sm)) continue;
    seen.add(sm);
    try {
      const res = await fetcher(sm);
      if (res.status !== 200) continue;
      const locs = [...res.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'));
      if (/<sitemapindex/i.test(res.text)) queue.push(...locs.slice(0, 50));
      else urls.push(...locs);
    } catch (e) {
      // A missing sitemap is reported by the readiness checks; this says why it couldn't be read.
      tell('[audit] reading a sitemap', sm, e);
    }
  }
  return urls.slice(0, max);
}

interface Crawled {
  url: string;
  status: number;
  finalUrl: string;
  ms: number;
  bytes: number;
  html: boolean;
  facts: PageFacts | null;
  inSitemap: boolean;
  blocked: boolean;
  /** it arrived empty and there is no copy of it: what is on it, and its own tags, are unknown to us */
  unseen?: boolean;
  /** read from its host's plain copy, which leaves out canonical tags and structured data */
  fromCopy?: boolean;
  /** its maker says it hands robots a finished copy that we can't see */
  kept?: boolean;
  /** its words without the menu and the footer, to compare with the other pages */
  own?: string;
  /** an old year or an old date on it */
  aged?: AgedPage;
}

export interface AuditSummary {
  score: number;
  pages: number;
  errors: number;
  warnings: number;
  notices: number;
  issues: Array<{
    type: string;
    severity: Severity;
    title: string;
    fix: string;
    rule?: string;
    count: number;
    priority: number;
    pages: Array<{ url: string; pageviews: number; revenue: number; detail?: string }>;
  }>;
  newIssues?: number;
  fixedIssues?: number;
  sitemapUrls: number;
  limited: boolean;
  /** pages that are one page with a word swapped, and pages that went out of date. */
  made?: MadeReport;
  aged?: AgedReport;
}

const running = new Set<string>();
let active = 0;
const MAX_PARALLEL_AUDITS = 2;

async function auditLimit(site: Site): Promise<number> {
  return site.team_id ? (await carriedBy(site.team_id)).auditPages : 100;
}

/** Start an audit in the background; returns its id. */
export async function startAudit(
  site: Site,
  trigger: 'manual' | 'weekly' = 'manual',
  opts: { limit?: number; fetcher?: (u: string) => Promise<FetchResult> } = {},
): Promise<string> {
  if (running.has(site.id)) {
    const cur = await db.get<{ id: string }>(
      "SELECT id FROM audits WHERE site_id = ? AND status IN ('queued', 'running') ORDER BY started_at DESC LIMIT 1",
      site.id,
    );
    if (cur) return cur.id;
  }
  const id = randomId(12);
  const limit = Math.min(opts.limit ?? (await auditLimit(site)), 10_000);
  await db.run(
    "INSERT INTO audits (id, site_id, status, trigger, started_at, pages_limit) VALUES (?, ?, 'queued', ?, ?, ?)",
    id,
    site.id,
    trigger,
    Date.now(),
    limit,
  );
  running.add(site.id);
  void (async () => {
    while (active >= MAX_PARALLEL_AUDITS) await Bun.sleep(1000);
    active++;
    try {
      await crawl(site, id, limit, opts.fetcher ?? ((u) => openPage(u, { timeoutMs: 10_000, maxBytes: 2_000_000 })));
    } catch (e) {
      await db.run(
        "UPDATE audits SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
        (e as Error).message.slice(0, 300),
        Date.now(),
        id,
      );
    } finally {
      active--;
      running.delete(site.id);
    }
  })();
  return id;
}

async function crawl(
  site: Site,
  auditId: string,
  limit: number,
  fetcher: (u: string) => Promise<FetchResult>,
): Promise<void> {
  await db.run("UPDATE audits SET status = 'running' WHERE id = ?", auditId);
  const base = siteBase(site);
  const baseHost = new URL(base).host;
  const hosts = new Set([baseHost, baseHost.startsWith('www.') ? baseHost.slice(4) : `www.${baseHost}`]);

  let robots = parseRobots('');
  try {
    const r = await fetcher(`${base}/robots.txt`);
    if (r.status === 200) robots = parseRobots(r.text);
  } catch (e) {
    // No robots.txt we can read: everything is treated as allowed.
    tell('[audit] reading robots.txt', base, e);
  }
  const fromSitemap = (await sitemapUrls(base, robots.sitemaps, fetcher, limit * 3))
    .map((u) => normalizeUrl(u, base, hosts))
    .filter((u): u is string => !!u);
  const sitemapSet = new Set(fromSitemap);
  const popular = (await knownPages(site).catch(orElse([] as string[], '[audit] the most visited pages', site.domain)))
    .slice(0, 100)
    .map((p) => normalizeUrl(p, base, hosts))
    .filter((u): u is string => !!u);

  const queue: string[] = [];
  const queued = new Set<string>();
  const push = (u: string) => {
    if (!queued.has(u)) {
      queued.add(u);
      queue.push(u);
    }
  };
  push(normalizeUrl('/', base, hosts)!);
  popular.forEach(push);
  fromSitemap.forEach(push);

  const pages = new Map<string, Crawled>();
  const inbound = new Map<string, number>();
  let compared = 0;
  /** What only the whole page can say: its own words, and whether it is out of date. */
  const wordsOn = (html: string, url: string, facts: PageFacts): Pick<Crawled, 'own' | 'aged'> => {
    if (compared >= MOST_COMPARED) return {};
    compared++;
    const p = readPage(html, url, {
      finalUrl: url,
      status: 200,
      ms: 0,
      xRobots: '',
      contentType: 'text/html',
      depth: 0,
      ownWords: true,
    });
    return {
      own: (p.own ?? '').slice(0, LETTERS_KEPT),
      aged: agedPages(agedInput([{ ...p, robots: facts.robots }])).pages[0],
    };
  };
  const allowed = (u: string) => {
    const path = new URL(u).pathname;
    return isAllowed(robots, ROBOT_NAMES, path) && isAllowed(robots, 'Googlebot', path);
  };

  async function visit(url: string) {
    if (!allowed(url)) {
      pages.set(url, {
        url,
        status: 0,
        finalUrl: url,
        ms: 0,
        bytes: 0,
        html: false,
        facts: null,
        inSitemap: sitemapSet.has(url),
        blocked: true,
      });
      return;
    }
    let res: FetchResult;
    try {
      res = await fetcher(url);
    } catch (e) {
      // The page is kept as unreachable (status 0); the log keeps why.
      tell('[audit] opening a page', url, e);
      pages.set(url, {
        url,
        status: 0,
        finalUrl: url,
        ms: 0,
        bytes: 0,
        html: false,
        facts: null,
        inSitemap: sitemapSet.has(url),
        blocked: false,
      });
      return;
    }
    const html =
      /text\/html|application\/xhtml/i.test(res.headers.get('content-type') || '') ||
      /^\s*<!doctype html|<html/i.test(res.text.slice(0, 500));
    const facts = html && res.status < 400 ? await parsePage(res.text, res.url) : null;
    if (facts && hidesFromGoogle(res.headers.get('x-robots-tag') || '')) facts.robots = `noindex ${facts.robots}`;
    const finalUrl = normalizeUrl(res.url, base, hosts) ?? res.url;
    const unseen = Boolean(facts) && neverDrawn(res);
    pages.set(url, {
      url,
      status: res.status,
      finalUrl,
      ms: res.ms,
      bytes: res.text.length,
      html,
      facts,
      inSitemap: sitemapSet.has(url),
      blocked: false,
      unseen,
      fromCopy: Boolean(res.copy) && !unseen,
      kept: unseen && !res.copy && copyKeeper(res.text) !== null,
      ...(facts && res.status < 300 && !unseen ? wordsOn(res.text, finalUrl, facts) : {}),
    });
    if (facts && !/nofollow/.test(facts.robots)) {
      for (const href of facts.links) {
        const target = normalizeUrl(href, res.url, hosts);
        if (!target || target === url) continue;
        inbound.set(target, (inbound.get(target) ?? 0) + 1);
        if (queued.size < limit * 3) push(target);
      }
    }
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length && pages.size < limit) {
      const url = queue[cursor++]!;
      await visit(url);
      if (pages.size % 10 === 0) await db.run('UPDATE audits SET pages_crawled = ? WHERE id = ?', pages.size, auditId);
      await Bun.sleep(150);
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const summary = await summarize(site, [...pages.values()], inbound, sitemapSet, queue.length > pages.size);
  const prev = await db.get<{ summary: string }>(
    "SELECT summary FROM audits WHERE site_id = ? AND status = 'done' AND id != ? ORDER BY started_at DESC LIMIT 1",
    site.id,
    auditId,
  );
  if (prev) {
    // A kind of issue we stopped looking for isn't one the owner fixed.
    const before = new Set(
      inTodaysWords(JSON.parse(prev.summary) as AuditSummary).issues?.flatMap((i) =>
        i.pages.map((p) => `${i.type}|${p.url}`),
      ) ?? [],
    );
    const now = new Set(summary.issues.flatMap((i) => i.pages.map((p) => `${i.type}|${p.url}`)));
    summary.newIssues = [...now].filter((k) => !before.has(k)).length;
    summary.fixedIssues = [...before].filter((k) => !now.has(k)).length;
  }
  await db.run(
    "UPDATE audits SET status = 'done', finished_at = ?, pages_crawled = ?, score = ?, summary = ? WHERE id = ?",
    Date.now(),
    pages.size,
    summary.score,
    JSON.stringify(summary),
    auditId,
  );
  // Keep the last 10 audits per site.
  const old = await db.all<{ id: string }>(
    'SELECT id FROM audits WHERE site_id = ? ORDER BY started_at DESC OFFSET 10',
    site.id,
  );
  for (const o of old) {
    await db.run('DELETE FROM audit_pages WHERE audit_id = ?', o.id);
    await db.run('DELETE FROM audits WHERE id = ?', o.id);
  }

  async function summarize(
    site: Site,
    list: Crawled[],
    inbound: Map<string, number>,
    sitemap: Set<string>,
    limited: boolean,
  ): Promise<AuditSummary> {
    const traffic = await pageTraffic(site);
    const issuesByPage = new Map<string, Array<{ type: string; detail?: string }>>();
    const add = (url: string, type: string, detail?: string) => {
      const arr = issuesByPage.get(url) ?? [];
      arr.push({ type, detail });
      issuesByPage.set(url, arr);
    };
    const byUrl = new Map(list.map((p) => [p.url, p]));
    const indexable = list.filter(
      (p) =>
        p.facts &&
        p.status < 300 &&
        !hidesFromGoogle(p.facts.robots) &&
        (!p.facts.canonical || pathKey(new URL(p.facts.canonical, p.url).toString()) === pathKey(p.url)),
    );
    const dupes = (key: (p: Crawled) => string) => {
      const m = new Map<string, string[]>();
      for (const p of indexable) {
        // An app that draws itself sends the same title for every address: that says nothing about its pages.
        if (p.unseen) continue;
        const k = key(p);
        if (k) m.set(k, [...(m.get(k) ?? []), p.url]);
      }
      return m;
    };
    const titles = dupes((p) => p.facts!.title.toLowerCase());
    const descs = dupes((p) => p.facts!.description.toLowerCase());

    for (const p of list) {
      if (p.blocked) {
        if (p.inSitemap) add(p.url, 'blocked_in_sitemap');
        continue;
      }
      if (p.status >= 500 || p.status === 0) add(p.url, 'server_error', p.status ? `HTTP ${p.status}` : 'No response');
      else if (p.status >= 400) add(p.url, 'broken', `HTTP ${p.status}`);
      if (p.ms > 1500) add(p.url, 'slow', `${(p.ms / 1000).toFixed(1)} s`);
      if (p.bytes > 1_000_000) add(p.url, 'large_html', `${Math.round(p.bytes / 1024)} KB`);
      const f = p.facts;
      if (!f) continue;
      const noindex = hidesFromGoogle(f.robots);
      if (noindex && p.inSitemap) add(p.url, 'noindex_in_sitemap');
      if (!f.title) add(p.url, 'missing_title');
      else {
        if (f.title.length > 60) add(p.url, 'long_title', `${f.title.length} characters`);
        if (f.title.length < 15) add(p.url, 'short_title', f.title);
        if (!noindex && (titles.get(f.title.toLowerCase())?.length ?? 0) > 1) add(p.url, 'duplicate_title', f.title);
      }
      if (!f.description) add(p.url, 'missing_description');
      else {
        if (f.description.length > 160) add(p.url, 'long_description', `${f.description.length} characters`);
        if (!noindex && (descs.get(f.description.toLowerCase())?.length ?? 0) > 1) add(p.url, 'duplicate_description');
      }
      if (f.h1 === 0 && !p.unseen) add(p.url, 'missing_h1');
      if (f.h1 > 1) add(p.url, 'multiple_h1', `${f.h1} H1s`);
      if (!noindex && f.words < EMPTY_WORDS && !p.kept)
        add(p.url, 'empty_html', f.words === 1 ? '1 word' : `${f.words} words`);
      if (!f.canonical && (p.unseen || p.fromCopy)) {
        // It may well have one: we only know it isn't in what we were given.
      } else if (!f.canonical) add(p.url, 'missing_canonical');
      else {
        try {
          if (pathKey(new URL(f.canonical, p.url).toString()) !== pathKey(p.url))
            add(p.url, 'canonical_elsewhere', f.canonical);
        } catch {
          add(p.url, 'canonical_elsewhere', f.canonical);
        }
      }
      if (f.imgNoAlt) add(p.url, 'img_alt', `${f.imgNoAlt} images`);
      if (f.insecure) add(p.url, 'mixed_content', `${f.insecure} files`);
      // A page read from its host's plain copy has no forms in it, so it is never accused.
      const open = f.open[0];
      if (open)
        add(
          p.url,
          open.what === 'password' ? 'password_in_address' : 'typed_in_address',
          `?${open.fields.map((n) => `${n}=…`).join('&')}`,
        );
      const badLd = f.jsonLd.filter((s) => {
        try {
          JSON.parse(s);
          return false;
        } catch {
          return true;
        }
      }).length;
      if (badLd) add(p.url, 'bad_jsonld');
      if (pathKey(p.url) === '/' && !f.jsonLd.length && !p.kept && !p.fromCopy) add(p.url, 'no_structured_data');
      if (!f.ogTitle || !f.ogImage) add(p.url, 'missing_og');
      if (!f.viewport) add(p.url, 'no_viewport');
      if (!f.lang) add(p.url, 'no_lang');
      if (
        !noindex &&
        p.status < 300 &&
        sitemap.size &&
        !p.inSitemap &&
        meantToBeFound({ canonical: f.canonical, finalUrl: p.finalUrl ?? p.url, url: p.url })
      )
        add(p.url, 'not_in_sitemap');
      if (p.inSitemap && !inbound.get(p.url) && pathKey(p.url) !== '/') add(p.url, 'orphan');
      // Links from this page to broken or redirecting pages.
      const broken: string[] = [];
      let redirects = 0;
      for (const href of f.links) {
        const t = normalizeUrl(href, p.url, hosts);
        const target = t ? byUrl.get(t) : undefined;
        if (!target) continue;
        if (target.status >= 400) broken.push(pathKey(target.url));
        else if (target.finalUrl !== target.url && pathKey(target.finalUrl) !== pathKey(target.url)) redirects++;
      }
      if (broken.length) add(p.url, 'broken_links', [...new Set(broken)].slice(0, 5).join(', '));
      if (redirects) add(p.url, 'redirect_links', `${redirects} links`);
      if (p.aged?.why === 'year' && !noindex) add(p.url, 'old_year', p.aged.says);
    }

    const readable = indexable.filter((p) => p.own !== undefined);
    const made = await madeCheckGently(readable.map((p) => ({ url: p.url, title: p.facts!.title, text: p.own! })));
    for (const g of made.groups)
      for (const p of g.pages) add(p.url, 'copied_page', `${g.shared} (${g.pages.length} pages)`);
    const aged: AgedReport = {
      read: readable.length,
      pages: readable.flatMap((p) => (p.aged ? [{ ...p.aged, url: p.url }] : [])).slice(0, 100),
    };

    // Rank: severity × traffic × money.
    const groups = new Map<string, AuditSummary['issues'][number]>();
    let errors = 0;
    let warnings = 0;
    let notices = 0;
    let weighted = 0;
    let weights = 0;
    for (const p of list) {
      const t = traffic.get(pathKey(p.url)) ?? { pageviews: 0, revenue: 0 };
      const pageWeight = 1 + Math.log10(1 + t.pageviews) + (t.revenue > 0 ? 1 : 0);
      const issues = issuesByPage.get(p.url) ?? [];
      let pageScore = 100;
      for (const i of issues) {
        const def = ISSUES[i.type]!;
        if (def.severity === 'error') errors++;
        else if (def.severity === 'warning') warnings++;
        else notices++;
        pageScore -= def.severity === 'error' ? 25 : def.severity === 'warning' ? 8 : 2;
        const g = groups.get(i.type) ?? {
          type: i.type,
          severity: def.severity,
          title: def.title,
          fix: def.fix,
          count: 0,
          priority: 0,
          pages: [],
        };
        g.count++;
        g.priority += WEIGHT[def.severity] * pageWeight;
        g.pages.push({
          url: p.url,
          pageviews: t.pageviews,
          revenue: Math.round(t.revenue * 100) / 100,
          detail: i.detail,
        });
        groups.set(i.type, g);
      }
      weighted += Math.max(0, pageScore) * pageWeight;
      weights += pageWeight;
    }
    const issues = [...groups.values()]
      .map((g) => ({
        ...g,
        priority: Math.round(g.priority),
        pages: g.pages.sort((a, b) => b.revenue - a.revenue || b.pageviews - a.pageviews).slice(0, 50),
      }))
      .sort((a, b) => b.priority - a.priority);

    const rows = list.map((p) => {
      const t = traffic.get(pathKey(p.url)) ?? { pageviews: 0, revenue: 0 };
      return [
        auditId,
        p.url,
        p.status,
        p.finalUrl,
        p.ms,
        p.bytes,
        p.facts?.title ?? null,
        p.facts?.description ?? null,
        p.facts?.words ?? null,
        p.inSitemap ? 1 : 0,
        t.pageviews,
        t.revenue,
        JSON.stringify(issuesByPage.get(p.url) ?? []),
      ];
    });
    const cols = [
      'audit_id',
      'url',
      'status',
      'final_url',
      'ms',
      'bytes',
      'title',
      'description',
      'words',
      'in_sitemap',
      'pageviews',
      'revenue',
      'issues',
    ];
    await db.insertMany(
      'audit_pages',
      cols,
      rows,
      `(audit_id, url) DO UPDATE SET ${cols
        .slice(2)
        .map((c) => `${c} = excluded.${c}`)
        .join(', ')}`,
    );

    return {
      score: weights ? Math.round(weighted / weights) : 0,
      pages: list.length,
      errors,
      warnings,
      notices,
      issues,
      sitemapUrls: sitemap.size,
      limited,
      made: { ...made, groups: made.groups.slice(0, 8).map((g) => ({ ...g, pages: g.pages.slice(0, 100) })) },
      aged,
    };
  }
}

/** Pageviews and entry revenue per path in the last 30 days (to rank issues by what matters). */
async function pageTraffic(site: Site): Promise<Map<string, { pageviews: number; revenue: number }>> {
  const m = new Map<string, { pageviews: number; revenue: number }>();
  try {
    const [pv, rev] = await Promise.all([
      query<{ p: string; n: number }>(
        `SELECT path AS p, count() AS n FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'pageview' AND ts > now() - INTERVAL 30 DAY GROUP BY path ORDER BY n DESC LIMIT 10000`,
        { site: site.id },
      ),
      query<{ p: string; r: number }>(
        `SELECT e AS p, sum(x) AS r FROM (SELECT session_id, any(entry_path) AS e, ${NET_REVENUE} AS x FROM ${EVENTS}
           WHERE site_id = {site:String} AND ts > now() - INTERVAL 30 DAY GROUP BY session_id) WHERE x > 0 GROUP BY e`,
        { site: site.id },
      ),
    ]);
    const key = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
    for (const r of pv) m.set(key(r.p), { pageviews: r.n + (m.get(key(r.p))?.pageviews ?? 0), revenue: 0 });
    for (const r of rev) m.set(key(r.p), { pageviews: m.get(key(r.p))?.pageviews ?? 0, revenue: r.r });
  } catch (e) {
    // Issues are then ranked by severity only.
    tell('[audit] the traffic per page', site.domain, e);
  }
  return m;
}

// reads

export async function listAudits(siteId: string) {
  return await db.all<{
    id: string;
    status: string;
    trigger: string;
    started_at: number;
    finished_at: number | null;
    pages_crawled: number;
    pages_limit: number;
    score: number | null;
    error: string | null;
  }>(
    'SELECT id, status, trigger, started_at, finished_at, pages_crawled, pages_limit, score, error FROM audits WHERE site_id = ? ORDER BY started_at DESC LIMIT 10',
    siteId,
  );
}

interface AuditRow {
  id: string;
  site_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  trigger: string;
  started_at: number;
  finished_at: number | null;
  pages_crawled: number;
  pages_limit: number;
  score: number | null;
  summary: string;
  error: string | null;
}

export async function getAudit(siteId: string, id: string | 'latest') {
  const row =
    id === 'latest'
      ? await db.get<AuditRow>('SELECT * FROM audits WHERE site_id = ? ORDER BY started_at DESC LIMIT 1', siteId)
      : await db.get<AuditRow>('SELECT * FROM audits WHERE site_id = ? AND id = ?', siteId, id);
  if (!row) return null;
  return { ...row, summary: inTodaysWords(JSON.parse(row.summary || '{}') as Partial<AuditSummary>) };
}

/**
 * A finished check keeps what it found, not how we worded it: a tip we have since corrected is shown
 * corrected at once, and a kind of issue we no longer believe in is dropped with its count, without waiting
 * for the next check.
 */
export function inTodaysWords(s: Partial<AuditSummary>): Partial<AuditSummary> {
  if (!s.issues) return s;
  const retired = s.issues.filter((i) => !ISSUES[i.type]);
  const gone = (severity: Severity) => retired.filter((i) => i.severity === severity).reduce((n, i) => n + i.count, 0);
  const left = (n: number | undefined, severity: Severity) => (n === undefined ? n : Math.max(0, n - gone(severity)));
  return {
    ...s,
    errors: left(s.errors, 'error'),
    warnings: left(s.warnings, 'warning'),
    notices: left(s.notices, 'notice'),
    issues: s.issues
      .filter((i) => ISSUES[i.type])
      .map((i) => ({ ...i, title: ISSUES[i.type]!.title, fix: ISSUES[i.type]!.fix, rule: ISSUES[i.type]!.rule })),
  };
}

export async function auditPages(auditId: string, opts: { issue?: string; limit?: number; offset?: number } = {}) {
  const rows = (
    await db.all<{
      url: string;
      status: number;
      final_url: string;
      ms: number;
      bytes: number;
      title: string | null;
      description: string | null;
      words: number | null;
      in_sitemap: number;
      pageviews: number;
      revenue: number;
      issues: string;
    }>('SELECT * FROM audit_pages WHERE audit_id = ? ORDER BY revenue DESC, pageviews DESC', auditId)
  )
    .map((r) => ({ ...r, issues: JSON.parse(r.issues) as Array<{ type: string; detail?: string }> }))
    .filter((r) => !opts.issue || r.issues.some((i) => i.type === opts.issue));
  const offset = opts.offset ?? 0;
  return { total: rows.length, pages: rows.slice(offset, offset + Math.min(opts.limit ?? 100, 500)) };
}

/** Weekly re-audit for sites that ran an audit before (checked every 6 hours). */
export function startAuditLoop(): () => void {
  const tick = () =>
    busy() || void check().catch((e) => console.error('[audit] weekly check failed:', (e as Error).message));
  const check = async () => {
    const due = await db.all<{ site_id: string }>(
      `SELECT site_id FROM audits GROUP BY site_id HAVING max(started_at) < ? AND count(*) FILTER (WHERE status = 'done') > 0`,
      Date.now() - 7 * 86_400_000,
    );
    for (const { site_id } of due) {
      const site = getSite(site_id);
      if (site && !site.domain.endsWith('.local')) await startAudit(site, 'weekly');
    }
  };
  const t = setInterval(tick, 6 * 3_600_000);
  return () => clearInterval(t);
}
