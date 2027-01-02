/**
 * What a page is for, told from its address and the words on the link to it: a price list, a page against a
 * rival, a free tool. A website is built out of about twenty such moves, whatever it sells, so two very
 * different sites can be laid side by side. Each answers one question in a visitor's head: `line` is read
 * after "they had", `asks` is the question, and `found` marks the ones people who never heard of you can come
 * across in a search.
 */
export const KINDS = {
  prices: { name: 'Prices', line: 'a page with prices', asks: 'What does it cost?' },
  compare: {
    name: 'Pages against rivals',
    line: 'pages that compare them with others',
    asks: 'Which one is better?',
    found: true,
  },
  tools: { name: 'Free tools', line: 'small free tools', asks: 'Can I do this one thing now?', found: true },
  how: { name: 'How it works', line: 'a page that shows how it works', asks: 'How does it work?' },
  uses: {
    name: 'A page for each use',
    line: 'a page for each kind of customer',
    asks: 'Is it for somebody like me?',
    found: true,
  },
  features: { name: 'Features', line: 'a page for each thing they do', asks: 'What can it do?' },
  templates: {
    name: 'Templates and examples',
    line: 'ready-made things to start from',
    asks: 'Can I start from something?',
    found: true,
  },
  connects: {
    name: 'Apps it works with',
    line: 'a page for each app they work with',
    asks: 'Does it work with what I use?',
    found: true,
  },
  stories: { name: 'Customer stories', line: 'customers telling their story', asks: 'Did it work for others?' },
  blog: { name: 'Blog', line: 'a blog', asks: 'How do people solve this?', found: true },
  learn: { name: 'Guides', line: 'guides and how-tos', asks: 'How do I do this well?', found: true },
  data: { name: 'Own research', line: 'numbers nobody else has', asks: 'What is normal?', found: true },
  docs: { name: 'Help', line: 'help pages', asks: 'How do I use it?' },
  new: { name: 'What’s new', line: 'a list of what’s new', asks: 'Is it still getting better?' },
  wishes: { name: 'Wish list', line: 'a wish list users vote on', asks: 'Will they add what I need?' },
  api: { name: 'For developers', line: 'something developers can build on', asks: 'Can I build on it?' },
  made: { name: 'Made by its users', line: 'pages their users make', asks: 'What do others make with it?' },
  community: { name: 'Community', line: 'a place where users talk', asks: 'Who else uses it?' },
  partners: { name: 'Partners', line: 'partners who bring customers', asks: 'Can I earn with it?' },
  langs: { name: 'Other languages', line: 'other languages', asks: 'Is it in my language?' },
  teams: { name: 'For bigger customers', line: 'pages for bigger customers', asks: 'Is it ready for a team?' },
  shop: { name: 'Shop', line: 'a shop', asks: 'What can I buy?' },
  video: { name: 'Videos and podcast', line: 'videos or a podcast', asks: 'Can I watch it?' },
  about: { name: 'Who is behind it', line: 'a page about who makes it', asks: 'Who makes this?' },
  jobs: { name: 'Hiring', line: 'open jobs', asks: 'Can I work there?' },
  press: { name: 'Press', line: 'a page for the press', asks: 'Can I write about it?' },
} as const;
export type Kind = keyof typeof KINDS;

/** Pages every site has, or that aren't for visitors. They say nothing about how it grew. */
const PLAIN = [
  // The small print and the way in, whatever follows: "/privacy-policy", "/contact-us".
  /^(privacy|terms|legal|tos|cookies?|gdpr|dpa|imprint|impressum|security|trust|refunds?|disclaimer|accessibility|contacts?|thanks?|log-?in|log-?out|sign-?in|sign-?up|sign-?out|unsubscribe|forgot|reset)(-|$)/,
  // The rest only as a whole word: "/image" holds files, "/image-converter" is a page somebody made.
  /^(status|register|registration|accounts?|auth|oauth|authenticate|authentication|dashboard|app|admin|settings|profile|cart|checkout|verify|password|search|404|500|home|index|feed|rss|robots|assets|static|images?|img|css|js|abuse|dmca|invite|downloads?|get-started|demo|book|start|subscribe|newsletter|tags?|categor(y|ies)|authors?|pages?|undefined|null)$/,
  /^(wp-(content|admin|includes|json|login)|cdn-cgi|sitemap|\.well-known)/,
];
/** "/users/sign-in", "/users/password/new": the login pages a framework makes, not somebody's own page. */
const LOGIN =
  /^(user$|(users?|members?|customers?|accounts?|u)\/(log-?in|log-?out|sign-?in|sign-?up|sign-?out|register|password|auth|new|edit|confirmation|unlock|invitation|forgot-password|reset-password)(\/|$))/;
/** A file is no page. */
const FILE = /\.(pdf|xml|txt|json|png|jpe?g|gif|svg|ico|zip|css|js|webmanifest|rss)$/;
function partsOf(path: string): string[] {
  const parts = path
    .toLowerCase()
    .split('/')
    .filter(Boolean)
    .map((p) => p.replace(/\.(html?|php|aspx?)$/, '').replace(/_/g, '-'));
  if (parts.length && ENGLISH.test(parts[0]!)) parts.shift();
  if (parts.length > 1 && parts[0] === 'pages') parts.shift();
  return parts;
}
const nobodys = (parts: string[]): boolean =>
  PLAIN.some((re) => re.test(parts[0]!)) || LOGIN.test(parts.join('/')) || FILE.test(parts.at(-1)!);

/**
 * The first word of an address, and what it says: the whole word, so "/testimonial-images" is no customer
 * story.
 */
const word = (...names: string[]) => new RegExp(`^(${names.join('|')})$`);
const FIRST: Array<[Kind, RegExp]> = [
  [
    'prices',
    word(
      'pricing(-\\w+)?',
      'prices?',
      'plans?',
      'packages',
      'tarifs?',
      'preise',
      'precios',
      'precos',
      'plans-and-pricing',
    ),
  ],
  [
    'compare',
    word('compare', 'comparisons?', 'versus', 'vs', 'alternatives?', 'alternative-to', 'competitors', 'why-switch'),
  ],
  ['tools', word('(free-)?tools?', 'calculators?', 'generators?', 'freebies', 'playground')],
  [
    'templates',
    word(
      'templates?',
      'examples?',
      'galler(y|ies)',
      'inspiration',
      'showcase',
      'themes?',
      'starters?',
      'prompts?',
      'marketplace',
      'snippets',
      'blocks',
      'presets',
    ),
  ],
  ['connects', word('integrations?', 'plugins?', 'add-?ons?', 'connectors?', 'works-with')],
  [
    'stories',
    word(
      'customers?',
      'case-?stud(y|ies)',
      'cases',
      '(success|customer|user)-stor(y|ies)',
      'testimonials?',
      'wall-of-love',
      'love',
      'reviews?',
      'hall-of-fame',
      'clients',
      'made-with-.+',
    ),
  ],
  ['how', word('how-it-works', 'how-does-it-work', 'how', 'tour', 'product-tour', 'walkthrough')],
  ['uses', word('use-?cases?', 'solutions?', 'industr(y|ies)', 'for', 'for-.+', 'who-its-for', 'sectors', 'roles?')],
  ['wishes', word('roadmap', 'feature-requests?', 'wishlist', 'requests')],
  ['new', word('change-?logs?', 'release-notes?', 'releases', '(product-)?updates?', 'whats-?new', 'what-s-new')],
  [
    'data',
    word(
      'research',
      'reports',
      'stud(y|ies)',
      'statistics',
      'benchmarks?',
      'state-of-.+',
      'surveys',
      'index-report',
      'trends',
    ),
  ],
  [
    'learn',
    word(
      'guides?',
      'learn(ing)?',
      'learning-center',
      'academy',
      'university',
      'tutorials?',
      'resources?',
      'resource-center',
      'how-?to',
      'how-to-.+',
      'courses?',
      'lessons?',
      'handbook',
      'playbooks?',
      'glossary',
      'wiki',
      'dictionary',
      'ebooks?',
      'knowledge',
      'cookbook',
      'tips',
      'what-is(-.+)?',
    ),
  ],
  [
    'blog',
    word(
      'blogs?',
      'articles?',
      'posts?',
      'journal',
      'stories',
      'insights',
      'magazine',
      'writing',
      'essays',
      'notes',
      'news',
      'archive',
      'weblog',
    ),
  ],
  [
    'api',
    word('apis?', 'developers?', 'devs?', 'sdks?', 'reference', 'graphql', 'webhooks', 'mcp', 'open-?source', 'cli'),
  ],
  [
    'docs',
    word(
      'docs?',
      'documentation',
      'help',
      'help-cent(er|re)',
      'support',
      'faqs?',
      'kb',
      'knowledge-?base',
      'manual',
      'questions',
      'getting-started',
    ),
  ],
  ['community', word('community', 'forums?', 'discuss(ions?)?', 'groups?', 'events?', 'meetups?', 'discord', 'slack')],
  [
    'partners',
    word('partners?', 'affiliates?', 'affiliate-program', 'referrals?', 'refer', 'ambassadors?', 'resellers?'),
  ],
  [
    'teams',
    word('enterprise', 'business', 'agenc(y|ies)', 'education', 'students?', 'schools?', 'nonprofits?', 'government'),
  ],
  ['video', word('videos?', 'podcasts?', 'webinars?', 'episodes?', 'watch', 'tv')],
  ['features', word('features?', 'products?', 'platform', 'capabilities', 'why', 'why-.+', 'overview')],
  ['shop', word('shop', 'store', 'collections?', 'catalog(ue)?', 'buy')],
  ['jobs', word('careers?', 'jobs?', 'hiring', 'join-us', 'work-with-us', 'open-roles')],
  ['press', word('press', 'press-kit', 'media', 'media-kit', 'brand', 'brand-assets', 'newsroom', 'in-the-news')],
  [
    'about',
    word(
      'about',
      'about-us',
      'team',
      'our-team',
      'company',
      'our-story',
      'story',
      'manifesto',
      'mission',
      'vision',
      'founders?',
      'people',
    ),
  ],
  [
    'made',
    word(
      'u',
      'p',
      'users?',
      '@.+',
      'profiles?',
      'share[ds]?',
      's',
      'view',
      'creations?',
      'remix',
      'public',
      'sites',
      'boards?',
      'w',
      'c',
      'r',
      'quiz(zes)?',
      'polls?',
      'forms?',
      'channels?',
      'members?',
      'embed',
    ),
  ],
];
/** A part of the site with an address of its own: docs.example.com. */
const DOOR: Array<[Kind, RegExp]> = [
  ['docs', /^(docs?|help|support|kb|faq|wiki|manual|knowledge(base)?|guide)$/],
  ['blog', /^(blog|news|journal|articles|magazine|medium)$/],
  ['api', /^(api|developers?|dev|reference|sdk)$/],
  ['wishes', /^(feedback|ideas|roadmap|requests|canny|vote)$/],
  ['community', /^(community|forum|forums|discuss|discord|slack|events)$/],
  ['learn', /^(learn|academy|university|guides|training|courses|resources)$/],
  ['shop', /^(shop|store|merch)$/],
  ['jobs', /^(careers|jobs)$/],
  ['new', /^(changelog|updates|releases|new)$/],
  ['partners', /^(partners?|affiliates?|friends|refer)$/],
  ['templates', /^(templates|gallery|marketplace|examples|showcase|themes)$/],
  ['tools', /^(tools|playground)$/],
];
const TOOL =
  /(^|-)(calculator|generator|checker|converter|analy[sz]er|validator|grader|estimator|simulator|tester|compressor|counter|formatter|scanner|lookup)s?$|.-check$|^free-.+-(maker|builder|creator|finder|editor|test|tool)s?$/;
/**
 * A tool's name is short. "/2020/a-no-code-crud-generator-for-bootstrap-and-php" is an article about making
 * one.
 */
const A_NAME = 4;
/** What a machine asks for, and one person among many: neither is a page about the company or for developers. */
const NOT_THAT =
  /^(api\/(v\d|auth|login|signup|oauth|graphql|rest|[\w-]+\/callback)|(people|story|founder)\/.|company\/(?!about|team|our-|story|mission|careers))/;
const LANG =
  /^(de|fr|es|pt|pt-br|it|nl|ja|jp|zh|zh-cn|zh-tw|zh-hans|zh-hant|ko|ru|pl|tr|sv|da|fi|no|nb|cs|uk|ar|hi|id|vi|th|he|ro|hu|el|es-es|es-mx|fr-fr|de-de|es-419)$/;
const ENGLISH = /^en([-_][a-z]{2})?$/;

export interface Page {
  /** the part of the address before the domain: "docs" in docs.example.com; nothing for the site itself */
  door: string;
  /** "/blog/hello", without a closing slash */
  path: string;
}

/**
 * Which page of the site an address is: its part ("docs") and its path, without the question mark and what
 * follows.
 */
export function pageOf(url: string, site: string): Page | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== site && !host.endsWith(`.${site}`)) return null;
  const path = u.pathname.replace(/\/(index\.html?)?$/, '').slice(0, 120);
  return { door: host === site ? '' : host.slice(0, -site.length - 1), path };
}

/**
 * A part of the first page with a name of its own: "/#pricing". Many a small site is one long page, and says
 * it all there.
 */
export const isSection = (p: Page): boolean => p.path.startsWith('/#');

/**
 * Kinds whose folder also holds pages against a rival: "/blog/best-typeform-alternatives". A template by that
 * name is a template.
 */
const WRITTEN = new Set<Kind | undefined>([undefined, 'blog', 'docs', 'compare']);
/**
 * "/products/roi-calculator" is one to use. "/blog/how-we-built-a-calculator" and "/use-cases/logo-generator"
 * are to read.
 */
const MAY_HOLD_TOOLS = new Set<Kind | undefined>([undefined, 'tools', 'features', 'templates']);

/**
 * What a page is for, or null when its address doesn't say. `site` is whose page it is ("posthog.com"):
 * "posthog-vs-matomo" is a page against a rival, "react-vs-vue" on the same blog is an article.
 */
export function kindOf({ door, path }: Page, site = ''): Kind | null {
  if (path.startsWith('/#'))
    return (
      FIRST.find(([, re]) =>
        re.test(
          path
            .slice(2)
            .toLowerCase()
            .replace(/^section-|-section$|-\d+$/g, ''),
        ),
      )?.[0] ?? null
    );
  const parts = partsOf(path);
  if (door && door !== 'www') {
    const d = door.split('.').at(-1)!.toLowerCase();
    if (LANG.test(d)) return 'langs';
    const by = DOOR.find(([, re]) => re.test(d));
    // The app itself, a login, a test copy: not a move.
    if (!by) return null;
    if (WRITTEN.has(by[0]) && parts.some((p) => against(p, site))) return 'compare';
    // feedback.example.com/changelog is news, not a wish.
    return FIRST.find(([k]) => k === 'new')![1].test(parts[0] ?? '') ? 'new' : by[0];
  }
  if (!parts.length || nobodys(parts) || NOT_THAT.test(parts.join('/'))) return null;
  if (LANG.test(parts[0]!)) return 'langs';
  const first = parts[0]!;
  const by = FIRST.find(([, re]) => re.test(first));
  // A page of its own at the top of the site is the makers': "/vs-matomo", "/paid-vs-free".
  if (
    WRITTEN.has(by?.[0]) &&
    parts.some((p) => against(p, parts.length === 1 ? '' : site) || (parts.length === 1 && /^(vs|versus)-/.test(p)))
  )
    return 'compare';
  if (
    TOOL.test(parts.at(-1)!) &&
    parts.at(-1)!.split('-').length <= A_NAME &&
    (MAY_HOLD_TOOLS.has(by?.[0]) || /^resources?$/.test(first))
  )
    return 'tools';
  return by ? by[0] : null;
}
/** "x-alternative", "alternatives-to-x", or "a-vs-b" where one of the two is the site itself. */
export function against(p: string, site: string): boolean {
  if (/.-alternatives?(-|$)|^alternatives?-(to|for)-/.test(p)) return true;
  const sides = p.split(/-(?:vs|versus)-/);
  if (sides.length < 2) return false;
  if (!site) return true;
  const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
  const [label, whole] = [bare(site.split('.')[0]!), bare(site)];
  // "acme" is getacme.com too. A short name has to be the whole side: "cal-vs-calendly", never the "cal" in
  // "local-vs-global".
  return sides
    .map(bare)
    .some(
      (s) =>
        s === label ||
        s.includes(whole) ||
        (label.length >= 4 && s.includes(label)) ||
        (s.length >= 4 && label.includes(s)),
    );
}

/** A page that tells nothing about how a site grew: the small print, a login, a file. */
export const plain = ({ door, path }: Page): boolean => {
  if (door && door !== 'www') return !DOOR.some(([, re]) => re.test(door.split('.').at(-1)!.toLowerCase()));
  if (path.startsWith('/#')) return true;
  const parts = partsOf(path);
  return !parts.length || nobodys(parts);
};

/** The part of the site a page is in: "/blog", "docs." It is what a move is called when its kind isn't known. */
export const partOf = ({ door, path }: Page): string =>
  door && door !== 'www'
    ? `${door}.`
    : `/${
        path
          .split('/')
          .filter(Boolean)
          .filter((p) => !ENGLISH.test(p.toLowerCase()))[0] ?? ''
      }`;
