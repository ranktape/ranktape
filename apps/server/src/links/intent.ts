import { PLATFORMS, type LinkStyle, type Platform } from './platforms';

/**
 * "Type where you'll share it → get the right link." Turns a sentence like
 *   "reddit r/SaaS comment about our launch, link to pricing"
 * into a correctly tagged link. Deterministic rules: instant, free, no AI needed.
 */
interface LinkContext {
  /** the site's domain (example.com) */
  domain: string;
  /** base URL for the site (https://example.com) */
  base: string;
  /** paths real visitors opened recently (to match "pricing page" → /pricing) */
  pages: string[];
  now?: Date;
}

export interface LinkSuggestion {
  text: string;
  platform: { id: string; name: string; group: string } | null;
  /** other platforms mentioned in the text */
  alsoDetected: Array<{ id: string; name: string }>;
  placement: string;
  destination: string;
  matchedPage: string | null;
  utm: { source: string; medium: string; campaign: string; content: string; term: string };
  style: LinkStyle;
  /** the link with tags (or ?ref=) */
  fullUrl: string;
  label: string;
  tips: string[];
  warnings: string[];
  confidence: 'high' | 'medium' | 'low';
  /** ready-made variations (e.g. one per newsletter spot) */
  alternatives: Array<{ label: string; content: string; fullUrl: string }>;
  sendsReferrer: 'yes' | 'sometimes' | 'no' | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function slug(s: string, max = 60): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

const CAMPAIGN_WORDS: Array<[RegExp, string]> = [
  [/\bblack friday\b/, 'black-friday'],
  [/\bcyber monday\b/, 'cyber-monday'],
  [/\bdiwali\b/, 'diwali'],
  [/\bholi\b/, 'holi'],
  [/\b(christmas|xmas)\b/, 'christmas'],
  [/\bnew year\b/, 'new-year'],
  [/\bre-?launch\b/, 'relaunch'],
  [/\blaunch(ing|ed)?\b/, 'launch'],
  [/\bproduct hunt launch\b/, 'launch'],
  [/\bgiveaway\b/, 'giveaway'],
  [/\b(contest|competition)\b/, 'contest'],
  [/\bwebinar\b/, 'webinar'],
  [/\bwaitlist\b/, 'waitlist'],
  [/\bearly access\b/, 'early-access'],
  [/\bbeta\b/, 'beta'],
  [/\bsale\b/, 'sale'],
  [/\b(promo|discount|coupon|offer)\b/, 'promo'],
  [/\b(changelog|release notes)\b/, 'changelog'],
  [/\bcase stud(y|ies)\b/, 'case-study'],
  [/\b(tutorial|how-?to|guide)\b/, 'tutorial'],
  [/\bama\b/, 'ama'],
  [/\bhiring\b/, 'hiring'],
];

const STOP = new Set(
  'a an the to on in at of for and or with my our your this that it its is be about link links share sharing post posting posted put add use using page site website url from into via please want wanna will going gonna i we me you new get make create give send can should here there'.split(
    ' ',
  ),
);

const PAGE_WORDS: Array<[RegExp, RegExp]> = [
  [/\b(home ?page|homepage|landing( page)?|home)\b/, /^\/$/],
  [/\b(pricing|prices?|plans?)\b/, /(pricing|plans|price)/],
  [/\b(sign ?up|signup|register|free trial|trial|get started)\b/, /(signup|sign-up|register|trial|start)/],
  [/\b(checkout|buy|purchase)\b/, /(checkout|buy|cart|order)/],
  [/\bblog\b/, /^\/blog$/],
  [/\b(docs|documentation)\b/, /^\/docs/],
  [/\bdemo\b/, /demo/],
  [/\bcontact\b/, /contact/],
  [/\babout\b/, /about/],
  [/\bfeatures?\b/, /features?/],
  [/\btemplates?\b/, /templates?/],
  [/\b(compare|comparison|vs|alternative)\b/, /(compare|vs|alternative)/],
];

function matchPage(text: string, pages: string[]): string | null {
  const lower = text.toLowerCase();
  // 1) an explicit path: "/pricing" (but not reddit's r/name)
  const explicit = lower.match(/(?:^|\s)(\/[a-z0-9\-._~%/]*[a-z0-9\-_~%/])(?=$|[\s,.;!?])/);
  if (explicit && !/^\/r\//.test(explicit[1]!)) return explicit[1]!;
  // 2) well-known page words
  for (const [words, pathRe] of PAGE_WORDS) {
    if (words.test(lower)) {
      if (pathRe.source === '^\\/$') return '/';
      const hit = pages.filter((p) => pathRe.test(p)).sort((a, b) => a.length - b.length)[0];
      if (hit) return hit;
    }
  }
  // 3) word overlap with real pages ("gst invoice blog post" → /blog/gst-invoice-format-india)
  const tokens = new Set(
    lower
      .replace(/https?:\/\/\S+/g, ' ')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !STOP.has(t)),
  );
  let best: { path: string; score: number } | null = null;
  for (const p of pages) {
    const parts = p
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
    let score = 0;
    for (const t of parts) if (tokens.has(t)) score++;
    if (score > 0 && (!best || score > best.score || (score === best.score && p.length < best.path.length)))
      best = { path: p, score };
  }
  return best && best.score >= 1 ? best.path : null;
}

function detectPlatforms(lower: string): Platform[] {
  const found: Array<{ p: Platform; at: number; ad: boolean }> = [];
  for (const p of PLATFORMS) {
    const m = lower.match(p.re);
    if (m && m.index !== undefined) found.push({ p, at: m.index, ad: p.group === 'Ads' });
  }
  // Ads win (e.g. "instagram ads" is not organic Instagram); then the earliest mention.
  found.sort((a, b) => Number(b.ad) - Number(a.ad) || a.at - b.at);
  const out: Platform[] = [];
  for (const f of found) {
    // "facebook ads" also matches organic Facebook: drop organic duplicates of a matched ad platform.
    if (out.some((o) => o.group === 'Ads' && o.source === f.p.source)) continue;
    if (!out.includes(f.p)) out.push(f.p);
  }
  return out;
}

function words(text: string, after: RegExp, max = 4): string | null {
  const m = text.match(after);
  if (!m) return null;
  const tail = text
    .slice(m.index! + m[0].length)
    .trim()
    .split(/\s+/);
  const picked: string[] = [];
  for (const w of tail) {
    const lw = w.toLowerCase().replace(/[^a-z0-9#@-]/g, '');
    if (!lw || STOP.has(lw) || /^(about|for|link|with|to|on)$/.test(lw)) break;
    picked.push(w.replace(/[,.;:!?]+$/, ''));
    if (picked.length >= max || /[,.;:!?]$/.test(w)) break;
  }
  return picked.length ? picked.join(' ') : null;
}

function campaignFrom(text: string, lower: string, now: Date): { campaign: string; explicit: boolean } {
  const explicit = text.match(
    /\bcampaign[:=\s]+["“]?([\w][\w\s-]{0,40}?)["”]?(?=$|[,.;]|\s(?:on|in|for|to|link|via)\b)/i,
  );
  if (explicit) return { campaign: slug(explicit[1]!), explicit: true };
  const quoted = text.match(/["“]([^"”]{2,50})["”]/);
  if (quoted) return { campaign: slug(quoted[1]!), explicit: true };
  const issue = lower.match(/\bissue\s*#?\s*(\d{1,5})\b/);
  if (issue) return { campaign: `issue-${issue[1]}`, explicit: true };
  const version = lower.match(/\b(v\d+(?:\.\d+)?)\b/);
  for (const [re, name] of CAMPAIGN_WORDS)
    if (re.test(lower)) return { campaign: version ? `${name}-${version[1]}` : name, explicit: true };
  if (version) return { campaign: `release-${version[1]!.replace('.', '-')}`, explicit: true };
  return { campaign: `${MONTHS[now.getUTCMonth()]}-${now.getUTCFullYear()}`, explicit: false };
}

function stripTags(url: URL): URL {
  const u = new URL(url.toString());
  for (const k of [...u.searchParams.keys()]) if (/^utm_|^ref$|^rt_c$/.test(k)) u.searchParams.delete(k);
  return u;
}

function buildUrl(dest: string, style: LinkStyle, utm: LinkSuggestion['utm']): string {
  const u = stripTags(new URL(dest));
  if (style === 'ref') {
    u.searchParams.set('ref', utm.source);
    if (utm.content) u.searchParams.set('utm_content', utm.content);
  } else {
    u.searchParams.set('utm_source', utm.source);
    u.searchParams.set('utm_medium', utm.medium);
    if (utm.campaign) u.searchParams.set('utm_campaign', utm.campaign);
    if (utm.content) u.searchParams.set('utm_content', utm.content);
    if (utm.term) u.searchParams.set('utm_term', utm.term);
  }
  return u.toString();
}

export function suggestLink(text: string, ctx: LinkContext): LinkSuggestion {
  const now = ctx.now ?? new Date();
  const raw = String(text || '').slice(0, 500);
  const lower = raw.toLowerCase();
  const warnings: string[] = [];

  // Destination: a URL on the site, another URL, a path, or a page name.
  let destination = `${ctx.base}/`;
  let matchedPage: string | null = null;
  const urls = raw.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  const platformsFound = detectPlatforms(lower.replace(/https?:\/\/\S+/g, (u) => u.replace(/[^a-z.]/g, ' ')));
  const platform = platformsFound[0] ?? null;
  const ownUrl = urls.find((u) => {
    try {
      const h = new URL(u).hostname.replace(/^www\./, '');
      return h === ctx.domain || h.endsWith('.' + ctx.domain);
    } catch {
      return false;
    }
  });
  if (ownUrl) {
    destination = ownUrl.replace(/[),.;]+$/, '');
    matchedPage = new URL(destination).pathname;
  } else {
    const other = urls.find((u) => {
      try {
        const h = new URL(u).hostname;
        return !PLATFORMS.some((p) => p.re.test(h.replace(/[^a-z.]/g, ' ')));
      } catch {
        return false;
      }
    });
    if (other) {
      destination = other.replace(/[),.;]+$/, '');
      warnings.push(`Clicks are counted, but visits after the click are only tracked on ${ctx.domain}.`);
    } else {
      matchedPage = matchPage(raw, ctx.pages);
      if (matchedPage) destination = ctx.base + matchedPage;
    }
  }

  // Source, medium, placement.
  let source = platform?.source ?? '';
  let medium = platform?.medium ?? '';
  let content = '';
  let placement = '';
  const paid = /\b(ads?|sponsored|promoted|boost(ed)?|paid)\b/.test(lower);
  if (platform && paid && platform.group !== 'Ads' && platform.paidMedium) medium = platform.paidMedium;

  const placementHit = platform?.placements?.find((pl) => pl.re.test(lower));
  if (placementHit) placement = placementHit.label;

  if (platform?.id === 'reddit' || platform?.id === 'reddit-ads') {
    const sub = raw.match(/(?:^|\s|\/)r\/([A-Za-z0-9_]{2,30})/);
    if (sub) {
      content = slug(`r-${sub[1]}${placementHit ? '-' + placementHit.id : ''}`);
      placement = `r/${sub[1]}${placementHit ? ' · ' + placementHit.label : ''}`;
    } else if (placementHit) content = placementHit.id;
  } else if (platform && ['discord', 'slack'].includes(platform.id)) {
    const ch = raw.match(/#([A-Za-z0-9_-]{2,40})/);
    const server =
      raw.match(/(?:in|on)\s+(?:the\s+)?([\w' -]{2,40}?)\s+(?:server|community|workspace)\b/i)?.[1] ?? null;
    content = slug([server, ch?.[1]].filter(Boolean).join('-')) || placementHit?.id || '';
    if (ch) placement = `#${ch[1]}`;
  } else if (platform && ['facebook', 'whatsapp', 'telegram'].includes(platform.id)) {
    const group = words(raw, /\b(group|channel|community)\b/i, 4);
    content = slug(group ? `${placementHit?.id ?? 'group'}-${group}` : (placementHit?.id ?? ''));
    if (group) placement = `${placementHit?.label ?? 'group'}: ${group}`;
  } else if (platform?.id === 'newsletter') {
    const name = raw.match(/([A-Za-z0-9][\w'’ -]{1,40}?)\s+newsletter/i)?.[1];
    if (name && !STOP.has(name.toLowerCase().trim()) && !/^(my|our|the|weekly|monthly|daily)$/i.test(name.trim()))
      source = slug(name);
    const brand = lower.match(/\b(substack|beehiiv|mailchimp|convertkit|buttondown)\b/)?.[1];
    if (brand && source === 'newsletter') source = brand;
    content = placementHit?.id ?? '';
  } else if (platform?.id === 'directory') {
    const dir = lower.match(
      /\b(alternativeto|saashub|g2|capterra|crunchbase|futurepedia|theresanaiforthat|tinylaunch|microlaunch|devhunt)\b/,
    )?.[1];
    if (dir) source = dir;
    else if (lower.match(/\bthere'?s an ai for that\b/)) source = 'theresanaiforthat';
  } else if (platform?.id === 'qr') {
    if (placementHit) source = placementHit.id;
  } else if (platform?.id === 'influencer') {
    const handle =
      raw.match(/@([A-Za-z0-9_.]{2,40})/)?.[1] ?? words(raw, /\b(influencer|creator|affiliate|partner|sponsor)\b/i, 2);
    if (handle) source = slug(handle);
    const where = PLATFORMS.find((p) => p.group !== 'Ads' && p.id !== 'influencer' && p.re.test(lower));
    if (where) content = where.id;
  } else if (platform?.id === 'podcast') {
    const name = raw.match(/(?:on|for)\s+(?:the\s+)?([A-Za-z0-9][\w' -]{1,40}?)\s+podcast/i)?.[1];
    if (name) source = slug(name);
  } else if (platform?.id === 'youtube') {
    // Only a quoted title counts ("video "GST in 5 minutes""); otherwise "video description" would repeat
    // itself.
    const vid = raw.match(/\bvideo\s+["“]([^"”]{3,60})["”]/i)?.[1];
    content = slug([placementHit?.id, vid].filter(Boolean).join('-')) || '';
  } else if (
    platform?.id === 'x' ||
    platform?.id === 'linkedin' ||
    platform?.id === 'instagram' ||
    platform?.id === 'tiktok'
  ) {
    content = placementHit?.id ?? '';
  } else if (placementHit) {
    content = placementHit.id;
  }

  // No known platform: maybe a website ("guest post on someblog.com").
  let sourceIsDomain = false;
  if (!platform) {
    const site = lower.replace(/https?:\/\//g, ' ').match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b/);
    medium = 'referral';
    if (site && site[1] !== ctx.domain && !site[1]!.endsWith('.' + ctx.domain)) {
      source = site[1]!.replace(/^www\./, '');
      sourceIsDomain = true;
    } else {
      const isPageWord = (w: string) => PAGE_WORDS.some(([re]) => re.test(w));
      const firstWord = lower
        .split(/\s+/)
        .map((w) => w.replace(/[^a-z0-9-]/g, ''))
        .find((w) => w.length >= 3 && !STOP.has(w) && !isPageWord(w) && !CAMPAIGN_WORDS.some(([re]) => re.test(w)));
      source = firstWord ? slug(firstWord, 30) : 'link';
    }
  }

  // A/B variants.
  const ab = /\ba\s*\/\s*b\b|\bsplit test\b|\bab test\b/.test(lower);
  const variant = lower.match(/\b(?:variant|version|option)\s+([a-c1-3])\b/)?.[1];
  if (variant) content = [content, `v${variant}`].filter(Boolean).join('-');

  // A quoted video title is the content, not the campaign.
  const titleUsed = platform?.id === 'youtube' && /\bvideo\s+["“]/i.test(raw);
  const { campaign, explicit } = campaignFrom(titleUsed ? raw.replace(/["“][^"”]*["”]/g, ' ') : raw, lower, now);
  const term = platform?.group === 'Ads' ? slug(words(raw, /\bkeyword\b/i, 4) ?? '', 60) : '';
  const cleanSource = sourceIsDomain ? source.replace(/[^a-z0-9.-]/g, '').slice(0, 60) : slug(source, 60);
  const utm = { source: cleanSource || 'link', medium, campaign, content: slug(content, 80), term };
  const style: LinkStyle = platform?.style ?? 'full';
  const fullUrl = buildUrl(destination, style, utm);

  const alternatives: LinkSuggestion['alternatives'] = [];
  const addAlt = (label: string, c: string) => {
    if (c === utm.content) return;
    alternatives.push({ label, content: c, fullUrl: buildUrl(destination, style, { ...utm, content: c }) });
  };
  if (ab) {
    addAlt('Version A', slug([content, 'va'].filter(Boolean).join('-')));
    addAlt('Version B', slug([content, 'vb'].filter(Boolean).join('-')));
  }
  if (platform?.id === 'newsletter' && !placementHit) {
    for (const pl of platform.placements!) addAlt(pl.label, pl.id);
  }
  if (platform?.id === 'linkedin' && !placementHit) addAlt('first comment', 'comment');
  if (platform?.id === 'x' && !placementHit) addAlt('first reply', 'reply');

  if (!platform)
    warnings.push('Tell us where you\'ll share it (e.g. "reddit r/SaaS", "newsletter", "QR flyer") for a better link.');
  if (!explicit && style !== 'ref')
    warnings.push(`Campaign set to "${campaign}". Add a word like "launch" or campaign:"name" to change it.`);
  if (!matchedPage && !ownUrl && destination === `${ctx.base}/`)
    warnings.push('Linking to your home page. Mention a page (e.g. "pricing" or "/blog/post") to change it.');

  const labelParts = [platform?.name ?? (source ? source : 'Link'), placement, campaign].filter(Boolean);
  const tips = [...(platform?.tips ?? [])];
  if (platform?.sendsReferrer === 'no')
    tips.push('This place usually hides where visitors come from; the tags in this link fix that.');

  return {
    text: raw,
    platform: platform ? { id: platform.id, name: platform.name, group: platform.group } : null,
    alsoDetected: platformsFound.slice(1).map((p) => ({ id: p.id, name: p.name })),
    placement,
    destination: stripTags(new URL(destination)).toString(),
    matchedPage,
    utm,
    style,
    fullUrl,
    label: labelParts.join(' · '),
    tips,
    warnings,
    confidence: platform ? (matchedPage || ownUrl ? 'high' : 'medium') : 'low',
    alternatives,
    sendsReferrer: platform?.sendsReferrer ?? null,
  };
}
