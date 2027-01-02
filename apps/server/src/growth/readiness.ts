import {
  geminiDoor,
  hidesFromGoogle,
  iconOf,
  leftoverWords,
  leftoversIn,
  neverDrawn,
  ownSite,
  parseRobots as readRobots,
  type Leftover,
  type OwnSite,
} from '@ranktape/engine';
import { engineFetcher } from '../grow/fetcher';
import { openPage, safeFetch, type FetchResult } from './safe-fetch';
import { isAllowed, parseRobots } from './robots';

type CheckStatus = 'pass' | 'warn' | 'fail' | 'info';
export interface Check {
  id: string;
  group: 'AI search' | 'Google & Bing' | 'Clicks & sharing' | 'Basics';
  status: CheckStatus;
  title: string;
  detail: string;
  fix?: string;
  /** how fast fixing it can pay off */
  speed?: 'today' | 'days' | 'weeks';
}
interface Readiness {
  url: string;
  checkedAt: string;
  score: number;
  checks: Check[];
}

interface PageFacts {
  title: string;
  description: string;
  robotsMeta: string;
  canonical: string;
  ogTitle: string;
  ogImage: string;
  icon: string;
  h1: number;
  lang: string;
  viewport: boolean;
  jsonLd: number;
}

export async function readPage(html: string): Promise<PageFacts> {
  const f: PageFacts = {
    title: '',
    description: '',
    robotsMeta: '',
    canonical: '',
    ogTitle: '',
    ogImage: '',
    icon: '',
    h1: 0,
    lang: '',
    viewport: false,
    jsonLd: 0,
  };
  let inTitle = false;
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
        if (name === 'description') f.description = content;
        if (name === 'robots' || name === 'googlebot') f.robotsMeta = `${f.robotsMeta} ${content.toLowerCase()}`.trim();
        if (name === 'og:title') f.ogTitle = content;
        if (name === 'og:image') f.ogImage = content;
        if (name === 'viewport') f.viewport = true;
      },
    })
    .on('link[rel~="icon"]', { element: (e) => void (f.icon ||= e.getAttribute('href') || '') })
    .on('link[rel="canonical"]', { element: (e) => void (f.canonical = e.getAttribute('href') || '') })
    .on('h1', { element: () => void f.h1++ })
    .on('script[type="application/ld+json"]', { element: () => void f.jsonLd++ });
  await rw.transform(new Response(html)).text();
  f.title = f.title.replace(/\s+/g, ' ').trim();
  return f;
}

/** AI and search bots that decide whether people can FIND you. Blocking these hides you. */
const DISCOVERY_BOTS: Array<{ token: string; who: string; why: string; group: Check['group'] }> = [
  { token: 'Googlebot', who: 'Google Search', why: 'You disappear from Google.', group: 'Google & Bing' },
  {
    token: 'Bingbot',
    who: 'Bing',
    why: 'Bing feeds Copilot, DuckDuckGo and much of ChatGPT search.',
    group: 'Google & Bing',
  },
  {
    token: 'OAI-SearchBot',
    who: 'ChatGPT search',
    why: "ChatGPT can't show or cite your pages in its search answers.",
    group: 'AI search',
  },
  {
    token: 'ChatGPT-User',
    who: 'ChatGPT (live visits)',
    why: "ChatGPT can't open your page when a user asks about it.",
    group: 'AI search',
  },
  { token: 'PerplexityBot', who: 'Perplexity', why: "Perplexity can't cite you.", group: 'AI search' },
  {
    token: 'Claude-SearchBot',
    who: 'Claude search',
    why: "Claude can't find you when it searches the web.",
    group: 'AI search',
  },
];
/**
 * Training-only bots: blocking them is a business choice and does NOT remove you from AI search.
 * Google-Extended isn't one of them.
 */
const TRAINING_BOTS = ['GPTBot', 'ClaudeBot', 'CCBot', 'Bytespider'];

function pct(n: number, total: number) {
  return Math.round((n / total) * 100);
}

/** The tool that made the site signed it: its icon in the tab, its picture on every shared link, or its title. */
function leftoverCheck(left: Leftover[]): Check {
  return {
    id: 'leftovers',
    group: 'Clicks & sharing',
    status: left.some((l) => l.what === 'title') ? 'fail' : 'warn',
    title: `Your site still wears ${leftoverWords(left)}`,
    detail:
      "People see it in the browser tab, in Google and on every link to you, and it says the site isn't finished.",
    fix: 'Put your own there: an icon from your logo (square, 96×96 or bigger), a share picture (1200×630), and a title that says what you offer.',
    speed: 'today',
  };
}

/** May search engines list it? A free address that names the owner's domain is hidden by its host, on purpose. */
export const listedCheck = (noindex: boolean, site: OwnSite | null): Check => {
  const own = site?.host;
  const lost = site?.state === 'dead' ? 'doesn’t open' : site?.state === 'back' ? 'sends people back here' : null;
  return lost
    ? {
        id: 'noindex',
        group: 'Google & Bing',
        status: 'fail',
        title: `Your pages say the real address is ${own}, and it ${lost}`,
        detail: `Google is ${noindex ? 'kept out of this address and sent' : 'told to list that one: it is sent'} to a place that leads nowhere.`,
        fix: `If ${own} is yours, connect it to your app in your host's domain settings. If you never bought it, take that line (the canonical tag) out of your pages.`,
        speed: 'today',
      }
    : own
      ? {
          id: 'noindex',
          group: 'Google & Bing',
          status: 'warn',
          title: `This is your free address: Google lists ${own}`,
          detail: `Your pages name ${own} as the real address, so that is the one people find.`,
          fix: `If ${own} is yours, open it once with your tag on it. RankTape then offers to use it as this site's address, with all your numbers.`,
          speed: 'today',
        }
      : noindex
        ? {
            id: 'noindex',
            group: 'Google & Bing',
            status: 'fail',
            title: 'Your homepage tells search engines NOT to list it',
            detail: 'A "noindex" tag hides this page from Google, Bing and AI search.',
            fix: 'Remove the noindex robots tag (often a leftover "discourage search engines" setting).',
            speed: 'today',
          }
        : {
            id: 'noindex',
            group: 'Google & Bing',
            status: 'pass',
            title: 'Homepage can be listed by search engines',
            detail: 'No "noindex" tag found.',
          };
};

export async function checkReadiness(base: string): Promise<Readiness> {
  const origin = new URL(base).origin;
  const settle = <T>(p: Promise<T>) =>
    p.then(
      (v) => ({ ok: true as const, v }),
      (e: Error) => ({ ok: false as const, e }),
    );
  const [home, robotsRes, sitemapRes, llmsRes] = await Promise.all([
    settle(openPage(base)),
    settle(safeFetch(origin + '/robots.txt', { maxBytes: 500_000 })),
    settle(safeFetch(origin + '/sitemap.xml', { maxBytes: 5_000_000 })),
    settle(safeFetch(origin + '/llms.txt', { maxBytes: 500_000 })),
  ]);

  const checks: Check[] = [];
  if (!home.ok || home.v.status >= 400) {
    checks.push({
      id: 'reachable',
      group: 'Basics',
      status: 'fail',
      title: 'Your homepage could not be loaded',
      detail: home.ok ? `The server answered with status ${home.v.status}.` : home.e.message,
      fix: 'Make sure the site is online and the address is correct.',
      speed: 'today',
    });
    return { url: base, checkedAt: new Date().toISOString(), score: 0, checks };
  }
  const page: FetchResult = home.v;
  const facts = await readPage(page.text);
  const icon = await iconOf(page.url, facts.icon, engineFetcher);
  const left = leftoversIn({
    title: facts.title,
    description: facts.description,
    picture: facts.ogImage,
    icon: icon.print,
  });
  const xRobots = (page.headers.get('x-robots-tag') || '').toLowerCase();

  // Basics
  const isLocal = /^(localhost|127\.)/.test(new URL(page.url).hostname);
  checks.push(
    new URL(page.url).protocol === 'https:' || isLocal
      ? {
          id: 'https',
          group: 'Basics',
          status: 'pass',
          title: 'Secure connection (HTTPS)',
          detail: 'Visitors and Google trust secure sites.',
        }
      : {
          id: 'https',
          group: 'Basics',
          status: 'fail',
          title: 'Site is not using HTTPS',
          detail: 'Browsers show "Not secure", which scares visitors away.',
          fix: 'Turn on free HTTPS (Cloudflare or your host usually has a one-click option).',
          speed: 'today',
        },
  );
  checks.push(
    page.ms <= 1500
      ? {
          id: 'speed',
          group: 'Basics',
          status: 'pass',
          title: `Homepage responds fast (${(page.ms / 1000).toFixed(1)}s)`,
          detail: 'Fast pages keep visitors and rank better.',
        }
      : {
          id: 'speed',
          group: 'Basics',
          status: 'warn',
          title: `Homepage is slow to respond (${(page.ms / 1000).toFixed(1)}s)`,
          detail: 'Slow first response delays everything else.',
          fix: 'Use a CDN like Cloudflare (free) and enable page caching.',
          speed: 'days',
        },
  );
  checks.push(
    facts.viewport
      ? {
          id: 'mobile',
          group: 'Basics',
          status: 'pass',
          title: 'Mobile-friendly setup',
          detail: 'The page tells phones how to display it.',
        }
      : {
          id: 'mobile',
          group: 'Basics',
          status: 'fail',
          title: 'Not set up for phones',
          detail: 'Most visitors use phones; the page may look tiny.',
          fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the <head>.',
          speed: 'today',
        },
  );

  // Google & Bing
  const noindex = hidesFromGoogle(facts.robotsMeta) || hidesFromGoogle(xRobots);
  checks.push(listedCheck(noindex, await ownSite(page.url, facts.canonical, engineFetcher)));
  const t = facts.title;
  checks.push(
    !t
      ? {
          id: 'title',
          group: 'Clicks & sharing',
          status: 'fail',
          title: 'Homepage has no title',
          detail: 'The title is the blue link people click in Google.',
          fix: 'Add a clear title: what you do + for whom, under 60 characters.',
          speed: 'days',
        }
      : t.length > 65
        ? {
            id: 'title',
            group: 'Clicks & sharing',
            status: 'warn',
            title: `Title is too long (${t.length} characters)`,
            detail: `"${t.slice(0, 80)}…" gets cut off in Google results.`,
            fix: 'Keep it under 60 characters and put the most important words first.',
            speed: 'days',
          }
        : t.length < 15
          ? {
              id: 'title',
              group: 'Clicks & sharing',
              status: 'warn',
              title: 'Title is very short',
              detail: `"${t}" doesn't say enough to earn the click.`,
              fix: 'Say what you do and for whom, e.g. "GST invoicing for freelancers | Acme".',
              speed: 'days',
            }
          : { id: 'title', group: 'Clicks & sharing', status: 'pass', title: 'Good title length', detail: `"${t}"` },
  );
  const d = facts.description;
  checks.push(
    !d
      ? {
          id: 'description',
          group: 'Clicks & sharing',
          status: 'warn',
          title: 'No meta description',
          detail: 'Google invents a snippet from random page text, which usually gets fewer clicks.',
          fix: 'Write 1–2 sentences (120–155 characters) that promise a clear benefit.',
          speed: 'days',
        }
      : d.length > 170
        ? {
            id: 'description',
            group: 'Clicks & sharing',
            status: 'warn',
            title: 'Meta description is too long',
            detail: 'It will be cut off in search results.',
            fix: 'Keep it between 120 and 155 characters.',
            speed: 'days',
          }
        : {
            id: 'description',
            group: 'Clicks & sharing',
            status: 'pass',
            title: 'Has a meta description',
            detail: `"${d.slice(0, 120)}${d.length > 120 ? '…' : ''}"`,
          },
  );
  const unseen = neverDrawn(page);
  if (!unseen)
    checks.push(
      facts.h1 === 1
        ? {
            id: 'h1',
            group: 'Google & Bing',
            status: 'pass',
            title: 'One main heading (H1)',
            detail: 'Search engines and AI understand the page topic.',
          }
        : {
            id: 'h1',
            group: 'Google & Bing',
            status: 'warn',
            title: facts.h1 ? `${facts.h1} main headings (H1)` : 'No main heading (H1)',
            detail: 'Pages should have exactly one H1 that states the topic.',
            fix: 'Use one <h1> with your main promise; use <h2> for sections.',
            speed: 'weeks',
          },
    );
  if (facts.canonical || !(unseen || page.copy))
    checks.push(
      facts.canonical
        ? {
            id: 'canonical',
            group: 'Google & Bing',
            status: 'pass',
            title: 'Canonical link set',
            detail: 'Prevents duplicate-page confusion.',
          }
        : {
            id: 'canonical',
            group: 'Google & Bing',
            status: 'info',
            title: 'No canonical link',
            detail: 'Usually fine, but it helps avoid duplicate versions of the same page.',
            fix: 'Add <link rel="canonical" href="https://yoursite.com/">.',
            speed: 'weeks',
          },
    );

  // Sitemap (from robots.txt or /sitemap.xml)
  const robotsText = robotsRes.ok && robotsRes.v.status === 200 ? robotsRes.v.text : '';
  const robots = parseRobots(robotsText);
  const sitemapOk = sitemapRes.ok && sitemapRes.v.status === 200 && /<(urlset|sitemapindex)/i.test(sitemapRes.v.text);
  const sitemapPages = sitemapOk ? (sitemapRes.v.text.match(/<loc>/gi) || []).length : 0;
  checks.push(
    sitemapOk || robots.sitemaps.length
      ? {
          id: 'sitemap',
          group: 'Google & Bing',
          status: 'pass',
          title: 'Sitemap found',
          detail: sitemapOk ? `Lists ${sitemapPages} URLs.` : `Declared in robots.txt: ${robots.sitemaps[0]}`,
        }
      : {
          id: 'sitemap',
          group: 'Google & Bing',
          status: 'warn',
          title: 'No sitemap found',
          detail: 'A sitemap helps Google and Bing discover all your pages faster.',
          fix: 'Most site builders create one automatically (e.g. /sitemap.xml). Then submit it in Google Search Console and Bing Webmaster Tools.',
          speed: 'days',
        },
  );

  // AI search & discovery bots (robots.txt)
  if (!robotsText) {
    checks.push({
      id: 'robots',
      group: 'AI search',
      status: 'pass',
      title: 'No robots.txt: all search and AI bots are allowed',
      detail: 'Nothing blocks Google, Bing, ChatGPT or Perplexity from finding you.',
    });
  } else {
    const blocked = DISCOVERY_BOTS.filter((b) => !isAllowed(robots, b.token, '/'));
    for (const b of DISCOVERY_BOTS) {
      const ok = !blocked.includes(b);
      checks.push(
        ok
          ? {
              id: `bot-${b.token}`,
              group: b.group,
              status: 'pass',
              title: `${b.who} can read your site`,
              detail: `${b.token} is allowed in robots.txt.`,
            }
          : {
              id: `bot-${b.token}`,
              group: b.group,
              status: 'fail',
              title: `${b.who} is blocked`,
              detail: `robots.txt blocks ${b.token}. ${b.why}`,
              fix: `Remove the "Disallow: /" rule for ${b.token} in robots.txt (or add "User-agent: ${b.token}" + "Allow: /").`,
              speed: 'today',
            },
      );
    }
    const trainingBlocked = TRAINING_BOTS.filter((tkn) => !isAllowed(robots, tkn, '/'));
    if (trainingBlocked.length) {
      checks.push({
        id: 'training-bots',
        group: 'AI search',
        status: 'info',
        title: `AI training bots blocked: ${trainingBlocked.join(', ')}`,
        detail:
          'This is your choice. It stops AI companies training on your content, but does not remove you from AI search answers.',
      });
    }
    const gemini = geminiDoor(readRobots(robotsText));
    if (gemini.door === 'closing' || (gemini.door === 'shut' && gemini.named)) {
      const shut = gemini.door === 'shut';
      checks.push({
        id: 'bot-Google-Extended',
        group: 'AI search',
        status: 'warn',
        title: shut ? 'The Gemini app is kept out' : 'The Gemini app is kept out from 2027',
        detail: shut
          ? 'robots.txt blocks Google-Extended. Google uses that name for AI training, and to decide whether the Gemini app may answer from your pages. Google Search is not touched.'
          : 'Your no to AI training covers Google-Extended from 2027, and that name also decides whether the Gemini app may answer from your pages.',
        fix: 'To be in its answers, add "User-agent: Google-Extended" and "Allow: /" to your robots.txt. They also let Google train on your pages, so it is your choice.',
        speed: 'weeks',
      });
    }
  }
  const llmsOk =
    llmsRes.ok && llmsRes.v.status === 200 && llmsRes.v.text.trim().length > 20 && !/<html/i.test(llmsRes.v.text);
  checks.push(
    llmsOk
      ? {
          id: 'llms',
          group: 'AI search',
          status: 'pass',
          title: 'llms.txt found',
          detail: 'A short guide for AI tools about your site.',
        }
      : {
          id: 'llms',
          group: 'AI search',
          status: 'info',
          title: 'No llms.txt file',
          detail: 'Optional and cheap. Few sites have one, and there is little proof yet that AI engines use it.',
          fix: 'Add /llms.txt with a short summary of what you offer and links to your key pages.',
          speed: 'weeks',
        },
  );
  if (facts.jsonLd || !(unseen || page.copy))
    checks.push(
      facts.jsonLd
        ? {
            id: 'schema',
            group: 'AI search',
            status: 'pass',
            title: 'Structured data found',
            detail: `${facts.jsonLd} JSON-LD block(s) help Google and AI understand your business.`,
          }
        : {
            id: 'schema',
            group: 'AI search',
            status: 'warn',
            title: 'No structured data',
            detail: 'Structured data (JSON-LD) tells Google and AI exactly what you are: a product, business, article…',
            fix: 'Add Organization (and Product or LocalBusiness) JSON-LD. Most SEO plugins can do this.',
            speed: 'weeks',
          },
    );

  // Sharing
  if (left.length) checks.push(leftoverCheck(left));
  if (!left.some((l) => l.what === 'picture'))
    checks.push(
      facts.ogImage && facts.ogTitle
        ? {
            id: 'og',
            group: 'Clicks & sharing',
            status: 'pass',
            title: 'Share preview is set (Open Graph)',
            detail: 'Links shared on WhatsApp, X, LinkedIn show a title and image.',
          }
        : {
            id: 'og',
            group: 'Clicks & sharing',
            status: 'warn',
            title: 'No share preview image',
            detail: 'Links shared on WhatsApp, X and LinkedIn look plain and get fewer clicks.',
            fix: 'Add og:title, og:description and og:image (1200×630) meta tags.',
            speed: 'today',
          },
    );
  if (!facts.lang) {
    checks.push({
      id: 'lang',
      group: 'Basics',
      status: 'info',
      title: 'Page language not set',
      detail: 'Helps search engines show you to the right audience.',
      fix: 'Add lang="en" (or your language) to the <html> tag.',
      speed: 'weeks',
    });
  }

  const scored = checks.filter((c) => c.status !== 'info');
  const points = scored.reduce((s, c) => s + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0);
  const order: Record<CheckStatus, number> = { fail: 0, warn: 1, info: 2, pass: 3 };
  checks.sort((a, b) => order[a.status] - order[b.status]);
  return { url: page.url, checkedAt: new Date().toISOString(), score: pct(points, Math.max(1, scored.length)), checks };
}
