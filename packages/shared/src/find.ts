import { COUNTRY_CENTERS } from './geo';
import { GUIDES, type Guide } from './guides';

export interface Go {
  view: string;
  params?: Record<string, string>;
  filters?: Record<string, string>;
  period?: string;
  site?: string;
  guide?: string;
  card?: string;
  run?: 'theme' | 'help' | 'logout';
}
export interface Found {
  key: string;
  label: string;
  where: string;
  kind: 'place' | 'numbers' | 'page' | 'site' | 'act';
  flag?: string;
  brand?: string;
  icon?: string;
  count?: number;
  go: Go;
}

export interface Own {
  pages?: Array<{ name: string; visitors: number }>;
  sources?: Array<{ name: string; visitors: number }>;
  countries?: Array<{ name: string; visitors: number }>;
  sites?: Array<{ domain: string; name: string }>;
  releases?: boolean;
}

const STOP = new Set(
  'a an and any are as at be been by can could do does done for from get give go had has have how i id if in into is isnt it its let like lets me mine my need of on one open or our out page? please pls plz put ranktape see show so some somebody something take tell than that the their them then there these thing things this to us using very want was way we were what whats when where wheres which who whom why will with would you your check find look help good please thanks'.split(
    ' ',
  ),
);
const stem = (w: string): string => {
  if (w.length > 8 && w.endsWith('ation')) return w.slice(0, -5);
  if (w.length > 8 && w.endsWith('ions')) return w.slice(0, -4);
  if (w.length > 7 && w.endsWith('ion')) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && /(?:ing|ers)$/.test(w)) return w.slice(0, -3);
  if (w.length > 4 && /(?:ed|es|er)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w;
};
const split = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .split(' ')
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
const wordsOf = (s: string): string[] =>
  split(s)
    .filter((w) => !STOP.has(w))
    .map(stem);

const SAME = `
money revenue sale sales earning earnings earned earn income mrr profit turnover paisa cash made
visitor visitors user users people person audience customer visit visits human
release deploy deployment deployed deployments version ship shipped push update
before previous previously earlier past old compare comparison versus vs difference
change changed changes changing after
broken error errors bug bugs crash fail failing failed wrong
ai chatgpt gpt openai claude gemini perplexity copilot grok llm
delete remove erase
bill invoice invoices receipt receipts billing
plan price pricing subscription upgrade cost limit quota
signin login password logout signout log
team teammate member invite colleague coworker partner friend staff
mail email newsletter digest
alert notify notification notifications slack discord telegram ping whatsapp
country countries city cities location geography geo region nation
keyword keywords term terms phrase
google serp search seo
rank ranking rankings position place standing
rival rivals competitor competitors competition enemy
backlink backlinks links linking
authority strength strong dr da reputation
index indexed indexing sitemap crawl
source sources referrer referrers referral channel channels traffic
recording recordings session replay video
heatmap clickmap clicks click
funnel dropoff abandon conversion convert checkout
retention cohort returning loyal comeback
phone mobile android iphone tablet
desktop computer laptop
website site sites domain websites project
theme dark light night mode
key keys token secret api
report pdf summary export
write content blog article post topics idea ideas
install script tag snippet code tracking
realtime live now online current currently
goal goals event events signup signups
privacy gdpr cookie consent dpdp
stop drop dropped down fell falling lost decrease
grow growth increase more boost
`
  .trim()
  .split('\n')
  .map((l) => new Set(l.split(' ').map(stem)));
const sameAs = new Map<string, Set<string>>();
for (const set of SAME) for (const w of set) sameAs.set(w, new Set([...(sameAs.get(w) ?? []), ...set]));

export function apart(a: string, b: string, most: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let n = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) n = Math.min(n, before[j - 2]! + 1);
      row.push(n);
      least = Math.min(least, n);
    }
    if (least > most) return most + 1;
    [before, last] = [last, row];
  }
  return last[b.length]!;
}
const slips = (n: number): number => (n < 4 ? 0 : n < 6 ? 1 : 2);

export function likeness(typed: string, word: string, last = false): number {
  if (typed === word) return 1;
  if (word.startsWith(typed) && (last || (typed.length >= 3 && typed.length / word.length > 0.55)))
    return 0.72 + 0.26 * (typed.length / word.length);
  if (word.length >= 4 && typed.startsWith(word) && typed.length - word.length <= 3) return 0.8;
  const most = Math.min(slips(typed.length), slips(word.length));
  if (most) {
    const n = apart(typed, word, most);
    if (n <= most) return Math.max(0, 0.92 - (1.1 * n) / word.length - (typed[0] === word[0] ? 0 : 0.15));
  }
  if (last && typed.length >= 5 && word.length > typed.length && apart(typed, word.slice(0, typed.length), 1) <= 1)
    return 0.62;
  return 0;
}

interface Place {
  found: Found;
  says: Map<string, number>;
  title: string[];
  pairs: Set<string>;
  at: number;
}

export const nameOf = (title: string): string => {
  const s = title.replace(/^(?:[^.?!]*[.!]\s+)?How do I\s+/i, '').replace(/\?$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const SHORT: Record<string, string> = {
  install: 'Install the script',
  'install-lovable': 'Install on Lovable',
  'install-wordpress': 'Install on WordPress',
  'install-shopify': 'Install on Shopify',
  'install-webflow': 'Install on Webflow',
  'install-framer': 'Install on Framer',
  'install-wix': 'Install on Wix',
  'install-squarespace': 'Install on Squarespace',
  'install-bolt': 'Install on Bolt',
  'install-replit': 'Install on Replit',
  'install-nextjs': 'Install on Next.js',
  'install-tagmanager': 'Install with Tag Manager',
  'own-address': 'Count people with ad blockers',
  'site-details': 'Website name, time zone, currency',
  'leave-out': 'Don’t count my own visits',
  'delete-website': 'Delete a website',
  'move-website': 'Move to my own server, or back',
  'all-websites': 'All my websites',
  dashboard: 'Dashboard',
  'change-dates': 'Change the dates',
  'old-line': 'Visits before RankTape',
  live: 'Live',
  'earth-screen': 'Full-screen Earth',
  'earth-picture': 'Story picture of my Earth',
  'page-clicks': 'Clicks on a page',
  sources: 'Sources',
  'tracked-link': 'Tracked links',
  'ai-visitors': 'Visitors from AI',
  'ai-crawls': 'AI crawls',
  visits: 'People',
  'new-people': 'New users',
  paths: 'Paths',
  behaviour: 'Where people get stuck',
  retention: 'Who comes back',
  'connect-payment': 'Connect payments',
  'connect-own-payments': 'Sales from my own backend',
  revenue: 'Revenue',
  funnel: 'Funnels',
  goal: 'Goals',
  'connect-ai': 'Connect my AI',
  'api-key': 'API key',
  'your-ai': 'What my AI did',
  'what-next': 'What to do next',
  'this-week': 'This week',
  'connect-google': 'Connect Search Console',
  'add-to-google': 'Get my website on Google',
  'old-numbers': 'Bring my old numbers',
  'google-pages': 'Pages in Google',
  'ask-google': 'Ask Google to index a page',
  'ai-doors': 'AI doors',
  'ai-checkout': 'AI checkout',
  'site-check': 'Site check',
  'see-live': 'See it live',
  'open-spots': 'Open spots',
  rivals: 'Rivals',
  rewind: 'Rewind',
  'ai-answers': 'AI answers',
  keywords: 'Keywords',
  unanswered: 'Unanswered questions',
  searches: 'Searches',
  links: 'Links to get',
  'your-name': 'Your name',
  idea: 'Idea check',
  'google-clicks': 'Clicks from Google',
  traffic: 'Visits from search',
  'domain-performance': 'Domain Performance',
  domain: 'Domain strength',
  rankings: 'Rankings',
  fixes: 'Fixes',
  'before-after': 'Releases: before and after',
  'client-report': 'Client report',
  campaign: 'Campaigns',
  launch: 'Where to launch',
  'first-links': 'First links',
  alert: 'Alerts',
  'daily-pdf': 'Report by email',
  notifications: 'Notifications',
  'share-dashboard': 'Share my dashboard',
  'live-widget': 'Live widget for my website',
  invite: 'Invite my team',
  account: 'Name and password',
  passkey: 'Fingerprint or face sign-in',
  devices: 'Where I am signed in',
  'delete-account': 'Delete my account',
  'privacy-notice': 'Privacy notice',
  recordings: 'Recordings',
  'what-we-watch': 'What we watch',
  'private-pages': 'Private pages',
};
const wayTo = (g: Guide, label: string): string => {
  const way = g.way.filter((w) => w !== 'You and your settings').map((w) => (w === 'Site settings' ? 'Settings' : w));
  if (way.length > 1 && label.toLowerCase().startsWith(way.at(-1)!.toLowerCase())) way.pop();
  const way2 = way.length > 2 ? [way[0]!, way.at(-1)!] : way;
  return way2.length === 1 && way2[0] === label ? '' : way2.join(' › ');
};
const SCREENS = new Set(
  'dashboard all-websites live page-clicks sources tracked-link ai-visitors ai-crawls visits new-people paths behaviour retention revenue funnel goal your-ai what-next this-week google-pages ai-doors ai-checkout site-check see-live open-spots rivals rewind ai-answers keywords unanswered searches links your-name idea google-clicks traffic domain-performance domain rankings fixes before-after client-report campaign launch first-links alert plan recordings what-we-watch private-pages privacy-notice'.split(
    ' ',
  ),
);
const rings = (g: Guide): boolean => !SCREENS.has(g.id) && g.steps.some((s) => !s.here && s.at);

const ICONS: Record<string, string> = {
  Start: 'plus',
  'Read your numbers': 'chart',
  Money: 'card',
  'Your AI': 'ai',
  Grow: 'trending',
  'Alerts and reports': 'alerts',
  'Team and account': 'team',
  Privacy: 'lock',
};
const BRANDS = [
  'Vercel',
  'Stripe',
  'Razorpay',
  'Paddle',
  'Lemon Squeezy',
  'Polar',
  'Dodo Payments',
  'Cashfree',
  'Shopify',
  'WooCommerce',
  'PostHog',
  'Google',
  'ChatGPT',
  'Lovable',
  'WordPress',
  'Webflow',
  'Framer',
  'Wix',
];

const MORE: Array<{ label: string; where: string; words: string; icon?: string; go: Go; kind?: Found['kind'] }> = [
  {
    label: 'Top pages',
    where: 'Dashboard',
    words: 'pages top popular most viewed visited url urls best content',
    icon: 'page',
    go: { view: 'overview', card: 'Pages' },
  },
  {
    label: 'Entry pages',
    where: 'Dashboard',
    words: 'entry landing first page start enter',
    icon: 'page',
    go: { view: 'overview', card: 'Entry pages' },
  },
  {
    label: 'Countries',
    where: 'Dashboard',
    words: 'country countries where from world map location geography nation',
    icon: 'globe',
    go: { view: 'overview', card: 'Countries' },
  },
  {
    label: 'Cities',
    where: 'Dashboard',
    words: 'city cities town location region',
    icon: 'globe',
    go: { view: 'overview', card: 'Cities' },
  },
  {
    label: 'Devices',
    where: 'Dashboard',
    words: 'device devices phone iphone android mobile desktop tablet screen size',
    icon: 'phone',
    go: { view: 'overview', card: 'Devices' },
  },
  {
    label: 'Browsers',
    where: 'Dashboard',
    words: 'browser browsers chrome safari firefox edge',
    icon: 'globe',
    go: { view: 'overview', card: 'Browsers' },
  },
  {
    label: 'Systems',
    where: 'Dashboard',
    words: 'system operating os windows mac macos ios android linux',
    icon: 'phone',
    go: { view: 'overview', card: 'Systems' },
  },
  {
    label: 'Site settings',
    where: 'Settings',
    words: 'settings setting options preferences configure setup site',
    icon: 'settings',
    go: { view: 'settings' },
  },
  {
    label: 'Connections',
    where: 'Grow › Connect',
    words: 'connections integrations apps tools plug connect everything vercel github google supabase posthog',
    icon: 'grid',
    go: { view: 'grow', params: { tab: 'connect' } },
  },
  {
    label: 'Dark or light',
    where: 'Changes at once',
    words: 'dark light mode theme night colours colors switch',
    icon: 'moon',
    kind: 'act',
    go: { view: '', run: 'theme' },
  },
  {
    label: 'How to',
    where: 'Picture guides',
    words: 'guide guides docs documentation support tutorial learn',
    icon: 'info',
    kind: 'act',
    go: { view: '', run: 'help' },
  },
  {
    label: 'Log out',
    where: '',
    words: 'logout signout sign exit',
    icon: 'logout',
    kind: 'act',
    go: { view: '', run: 'logout' },
  },
];

const pairsOf = (s: string): string[] => {
  const w = split(s).map(stem);
  return w.slice(1).map((x, i) => `${w[i]} ${x}`);
};
const place = (found: Found, name: string, words: string, gives: string, at: number, id = ''): Place => {
  const says = new Map<string, number>();
  const add = (list: string[], worth: number) => list.forEach((w) => says.set(w, Math.max(says.get(w) ?? 0, worth)));
  add(wordsOf(gives), 0.7);
  add(wordsOf(`${words} ${words.replaceAll('.', ' ')}`), 2);
  add(wordsOf(name), 3);
  if (found.go.run === 'help') add(['help', 'how'], 3);
  add(wordsOf(id.replaceAll('-', ' ')), id.includes('-') ? 2.6 : 3.4);
  return {
    found,
    says,
    title: [...new Set(wordsOf(found.label))],
    pairs: new Set([...pairsOf(name), ...pairsOf(words)]),
    at,
  };
};
const PLACES: Place[] = [
  ...MORE.map((m, i) =>
    place(
      { key: `more:${m.label}`, label: m.label, where: m.where, kind: m.kind ?? 'place', icon: m.icon, go: m.go },
      m.label,
      m.words,
      '',
      i,
    ),
  ),
  ...GUIDES.filter((g) => g.id !== 'dark-mode').map((g, i) => {
    const { view = 'overview', ...params } = Object.fromEntries(new URLSearchParams(g.open));
    const long = nameOf(g.title);
    const label = SHORT[g.id] ?? long;
    const brand = BRANDS.find((b) => label.includes(b));
    return place(
      {
        key: g.id,
        label,
        where: wayTo(g, label),
        kind: 'place',
        icon: ICONS[g.area],
        ...(brand ? { brand: brand.replace(' Payments', '') } : {}),
        go: { view, params, ...(rings(g) ? { guide: g.id } : {}) },
      },
      `${label === long ? '' : label} ${long} ${g.way.at(-1) ?? ''}`,
      g.words,
      g.gives,
      MORE.length + i,
      g.id,
    );
  }),
];
const SAID = new Map<string, number>();
for (const p of PLACES) for (const w of p.says.keys()) SAID.set(w, (SAID.get(w) ?? 0) + 1);
const VOCABULARY = [...SAID.keys()];
const weight = (w: string) => Math.log(1 + PLACES.length / (SAID.get(w) ?? PLACES.length));

function meant(typed: string, last: boolean): Map<string, number> {
  const out = new Map<string, number>();
  const add = (w: string, n: number) => n > (out.get(w) ?? 0) && out.set(w, n);
  for (const w of VOCABULARY) {
    const n = likeness(typed, w, last);
    if (n >= 0.5) add(w, n);
  }
  if (out.get(typed) === 1) for (const [w, n] of out) if (n < 0.9 && !w.startsWith(typed)) out.delete(w);
  for (const [w, n] of [...out, [typed, 1] as const])
    for (const other of sameAs.get(w) ?? []) if (SAID.has(other)) add(other, n * 0.56);
  return out;
}

function placesFor(typed: string[], open: boolean, line: string[] = typed): Array<{ p: Place; score: number }> {
  if (!typed.length) return [];
  const pairs = line.slice(1).map((w, i) => `${line[i]} ${w}`);
  const joined = typed.flatMap((w, i) => (typed[i + 1] && SAID.has(w + typed[i + 1]!) ? [w + typed[i + 1]!] : []));
  const asked = [...new Set([...typed, ...joined])].map((w) => ({ w, is: meant(w, open && w === typed.at(-1)) }));
  const known = asked.filter((a) => a.is.size);
  if (!known.length) return [];
  const strange = asked.length > 1 && known.length * 2 <= asked.length;
  return PLACES.map((p) => {
    if (strange && !known.some((a) => [...a.is].some(([w, sure]) => sure >= 0.72 && (p.says.get(w) ?? 0) >= 2)))
      return { p, score: 0 };
    let score = pairs.filter((x) => p.pairs.has(x)).length * 3;
    let hit = 0;
    for (const a of known) {
      let best = 0;
      for (const [w, sure] of a.is) {
        const worth = p.says.get(w);
        if (worth) best = Math.max(best, sure * worth * weight(w));
      }
      if (best) hit++;
      score += best;
    }
    const about =
      p.title.filter((v) => known.some((a) => (a.is.get(v) ?? 0) >= 0.5)).length / Math.max(1, p.title.length);
    return { p, score: score * (0.45 + (0.55 * hit) / asked.length) * (1 + 0.3 * about) };
  })
    .filter((x) => x.score > 2)
    .sort((a, b) => b.score - a.score || a.p.at - b.p.at);
}

const DATES: Array<[RegExp, period: string, label: string]> = [
  [/\b(?:last|past|previous)\s+(?:24\s*h(?:ours?|rs?)?|day)\b|\b24\s*h(?:ours?|rs?)?\b/, '24h', 'last 24 hours'],
  [/\b(?:last|past|previous|this)\s+(?:7\s*days?|week|seven days)\b|\b7\s*d(?:ays?)?\b/, '7d', 'last 7 days'],
  [/\b(?:last|previous)\s+month\b/, 'lastmonth', 'last month'],
  [/\bthis\s+month\b/, 'month', 'this month'],
  [/\b(?:last|past|previous)\s+30\s*days?\b|\b30\s*d(?:ays?)?\b/, '30d', 'last 30 days'],
  [
    /\b(?:last|past|previous)\s+(?:90\s*days?|3\s*months?|three months|quarter)\b|\b90\s*d(?:ays?)?\b|\bquarter\b/,
    '90d',
    'last 90 days',
  ],
  [/\b(?:last|past|previous|this)\s+(?:12\s*months?|year)\b|\b12\s*m(?:onths?)?\b/, '12m', 'last 12 months'],
  [/\b(?:yesterday|yesturday|yestarday|yesterdays)\b/, 'yesterday', 'yesterday'],
  [/\b(?:today|todays|tody|toady|aaj)\b/, 'today', 'today'],
];

const OTHER_NAMES: Record<string, string> = {
  usa: 'US',
  america: 'US',
  states: 'US',
  uk: 'GB',
  england: 'GB',
  britain: 'GB',
  uae: 'AE',
  dubai: 'AE',
  emirates: 'AE',
  bharat: 'IN',
  korea: 'KR',
  holland: 'NL',
  turkey: 'TR',
  russia: 'RU',
  vietnam: 'VN',
  czech: 'CZ',
};
let named: Array<{ code: string; name: string; words: string[] }> | null = null;
function countries(): NonNullable<typeof named> {
  if (named) return named;
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  named = Object.keys(COUNTRY_CENTERS).map((code) => {
    const name = names.of(code) ?? code;
    return { code, name, words: split(name) };
  });
  return named;
}
function countryIn(words: string[]): { code: string; name: string; used: string[] } | null {
  const all = countries();
  const byCode = (code: string, used: string[]) => ({
    code,
    name: all.find((c) => c.code === code)?.name ?? code,
    used,
  });
  const line = words.join(' ');
  for (const c of all)
    if (c.words.length > 1 && line.includes(c.words.join(' '))) return { code: c.code, name: c.name, used: c.words };
  for (const w of words) if (OTHER_NAMES[w]) return byCode(OTHER_NAMES[w], [w]);
  for (const c of all)
    if (c.words.length === 1 && words.includes(c.words[0]!)) return { code: c.code, name: c.name, used: c.words };
  let best: { code: string; name: string; used: string[]; n: number } | null = null;
  for (const w of words) {
    if (w.length < 4 || SAID.has(stem(w))) continue;
    for (const c of all) {
      if (c.words.length !== 1) continue;
      const n = apart(w, c.words[0]!, c.words[0]!.length < 5 ? 0 : c.words[0]!.length < 7 ? 1 : 2);
      const most = c.words[0]!.length < 5 ? 0 : c.words[0]!.length < 7 ? 1 : 2;
      if (n <= most && w[0] === c.words[0]![0] && (!best || n < best.n))
        best = { code: c.code, name: c.name, used: [w], n };
    }
  }
  return best;
}
const DEVICES: Record<string, [string, string]> = {
  mobile: ['mobile', 'on phones'],
  phone: ['mobile', 'on phones'],
  phones: ['mobile', 'on phones'],
  mobiles: ['mobile', 'on phones'],
  desktop: ['desktop', 'on computers'],
  laptop: ['desktop', 'on computers'],
  tablet: ['tablet', 'on tablets'],
};
const NARROWS = new Set(['overview', 'visitors', 'journeys', 'behaviour', 'funnels', 'goals']);
const DATED = new Set([...NARROWS, 'ai', 'crawls', 'revenue', 'sources', 'links', 'onboarded', 'seo']);
const ON_HOME = new Set(['revenue', 'sources', 'ai', 'live']);
const PLAIN = new Set(
  [
    'visitor',
    'user',
    'peopl',
    'person',
    'traffic',
    'visit',
    'number',
    'stat',
    'data',
    'dashboard',
    'customer',
    'came',
    'view',
    'analytic',
    'graph',
    'chart',
    'all',
    'total',
    'many',
    'much',
    'day',
  ].map(stem),
);

function numbersFor(line: string, words: string[], own: Own): { found: Found; rest: string[]; when: string } | null {
  const filters: Record<string, string> = {};
  const said: string[] = [];
  let used = new Set<string>();
  let flag: string | undefined;
  let brand: string | undefined;
  let period: string | undefined;
  let when = '';
  const country = countryIn(words);
  if (country) {
    filters.country = country.code;
    said.push(country.name);
    flag = country.code;
    used = new Set(country.used);
  }
  for (const w of words) {
    const d = DEVICES[w];
    if (d && words.length > 1 && !filters.device) {
      filters.device = d[0];
      said.push(d[1]);
      used.add(w);
    }
  }
  const src = (own.sources ?? [])
    .map((s) => ({ s, w: split(s.name) }))
    .filter(({ w }) => w.length && w.every((x) => words.some((y) => x === y || (x.length > 4 && apart(x, y, 1) <= 1))))
    .sort((a, b) => b.w.length - a.w.length || b.s.visitors - a.s.visitors)[0];
  if (src) {
    filters.source = src.s.name;
    said.push(src.s.name);
    brand = src.s.name;
    for (const y of words) if (src.w.some((x) => x === y || (x.length > 4 && apart(x, y, 1) <= 1))) used.add(y);
  }
  for (const [re, p, label] of DATES) {
    const m = re.exec(line);
    if (!m) continue;
    period = p;
    when = label;
    for (const w of split(m[0])) used.add(w);
    break;
  }
  if (!said.length && !period) return null;
  const rest = words.filter((w) => !used.has(w));
  const label = said.length
    ? `${said.join(', ')}${when ? `, ${when}` : ''}`
    : when.charAt(0).toUpperCase() + when.slice(1);
  const count =
    src && said.length === 1
      ? src.s.visitors
      : country && said.length === 1
        ? own.countries?.find((c) => c.name === country.code)?.visitors
        : undefined;
  return {
    found: {
      key: `numbers:${JSON.stringify([filters, period])}`,
      label,
      where: 'Dashboard',
      kind: 'numbers',
      flag,
      brand,
      icon: period && !said.length ? 'calendar' : 'chart',
      ...(count !== undefined && !period ? { count } : {}),
      go: { view: 'overview', filters, period },
    },
    rest,
    when,
  };
}

function ownFor(line: string, typed: string[], own: Own): Found[] {
  const out: Found[] = [];
  const bare = line.trim().replace(/^https?:\/\/[^/]+/, '');
  const asPath = bare.startsWith('/');
  if (!typed.length && !asPath) return out;
  const pages = (own.pages ?? []).flatMap((p) => {
    if (asPath)
      return p.name.toLowerCase().startsWith(bare.toLowerCase())
        ? [{ p, n: p.name.length === bare.length ? 9 : 5 }]
        : [];
    const said = split(p.name.replace(/[-_/]+/g, ' ')).map(stem);
    const hit = typed.filter((t) => said.some((w) => likeness(t, w, t === typed.at(-1)) >= 0.75)).length;
    return said.length && hit === typed.length ? [{ p, n: hit / said.length + 1 }] : [];
  });
  for (const { p } of pages.sort((a, b) => b.n - a.n || b.p.visitors - a.p.visitors).slice(0, 3)) {
    out.push({
      key: `page:${p.name}`,
      label: p.name,
      where: 'Your page',
      kind: 'page',
      icon: 'page',
      count: p.visitors,
      go: { view: 'overview', filters: { page: p.name } },
    });
  }
  for (const s of own.sites ?? []) {
    const q = line.toLowerCase().trim();
    if (q.length > 1 && (s.domain.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)))
      out.push({
        key: `site:${s.domain}`,
        label: s.domain,
        where: 'Your website',
        kind: 'site',
        brand: '',
        go: { view: 'overview', site: s.domain },
      });
  }
  return out;
}

export function findAnything(line: string, own: Own = {}, opts: { most?: number; open?: boolean } = {}): Found[] {
  const most = opts.most ?? 7;
  const open = opts.open ?? !/\s$/.test(line);
  const raw = split(line);
  if (!raw.length && !line.trim().startsWith('/')) return [];
  const big = raw.filter((w) => !STOP.has(w));
  const words = big.length ? big : raw;
  const typed = words.map(stem);
  const mine = ownFor(line, typed, own);
  const narrowed = numbersFor(line.toLowerCase(), raw, own);
  const out: Found[] = [];
  let left = typed;
  if (narrowed) {
    left = narrowed.rest.filter((w) => !STOP.has(w)).map(stem);
    const about = left.filter((w) => !PLAIN.has(w));
    const at = about.length ? placesFor(about, open)[0]?.p.found : undefined;
    const go = narrowed.found.go;
    const chosen = Object.keys(go.filters ?? {}).length > 0;
    if (at && !at.go.guide && at.go.view === 'overview' && !at.go.card) out.push(narrowed.found);
    else if (at && !at.go.guide && (chosen ? NARROWS : DATED).has(at.go.view))
      out.push({
        ...narrowed.found,
        key: `${narrowed.found.key}:${at.key}`,
        label: `${at.label}: ${narrowed.found.label}`,
        where: at.where,
        go: { ...go, view: at.go.view, params: at.go.params, card: at.go.card },
      });
    else if (!about.length || (at && ON_HOME.has(at.go.view))) out.push(narrowed.found);
    if (!about.length && chosen)
      out.push({
        ...narrowed.found,
        key: `${narrowed.found.key}:people`,
        label: `People: ${narrowed.found.label}`,
        where: '',
        count: undefined,
        go: { ...go, view: 'visitors' },
      });
    const named = placesFor(typed, open);
    if (!about.length) {
      const least = narrowed.found.brand && !go.period ? 4 : 9;
      return [
        ...new Map(
          [...out, ...named.filter((x) => x.score >= least).map((x) => x.p.found)].map((f) => [f.key, f]),
        ).values(),
      ].slice(0, Math.min(most, 5));
    }
    const screen = named[0]?.p.found;
    if (
      narrowed.found.brand &&
      screen &&
      !screen.go.guide &&
      go.period &&
      DATED.has(screen.go.view) &&
      screen.label.toLowerCase().includes(narrowed.found.brand.toLowerCase())
    )
      out.unshift({
        ...screen,
        key: `${screen.key}:${go.period}`,
        label: `${screen.label}: ${narrowed.when}`,
        go: { ...screen.go, period: go.period },
      });
  }
  const scored = placesFor(typed, open, raw.map(stem));
  if (own.releases && scored[0]?.p.found.key === 'connect-vercel' && !raw.some((w) => likeness(w, 'connect') > 0.6)) {
    const at = scored.findIndex((x) => x.p.found.key === 'before-after');
    if (at > 0) scored.unshift({ ...scored.splice(at, 1)[0]!, score: scored[0]!.score });
  }
  const top = scored[0]?.score ?? 0;
  const places = scored.filter((x) => x.score >= top * 0.42).map((x) => x.p.found);
  const exactPage = line.trim().startsWith('/');
  out.push(
    ...(exactPage
      ? [...mine, ...places]
      : [
          ...mine.filter((m) => m.kind === 'site'),
          ...places.slice(0, 3),
          ...mine.filter((m) => m.kind === 'page'),
          ...places.slice(3),
        ]),
  );
  if (narrowed && !out.includes(narrowed.found) && !out.some((f) => f.key.startsWith(narrowed.found.key)))
    out.push(narrowed.found);
  return [...new Map(out.map((f) => [f.key, f])).values()].slice(0, most);
}

export const FIRST_KEYS = ['before-after', 'more:Connections', 'see-live', 'this-week', 'visits', 'revenue'];
export const placeByKey = (key: string): Found | undefined => PLACES.find((p) => p.found.key === key)?.found;
