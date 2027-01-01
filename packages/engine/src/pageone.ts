export type PageKind =
  | 'tool'
  | 'app'
  | 'template'
  | 'list'
  | 'compare'
  | 'guide'
  | 'talk'
  | 'video'
  | 'shop'
  | 'fact'
  | 'home'
  | 'page';

export const PAGE_KINDS: Record<PageKind, { one: string; many: string }> = {
  tool: { one: 'tool', many: 'tools' },
  app: { one: 'app', many: 'apps' },
  template: { one: 'template', many: 'templates' },
  list: { one: 'list', many: 'lists' },
  compare: { one: 'comparison', many: 'comparisons' },
  guide: { one: 'article', many: 'articles' },
  talk: { one: "person's post", many: "people's posts" },
  video: { one: 'video', many: 'videos' },
  shop: { one: 'shop page', many: 'shop pages' },
  fact: { one: 'reference page', many: 'reference pages' },
  home: { one: 'front page', many: 'front pages' },
  page: { one: 'other page', many: 'other pages' },
};

export type Sign =
  | 'work-out'
  | 'calculator'
  | 'converter'
  | 'checker'
  | 'generator'
  | 'planner'
  | 'template'
  | 'versus'
  | 'number'
  | 'cost'
  | 'best'
  | 'examples'
  | 'ideas'
  | 'app'
  | 'free'
  | 'how'
  | 'which'
  | 'what'
  | 'why'
  | 'plain';

const FORMAT = 'pdf|jpe?g|png|word|docx?|excel|csv|mp3|mp4|webp|heic|svg|gif|mov|wav|text';
const SIGNS: Array<[Sign, RegExp]> = [
  ['work-out', /^how (to|do (i|you|we)|can i) (calculate|work out|figure out|estimate|compute|convert)\b/],
  ['calculator', /\b(calculators?|calc|calculate|calculation|estimator|estimate)\b/],
  ['converter', new RegExp(String.raw`\b(converters?|convert)\b|\b(${FORMAT}) to (${FORMAT})\b`)],
  ['checker', /\b(checkers?|check|tester|test|validator|analy[sz]er|scanner|detector|finder|lookup)\b/],
  ['generator', /\b(generators?|makers?|creators?|builders?|randomi[sz]er)\b/],
  ['planner', /\b(planners?|trackers?|timers?|counters?|schedulers?|editors?|calendar)\b/],
  ['template', /\b(templates?|printables?|worksheets?|forms?|samples?|checklists?|spreadsheets?)\b/],
  ['versus', /\b(vs|versus|alternatives?|compared (to|with)|difference between)\b/],
  ['number', /^how (much|many|long|often|far|big|old|tall|fast)\b/],
  ['cost', /\b(costs?|prices?|pricing|rates?|fees?)\b/],
  ['best', /\b(best|top|cheap|cheapest)\b/],
  ['examples', /\bexamples?\b/],
  ['ideas', /\b(ideas?|names|inspiration|tips)\b/],
  ['app', /\b(apps?|software|tools?|websites?|platforms?|program)\b/],
  ['free', /\b(free|online)\b/],
  ['how', /^how\b|\b(tutorial|guide|for beginners|step by step)\b/],
  ['which', /^which\b/],
  ['what', /^what\b|\b(meaning|definition)\b/],
  ['why', /^(why|when|where|who|can|is|are|do|does|should|will)\b/],
];
export const SIGN_IDS: Sign[] = [...SIGNS.map(([id]) => id), 'plain'];

export function signOf(search: string): Sign {
  const q = search.toLowerCase().replace(/\s+/g, ' ').trim();
  return SIGNS.find(([, re]) => re.test(q))?.[0] ?? 'plain';
}

const WORKS =
  'calculator|calc|estimator|converter|generator|checker|validator|analy[sz]er|detector|simulator|compressor|resizer|translator|randomi[sz]er|extractor|decoder|encoder|formatter';
const MAY_WORK =
  'maker|builder|planner|editor|creator|finder|tracker|viewer|visuali[sz]er|timer|counter|picker|tester|quiz|scanner|player|lookup|remover|writer|filter|test';

const SLUG_WORKS = new RegExp(`(?:${WORKS})s?$`);
const SLUG_MAY = new RegExp(`(?:${MAY_WORK})$`);
const HOST_WORKS = new RegExp(`(?:${WORKS}|${MAY_WORK})s?(?:hq|app|io|ai)?$`);
const ENDS = String.raw`(?=\s*(?:$|[|:;,.?!()\[\]&+/\u2013\u2014·•]|-\s|\d{4}\b|(?:for|online|free|with|and|to|by|in|at|from|that|of|on|no|app|tool|tools|powered)\b))`;
const NAME_WORKS = new RegExp(String.raw`\b(?:${WORKS})s?${ENDS}`, 'i');
const NAME_MAY = new RegExp(String.raw`\b(?:${MAY_WORK})${ENDS}`, 'i');
const TOOL_FOLDER =
  /\/(?:[a-z0-9]+-)*(?:tools?|calculators?|calcs?|generators?|converters?|checkers?|estimators?|utilities)(?:-[a-z0-9]+)?\//;
const INSIDE_ONE = new RegExp(String.raw`/(?:[a-z0-9]+-)+(?:${WORKS})/[^/]`);
const DOES = /^(?:calculate|convert|check your|work out your|find out your)\b/i;
const DOES_AT_ONCE =
  /^(?:add|merge|combine|compress|crop|resize|rotate|trim|cut|split|unlock|remove|edit|sign|scan|translate|transcribe|generate|(?:create|make|build|design) (?:a|an|your))\b/i;
const BY_PICTURE = /\b(?:by|from) (?:an? )?(?:image|photo|picture)s?\b/i;
const WEIGHS = /\b(?:calculator|calc|converter|estimator|simulator)$/i;
const AT_ONCE = /\b(?:free|online|ai|instant|instantly|automatic|interactive|in (?:minutes|seconds))\b/i;
const ALONE_TOO_LITTLE = new RegExp(String.raw`\b(?:test|player|quiz|scanner|counter)${ENDS}`, 'i');
const NOT_IT = new RegExp(
  String.raw`\b(?:jobs|careers?|hiring|salaries)\b|\b(?:${WORKS}|${MAY_WORK})s?\s(?:jobs?|rentals?|hire|for sale|salary|near me)\b|\brole and skills\b`,
  'i',
);
const APP = /\bapps?\b/i;
const PAPER = (title: string) =>
  /\b(?:planner|tracker|calendar|journal)\b/i.test(title) && /\b(?:pdf|printables?|templates?)\b/i.test(title);
const SHEET = /\b(?:excel|google sheets|spreadsheets?|notion)\b/i;

const QUESTION = /^(?:how|what|why|when|where|who|which|can|is|are|do|does|did|should|will|could|would|using)\b/i;
const MY_NUMBER = /^how (?:much|many|long|far|old|big|fast)\b.*\bi\b/i;
const EXPLAINS =
  /\b(?:how to|guide|tutorial|explained|explanation|tips|steps?|101|beginner'?s?|meaning|definition|understanding|introduction to|basics|learn|lessons?|course|everything you need)\b/i;
const ARTICLE_FOLDER =
  /\/(?:[a-z0-9]+-)*(?:blogs?|articles?|news|guides?|learn|learning|learning-center|help|support|knowledge|knowledge-?base|glossary|insights?|advice|how-to|howto|ah|stories|story|post|posts|magazine|education|academy|faqs?|tutorials?|explainers?|terms|topics?|hub|sellercenter|api-docs)\//;
const DATED = /\/(?:19|20)\d\d\/(?:\d\d?\/)?/;
const VERSUS =
  /\bvs\b|\bversus\b|\bdifferences? between\b|\bcompare[sd]? (?:to|with)\b|^comparing\b|\bcomparison\b|\breviews?\b/i;
const NUMBERED = /^(?:the |our |my )?(?:top |best )?\d{1,3}\+?\s+(?!steps?\b|(?:easy|simple|quick)\s+steps?\b)[a-z]/i;
const LISTED =
  /\b(?:top|best)\s+\d{1,3}\b|\b\d{1,3}\+?\s+(?:\S+\s+){0,3}(?:ideas|examples|ways|things|tools|apps|recipes|reasons|names|alternatives|picks|options|topics)\b|^(?:the )?(?:very )?best\b|\b(?:ideas|examples|alternatives)\b/i;
const FILL_IN = /\b(?:templates?|printables?|worksheets?|checklists?|swipe file)\b/i;
const SAMPLE = /^samples?\b/i;
const TO_READ = /\b(?:essays?|papers?|speech(?:es)?|toasts?|questions?|answers?)\b/i;
const LESSON =
  /^(?:introduction|intro|understanding|learn)\b|\bc\+\+|\btemplate (?:literals?|engines?|methods?|class(?:es)?|functions?|metaprogramming|strings?)\b/i;

const is = (host: string, ...names: string[]) => names.some((n) => host === n || host.endsWith(`.${n}`));
const EXPLAINING_HOST = /^(?:blog|help|support|learn|docs?|kb|guides?|developer|developers)\./;
const SHOPS =
  /^(?:m\.)?(?:amazon|ebay|walmart|etsy|target|homedepot|lowes|aliexpress|alibaba|bestbuy|wayfair|temu|zazzle|tradeindia)\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;

export function kindOf(result: { url: string; title?: string | null }): PageKind {
  let host = '';
  let path = '/';
  try {
    const u = new URL(result.url);
    host = u.hostname.toLowerCase().replace(/^www\d?\./, '');
    path = u.pathname.toLowerCase();
    path = decodeURIComponent(path);
  } catch {}
  const title = (result.title ?? '').replace(/\s+/g, ' ').trim();
  const folder = path.endsWith('/') ? path : `${path}/`;

  if (is(host, 'youtu.be', 'vimeo.com', 'dailymotion.com', 'tiktok.com')) return 'video';
  if (is(host, 'youtube.com') && /^\/(?:watch|shorts|playlist|channel|user|live|embed|c|@)/.test(path)) return 'video';
  if (is(host, 'facebook.com', 'instagram.com') && /\/(?:videos?|reels?|watch)\//.test(folder)) return 'video';
  if (
    is(host, 'apps.apple.com', 'chromewebstore.google.com', 'apps.microsoft.com') ||
    (host === 'play.google.com' && path.startsWith('/store/apps'))
  )
    return 'app';
  if (
    is(
      host,
      'reddit.com',
      'quora.com',
      'stackexchange.com',
      'stackoverflow.com',
      'superuser.com',
      'serverfault.com',
      'askubuntu.com',
      'news.ycombinator.com',
      'justanswer.com',
      'facebook.com',
      'instagram.com',
      'x.com',
      'twitter.com',
      'threads.com',
      'threads.net',
      'pinterest.com',
      'tumblr.com',
      'steamcommunity.com',
      'trustpilot.com',
    )
  )
    return 'talk';
  if (is(host, 'linkedin.com') && /^\/(?:posts|feed|pulse|top-content|advice)\//.test(folder)) return 'talk';
  if (
    /^(?:forums?|community|communities|discuss|discussions?|answers|boards?)\./.test(host) ||
    /\/(?:forums?|community|threads?|discussions?|answers\/questions)\//.test(folder)
  )
    return 'talk';
  if (is(host, 'dribbble.com') || (is(host, 'behance.net') && path.startsWith('/search/'))) return 'list';
  if (
    is(
      host,
      'wikipedia.org',
      'wiktionary.org',
      'merriam-webster.com',
      'dictionary.com',
      'collinsdictionary.com',
      'vocabulary.com',
      'thefreedictionary.com',
      'britannica.com',
      'fandom.com',
      'imdb.com',
    ) ||
    /^dictionary\./.test(host) ||
    /\/dictionary\//.test(folder)
  )
    return 'fact';

  const parts = path.split('/').filter(Boolean);
  const front = parts.length === 0 || (parts.length === 1 && /^[a-z]{2}(?:[-_][a-z]{2})?$/.test(parts[0]!));
  const slug = (parts.at(-1) ?? '')
    .replace(/\.(?:html?|php|aspx?|jsp|cfm)$/, '')
    .replace(/(?:[-_\s](?:free|online|tool|app|\d+))+$/g, '');
  const names = title.split(/\s*[|\u2013\u2014:·•]\s*|\s+-\s+/).filter(Boolean);
  const first = names[0] ?? '';
  const goods =
    /\/(?:products?|collections?|shop|store|stores|categor(?:y|ies)|cart|dp|itm|listing|market|b|cp|browse)\//;
  const shop = SHOPS.test(host) || goods.test(folder);
  const shelf = goods.test(path.replace(/\/+$/, ''));
  const asks = QUESTION.test(title);
  const article = ARTICLE_FOLDER.test(folder) || DATED.test(folder);

  const worksName = names.some((n) => !QUESTION.test(n) && NAME_WORKS.test(n));
  const mayName = names.some((n) => !QUESTION.test(n) && NAME_MAY.test(n));
  const weighs = VERSUS.test(first) && WEIGHS.test(first);
  const slugIsName =
    !/^(?:best|top|how|what|why)[-_]|[-_](?:vs|review|reviews)[-_]/.test(slug) || (weighs && WEIGHS.test(slug));
  const worksSlug = slugIsName && SLUG_WORKS.test(slug);
  const maySlug = slugIsName && SLUG_MAY.test(slug);
  const about =
    (VERSUS.test(first) && !weighs) ||
    NUMBERED.test(title) ||
    LISTED.test(first) ||
    (FILL_IN.test(first) && !NAME_WORKS.test(first)) ||
    NOT_IT.test(title) ||
    SHEET.test(title);
  if (
    APP.test(title) &&
    !worksName &&
    !asks &&
    !about &&
    !shop &&
    !article &&
    (front ? !/\b(?:online|web)\b/i.test(title) : /\bapps?\b.*\b(?:iphone|ios|android)\b/i.test(title))
  )
    return 'app';
  if (!shelf && !about) {
    if (worksSlug && (!article || worksName)) return 'tool';
    if (TOOL_FOLDER.test(folder) && (worksName || mayName)) return 'tool';
    if (INSIDE_ONE.test(path) && !article) return 'tool';
    if (!SHOPS.test(host) && !article) {
      if (worksName && (!asks || MY_NUMBER.test(title))) return 'tool';
      const hostSays = front && HOST_WORKS.test(host.split('.').at(-2) ?? '');
      if (
        mayName &&
        !asks &&
        !PAPER(title) &&
        (maySlug || hostSays || (parts.length <= 3 && AT_ONCE.test(title) && !ALONE_TOO_LITTLE.test(title)))
      )
        return 'tool';
      if (DOES.test(title) || (DOES_AT_ONCE.test(title) && AT_ONCE.test(title))) return 'tool';
      if (mayName && !asks && BY_PICTURE.test(title)) return 'tool';
    }
    if (/\breverse image search\b/i.test(title) && !asks) return 'tool';
  }

  if (
    is(host, 'template.net', 'slidescarnival.com', 'vertex42.com') ||
    (is(host, 'docs.google.com') && /^\/(?:document|spreadsheets|presentation)\//.test(path)) ||
    /\/templates?\//.test(folder)
  )
    return 'template';
  if ((FILL_IN.test(title) || (SHEET.test(first) && !EXPLAINING_HOST.test(host))) && !asks && !LESSON.test(title))
    return 'template';
  if (SAMPLE.test(title)) return TO_READ.test(title) ? 'list' : 'template';
  if (VERSUS.test(first)) return 'compare';
  if (shop && !asks && !article && !EXPLAINS.test(title)) return 'shop';
  if (!asks && (NUMBERED.test(title) || LISTED.test(first))) return 'list';
  if (
    asks ||
    article ||
    EXPLAINS.test(title) ||
    LESSON.test(title) ||
    /\?(?:\s|$)/.test(title) ||
    EXPLAINING_HOST.test(host)
  )
    return 'guide';
  if (front) return 'home';
  return 'page';
}

export const PAGE_ONE = 10;
export const A_FEW = 3;

export interface PageOneCount {
  searches: number;
  tools3: number;
  templates3: number;
  kinds: Partial<Record<PageKind, number>>;
}

export const kindsOf = (results: Array<{ url: string; title?: string | null }>): PageKind[] =>
  results.slice(0, PAGE_ONE).map(kindOf);

export function countPageOne(kinds: PageKind[]): PageOneCount {
  const by: PageOneCount['kinds'] = {};
  for (const k of kinds) by[k] = (by[k] ?? 0) + 1;
  return {
    searches: 1,
    tools3: (by.tool ?? 0) >= A_FEW ? 1 : 0,
    templates3: (by.template ?? 0) >= A_FEW ? 1 : 0,
    kinds: by,
  };
}

export function addCounts(a: PageOneCount, b: PageOneCount): PageOneCount {
  const kinds = { ...a.kinds };
  for (const [k, n] of Object.entries(b.kinds) as Array<[PageKind, number]>) kinds[k] = (kinds[k] ?? 0) + n;
  return {
    searches: a.searches + b.searches,
    tools3: a.tools3 + b.tools3,
    templates3: a.templates3 + b.templates3,
    kinds,
  };
}
