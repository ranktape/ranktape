import { pool, type Fetcher } from './http';
import { isHtml, parsePage } from './html';
import { allWords, headlineWords } from './keywords';
import type { Searcher } from './search';
import type { Suggester } from './suggest';
import { KIND } from './category';
import { priceOn } from './price';
import { compactName, STOP, words } from './text';
import { RIVALS_VERSION, type Keyword, type PageFacts, type Rival, type RivalsReport, type SiteContext } from './types';

const NOT_A_RIVAL =
  /(^|\.)(reddit|quora|wikipedia|youtube|medium|linkedin|facebook|twitter|x|instagram|tiktok|pinterest|github|stackoverflow|stackexchange|apple|microsoft|google|amazon|g2|capterra|getapp|softwareadvice|trustpilot|producthunt|alternativeto|slant|sourceforge|softonic|cnet|techradar|pcmag|zapier|hubspot|forbes|nytimes|wired|theverge|tomsguide|lifewire|makeuseof|howtogeek|zdnet|dev|substack|indiehackers|ycombinator)\.(com|org|net|to|co|io)$/i;
export const couldBeRival = (host: string): boolean =>
  !NOT_A_RIVAL.test(host) && !/\.(gov|edu|mil|ac)(\.[a-z]{2})?$/i.test(host);
const GENERIC =
  /^(the|best|top|free|good|new|open|source|open source|software|app|apps|tool|tools|online|download|mac|macos|osx|windows|win|linux|ubuntu|debian|fedora|arch|kde|gnome|ios|iphone|ipad|android|chrome|firefox|safari|edge|paid|cheap|simple|shared|cloud|local|smart|alternative|alternatives|review|reviews|similar|like|use|using|what|how|why|is|a|an|for|to|with|and|or|vs|versus|spreadsheets?|excel|sheets|paper|pen|email|notes|notepad|manual|diy|in-house|agency|freelancer|\d+)$/i;

const NOT_POSITIONING_PAGE =
  /\/(activate|account|checkout|cart|basket|sign-?in|sign-?up|log-?in|register|join|search|refund|returns?|shipping|delivery|privacy|terms|cookies?|legal|policy|policies|imprint|impressum|bug-reward|support|help|contact|status)(\/|$|-)/i;
const FRAGMENT_START =
  /^(still|keep|just|even|also|really|always|never|already|almost|ever|very|quite|much|more|most|less|least|then|than|there|here|when|while|where|what|which|that|this|these|those|they|them|their|your|our|its|his|her|get|gets|got|let|lets|make|makes|made|take|takes|took|give|gives|gave|come|comes|came|goes|went|done|does|doing|said|says|ago|yet|too|else|unlock|download|buy|upgrade|install|order|book|subscribe|claim|grab|save)$/;
const FRAGMENT_END =
  /^(without|with|from|into|onto|over|under|about|after|before|again|away|back|still|even|also|just|only|ever|never|already|more|less|wins|win|does|done|than|then|there|here|which|that|this|these|those|them|they|its|your|our|their|you|yours|ours|multiple|several|many|other|same|different|each|every|any|some|such|own)$/;
const DOING =
  /^(keep|start|stop|try|begin|continue|enjoy|go|get|let|see|watch|read|learn|find|join|sign|log|click|tap|press)$/;
const VERB_FIRST =
  /^(does|do|makes|keeps|lets|gives|turns|saves|finds|shows|works|runs|puts|helps|takes|sends|tracks|builds|creates|stores|syncs|checks|writes|reads|copies|pastes|opens|launches|merges|converts|answers|remembers|fixes|is|has|can|will|never|always|only|just|automatically)\b/i;
const thatOrWith = (phrase: string) => `${VERB_FIRST.test(phrase) ? 'that' : 'with'} ${phrase}`;
const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};

const titleName = (n: string): string =>
  n
    .split(' ')
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(' ');

interface Candidate {
  name: string;
  url?: string;
  from: Rival['from'];
  yourPage?: string;
  linked?: boolean;
  joined?: string;
  about?: Set<string>;
}

const NOT_A_HOME =
  /(^|\.)(apps\.apple|apps\.microsoft|play\.google|microsoft|apple|google|x|twitter|facebook|instagram|linkedin|youtube|tiktok|reddit|producthunt|alternativeto|g2|capterra|wikipedia|medium|substack)\.(com|org|net)$/i;

function isNameHost(label: string, want: string): boolean {
  const bare = label.replace(/^(get|use|try|join)(?=.{3,})/, '');
  return [label, bare].some(
    (l) =>
      l === want ||
      (l.startsWith(want) &&
        /^(app|apps|hq|labs|inc|software|cp|io|ai|dev|tool|tools|official)$/.test(l.slice(want.length))),
  );
}

export function homeFromYourPage(page: PageFacts | undefined, name: string): string | undefined {
  if (!page) return undefined;
  const want = compactName(name);
  if (want.length < 3) return undefined;
  let byPath: string | undefined;
  for (const l of page.links) {
    if (l.internal || !/^https?:/i.test(l.href)) continue;
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (NOT_A_HOME.test(host)) continue;
    const label = compactName(host.split('.').slice(0, -1).join(''));
    if (isNameHost(label, want)) return `${u.protocol}//${u.host}/`;
    if (
      !byPath &&
      /(^|\.)(github\.com|gitlab\.com|sourceforge\.net|codeberg\.org)$/.test(host) &&
      u.pathname.split('/').some((seg) => compactName(seg) === want)
    )
      byPath = `${u.protocol}//${u.host}${u.pathname.split('/').slice(0, 3).join('/')}`;
    if (
      !byPath &&
      /\.(github\.io|sourceforge\.io)$/.test(host) &&
      (label.split(/(?=github|sourceforge)/)[0]!.includes(want) ||
        u.pathname.split('/').some((seg) => compactName(seg) === want))
    )
      byPath = `${u.protocol}//${u.host}${u.pathname}`;
  }
  return byPath;
}

const GOOGLE_ANALYTICS = 'https://marketingplatform.google.com/about/analytics/';
const KNOWN_HOMES: Record<string, { name: string; url: string }> = {
  ga4: { name: 'GA4', url: GOOGLE_ANALYTICS },
  googleanalytics: { name: 'Google Analytics', url: GOOGLE_ANALYTICS },
  googleanalytics4: { name: 'Google Analytics', url: GOOGLE_ANALYTICS },
  universalanalytics: { name: 'Google Analytics', url: GOOGLE_ANALYTICS },
  googletagmanager: { name: 'Google Tag Manager', url: 'https://marketingplatform.google.com/about/tag-manager/' },
  googlesearchconsole: { name: 'Google Search Console', url: 'https://search.google.com/search-console/about' },
  searchconsole: { name: 'Google Search Console', url: 'https://search.google.com/search-console/about' },
  lookerstudio: { name: 'Looker Studio', url: 'https://lookerstudio.google.com/' },
  googledatastudio: { name: 'Looker Studio', url: 'https://lookerstudio.google.com/' },
  googleads: { name: 'Google Ads', url: 'https://ads.google.com/' },
  googlebusinessprofile: { name: 'Google Business Profile', url: 'https://www.google.com/business/' },
  googlemybusiness: { name: 'Google Business Profile', url: 'https://www.google.com/business/' },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/' },
  microsoftclarity: { name: 'Microsoft Clarity', url: 'https://clarity.microsoft.com/' },
  powerbi: { name: 'Power BI', url: 'https://www.microsoft.com/power-platform/products/power-bi' },
  microsoftcopilot: { name: 'Microsoft Copilot', url: 'https://copilot.microsoft.com/' },
  adobeanalytics: {
    name: 'Adobe Analytics',
    url: 'https://business.adobe.com/products/analytics/adobe-analytics.html',
  },
  perplexity: { name: 'Perplexity', url: 'https://www.perplexity.ai/' },
};

function nameFromSuggestion(s: string, brandC: string, categoryWords: Set<string>): string[] {
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const n = (raw ?? '').trim();
    if (!n || n.length < 2 || n.length > 24 || /^\d+$/.test(compactName(n))) return;
    const w = n.split(' ');
    if (w.length > 2 || GENERIC.test(n)) return;
    if (
      compactName(n).includes(brandC) ||
      w.some((x) => categoryWords.has(x) || categoryWords.has(x.replace(/s$/, ''))) ||
      w.every((x) => STOP.has(x) || GENERIC.test(x))
    )
      return;
    out.push(n);
  };
  const vs = /^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/.exec(s);
  if (vs) {
    push(vs[1]);
    push(vs[2]);
  }
  const alt = /^(.+?)\s+alternatives?\b/.exec(s);
  if (alt) push(alt[1]);
  const like = /\b(?:like|alternative to|alternatives to|instead of)\s+(.+)$/.exec(s);
  if (like) push(like[1]);
  return out;
}

async function openRival(
  c: Candidate,
  fetcher: Fetcher,
  categoryWords: Set<string>,
): Promise<{ rival: Rival; facts: PageFacts[] } | null> {
  const known = c.url ? undefined : KNOWN_HOMES[compactName(c.name)];
  const guesses = [compactName(c.name), ...(c.joined && c.joined !== compactName(c.name) ? [c.joined] : [])];
  const guessed = !c.url && !known;
  const tryUrls = c.url
    ? [c.url]
    : known
      ? [known.url]
      : guesses.flatMap((g) => ['com', 'app', 'io', 'ai', 'org'].map((tld) => `https://${g}.${tld}/`));
  const asked = guessed
    ? await Promise.all(tryUrls.map((url) => fetcher(url, { timeoutMs: 4000, maxBytes: 1_500_000 })))
    : [];
  const fit = asked.map((res, i) => {
    if (!c.about?.size || res.status !== 200 || !isHtml(res.headers.get('content-type') ?? '', res.text)) return 0;
    const p = parsePage(res.text, tryUrls[i]!, {
      status: 200,
      ms: res.ms,
      xRobots: '',
      contentType: '',
      finalUrl: res.url || tryUrls[i]!,
      depth: 0,
    });
    const own = new Set(words(c.name));
    return new Set(
      words(`${p.title} ${p.description} ${p.h1.join(' ')} ${p.subhead}`).filter(
        (w) => w.length > 3 && !STOP.has(w) && !own.has(w) && c.about!.has(w),
      ),
    ).size;
  });
  const order = tryUrls.map((_, i) => i).sort((a, b) => (fit[b] ?? 0) - (fit[a] ?? 0) || a - b);
  for (const i of order) {
    const url = tryUrls[i]!;
    const res = guessed ? asked[i]! : await fetcher(url, { timeoutMs: 10_000, maxBytes: 1_500_000 });
    if (guessed && c.from === 'site' && !categoryWords.size && fit[i]! < 2) continue;
    if (res.status !== 200 || !isHtml(res.headers.get('content-type') ?? '', res.text)) continue;
    if (!c.url && !known) {
      try {
        const landed = compactName(new URL(res.url || url).hostname.replace(/^www\./, '').split('.')[0] ?? '');
        if (!guesses.some((g) => landed.includes(g))) continue;
      } catch {
        continue;
      }
    }
    const page = parsePage(res.text, url, {
      status: 200,
      ms: res.ms,
      xRobots: '',
      contentType: res.headers.get('content-type') ?? '',
      finalUrl: res.url || url,
      depth: 0,
    });
    if (
      /\b(?:domain|\.[a-z]{2,8}) (?:name )?(?:is |may be )?for sale\b|\bbuy this domain\b/i.test(
        `${page.title} ${page.description} ${page.h1.join(' ')}`,
      )
    )
      continue;
    if (c.from === 'suggest' && !categoryWords.size) continue;
    if (c.from !== 'you' && !c.linked && categoryWords.size) {
      const t = new Set(
        words(
          `${page.title} ${page.description} ${page.h1.join(' ')} ${c.from === 'site' ? page.text : page.text.slice(0, 6000)}`,
        ),
      );
      const overlap = [...categoryWords].filter((w) => t.has(w) || t.has(`${w}s`)).length;
      const main = [...categoryWords].sort((a, b) => b.length - a.length)[0] ?? '';
      const fits =
        c.from === 'site' ? t.has(main) || t.has(`${main}s`) : overlap >= Math.ceil(categoryWords.size * 0.75);
      if (!fits) continue;
      if (c.from === 'suggest') {
        const front = new Set(words(`${page.title} ${page.description} ${page.h1.join(' ')} ${page.subhead}`));
        const telling = [...categoryWords].filter((w) => !KIND.test(w));
        if (
          !(telling.length ? telling : [...categoryWords]).some(
            (w) => front.has(w) || front.has(`${w}s`) || (w.endsWith('s') && front.has(w.slice(0, -1))),
          )
        )
          continue;
      }
    }
    const facts = [page];
    const lodger =
      /(^|\.)(github\.com|gitlab\.com|codeberg\.org|sourceforge\.net|apps\.apple\.com|play\.google\.com|chromewebstore\.google\.com)$/i.test(
        new URL(res.url || url).hostname,
      );
    const pricing = lodger
      ? undefined
      : page.links.find((l) => l.internal && /\/(pricing|plans|price)(\/|$)/i.test(l.href));
    let priceSeen = lodger ? '' : (priceOn(page, 'home')?.text ?? '');
    if (pricing) {
      const pr = await fetcher(pricing.href, { timeoutMs: 8000, maxBytes: 1_000_000 });
      if (pr.status === 200 && isHtml(pr.headers.get('content-type') ?? '', pr.text)) {
        const p = parsePage(pr.text, pricing.href, {
          status: 200,
          ms: pr.ms,
          xRobots: '',
          contentType: '',
          finalUrl: pr.url || pricing.href,
          depth: 1,
        });
        facts.push(p);
        priceSeen = priceOn(p, 'pricing')?.text || priceSeen;
      }
    }
    const linksAll = page.links.filter((l) => l.internal);
    const written = new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').exec(
      `${page.title} ${page.h1.join(' ')} ${page.text.slice(0, 2000)}`,
    )?.[0];
    const rival: Rival = {
      name: c.from === 'you' ? c.name : (known?.name ?? written ?? c.name),
      url: res.url || url,
      from: c.from,
      ...(c.yourPage ? { yourPage: c.yourPage } : {}),
      reached: true,
      title: page.title,
      h1: page.h1[0] ?? '',
      description: page.description,
      hasPricing: Boolean(pricing) || priceSeen !== '',
      priceSeen,
      comparePages: linksAll
        .filter((l) => /\/(vs|compare|alternatives?)(\/|-|$)/i.test(l.href))
        .map((l) => new URL(l.href).pathname)
        .slice(0, 8),
      words: page.words,
      proof: /\b(customers?|testimonials?|trusted by|reviews?|rated|★|loved by)\b/i.test(page.text),
    };
    return { rival, facts };
  }
  return null;
}

export interface RivalOptions {
  context: SiteContext;
  brand: string;
  host: string;
  category: string;
  pages: PageFacts[];
  suggest: Suggester | null;
  search: Searcher | null;
  fetcher: Fetcher;
  keywords?: Keyword[];
  max?: number;
}

export function namesFromYourLinks(
  pages: PageFacts[],
  brandC: string,
): Array<{ name: string; page: string; joined: string }> {
  const names = new Map<string, { name: string; page: string; joined: string }>();
  const seen = (href: string) => {
    try {
      const u = new URL(href);
      const path = u.pathname.toLowerCase();
      const m =
        /\/(?:vs|versus|compare|alternatives?)\/([a-z0-9-]{2,30})\/?$/.exec(path) ??
        /\/([a-z0-9]{2,20}(?:-[a-z0-9]{2,12})?)-(?:vs|alternative|alternatives)\/?$/.exec(path) ??
        /\/[a-z0-9]+-vs-([a-z0-9]{2,20})\/?$/.exec(path);
      const sides = /([a-z0-9-]+)-vs-([a-z0-9-]+)\/?$/.exec(path)?.slice(1).map(compactName);
      if (sides && !sides.some((x) => x.includes(brandC) || (x.length > 2 && brandC.includes(x)))) return;
      let raw = m?.[1];
      const slug = raw ?? '';
      if (raw && /^[a-z0-9]+-[a-z0-9]+$/.test(raw) && !raw.includes('-vs-')) {
        const [first, second] = raw.split('-') as [string, string];
        raw = /^(app|apps|software|tool|tools|online|desktop|pro|plus|cloud|ai)$/.test(second)
          ? first
          : GENERIC.test(first) || GENERIC.test(second)
            ? undefined
            : raw;
      }
      if (raw?.includes('-vs-'))
        raw = raw.split('-vs-').find((x) => x && !compactName(x).includes(brandC) && !brandC.includes(compactName(x)));
      if (raw && !compactName(raw).includes(brandC) && !/^(index|all|page)$/.test(raw) && !GENERIC.test(raw)) {
        const name = raw.replace(/-/g, ' ');
        if (!names.has(compactName(name)))
          names.set(compactName(name), {
            name,
            page: `${u.origin}${u.pathname}`,
            joined: compactName(slug.includes('-vs-') ? raw : slug),
          });
      }
    } catch {}
  };
  for (const p of pages) seen(p.url);
  for (const p of pages) for (const l of p.links) if (l.internal) seen(l.href);
  return [...names.values()].slice(0, 10);
}

export async function rivalsReport(o: RivalOptions): Promise<RivalsReport> {
  const brandC = compactName(o.brand);
  const categoryWords = new Set(words(o.category).filter((w) => !STOP.has(w)));
  const given: Candidate[] = (o.context.rivals ?? []).map((r) =>
    typeof r === 'string'
      ? /^https?:|\./.test(r)
        ? {
            name: r.replace(/^https?:\/\/(www\.)?/, '').split(/[./]/)[0]!,
            url: r.startsWith('http') ? r : `https://${r}`,
            from: 'you' as const,
          }
        : { name: r, from: 'you' as const }
      : { name: r.name, url: r.url, from: 'you' as const },
  );

  const namesCount = new Map<string, number>();
  const siteNamed = namesFromYourLinks(o.pages, brandC);
  const siteNames = siteNamed.map((s) => s.name);
  const siteVocab = new Set(
    words(
      o.pages
        .map((p) => `${p.title} ${p.description} ${p.h1.join(' ')} ${p.headings.map((h) => h.text).join(' ')}`)
        .join(' '),
    ),
  );
  if (o.category) {
    const cat = words(o.category).join('\\s+');
    const re = new RegExp(`\\b([\\p{L}\\p{N}.-]{3,20})\\s+${cat}s?\\b`, 'u');
    for (const k of o.keywords ?? []) {
      const name = re.exec(k.text)?.[1];
      if (name && !STOP.has(name) && !GENERIC.test(name) && !siteVocab.has(name) && !compactName(name).includes(brandC))
        namesCount.set(name, (namesCount.get(name) ?? 0) + 1);
    }
  }
  if (o.suggest) {
    const shapes = [
      `${o.brand} vs`,
      `${o.brand} alternative`,
      ...(o.category ? [`${o.category} alternative`, `${o.category} vs`, `alternative to ${o.category}`] : []),
    ];
    for (const q of shapes) {
      const got = (await o.suggest(q.toLowerCase(), 'google')) ?? [];
      for (const s of got)
        for (const n of nameFromSuggestion(s, brandC, categoryWords)) namesCount.set(n, (namesCount.get(n) ?? 0) + 1);
    }
  }
  const namesSeen = [
    ...new Set([...siteNames, ...[...namesCount.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)]),
  ].slice(0, 14);

  const candidates: Candidate[] = [...given];
  const haveName = new Set(candidates.map((c) => compactName(c.name)));
  const byUrl = new Map(o.pages.map((p) => [p.url.replace(/\/$/, ''), p]));
  const named = await pool(
    siteNamed.filter((s) => !haveName.has(compactName(s.name))).slice(0, 8),
    3,
    async (s): Promise<Candidate> => {
      let page = byUrl.get(s.page.replace(/\/$/, ''));
      if (!page) {
        const res = await o.fetcher(s.page, { timeoutMs: 8000, maxBytes: 1_000_000 });
        if (res.status === 200 && isHtml(res.headers.get('content-type') ?? '', res.text))
          page = parsePage(res.text, s.page, {
            status: 200,
            ms: res.ms,
            xRobots: '',
            contentType: res.headers.get('content-type') ?? '',
            finalUrl: res.url || s.page,
            depth: 1,
          });
      }
      const home = homeFromYourPage(page, s.name);
      const pattern = s.name
        .split(' ')
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[\\s-]?');
      const written = page
        ? new RegExp(`\\b${pattern}\\b`, 'i').exec(`${page.title} ${page.h1.join(' ')}`)?.[0]
        : undefined;
      const about = new Set(
        words(
          page
            ? `${page.title} ${page.description} ${page.h1.join(' ')} ${page.text.slice(0, 8000)}`
            : [...siteVocab].join(' '),
        ),
      );
      return {
        name: written ?? titleName(s.name),
        from: 'site',
        yourPage: new URL(s.page).pathname,
        joined: s.joined,
        about,
        ...(home ? { url: home, linked: true } : {}),
      };
    },
  );
  for (const c of named) {
    if (haveName.has(compactName(c.name))) continue;
    haveName.add(compactName(c.name));
    candidates.push(c);
  }
  if (o.search && o.category) {
    for (const q of [`best ${o.category}`, `${o.category} alternatives`]) {
      const results = (await o.search(q)) ?? [];
      for (const r of results) {
        try {
          const h = new URL(r.url).hostname.replace(/^www\./, '');
          const name = h.split('.')[0]!;
          if (NOT_A_RIVAL.test(h) || compactName(name).includes(brandC) || haveName.has(compactName(name))) continue;
          if (/\b(best|top \d|\d+ best|alternatives)\b/i.test(r.title)) continue;
          haveName.add(compactName(name));
          candidates.push({ name, url: `https://${h}/`, from: 'search' });
        } catch {}
      }
    }
  }
  for (const n of namesSeen) {
    if (haveName.has(compactName(n))) continue;
    haveName.add(compactName(n));
    candidates.push({ name: n, from: 'suggest' });
  }

  const max = Math.min(10, Math.max(o.max ?? 5, named.length));
  const opened = await pool(candidates.slice(0, max + 6), 6, (c) => openRival(c, o.fetcher, categoryWords));
  const rivals: Rival[] = [];
  const voc: Array<{ headline: Map<string, number>; all: Set<string> }> = [];
  const hostBare = o.host.replace(/^www\./, '');
  for (const r of opened) {
    if (!r || rivals.length >= max) continue;
    try {
      if (new URL(r.rival.url).hostname.replace(/^www\./, '') === hostBare) continue;
    } catch {
      continue;
    }
    rivals.push(r.rival);
    voc.push({ headline: headlineWords(r.facts), all: allWords(r.facts) });
  }
  for (const c of given) {
    if (!rivals.some((r) => compactName(r.name) === compactName(c.name)))
      rivals.push({
        name: c.name,
        url: c.url ?? '',
        from: 'you',
        reached: false,
        title: '',
        h1: '',
        description: '',
        hasPricing: false,
        priceSeen: '',
        comparePages: [],
        words: 0,
        proof: false,
      });
  }
  for (const c of named) {
    if (rivals.length >= 12 || rivals.some((r) => compactName(r.name) === compactName(c.name))) continue;
    rivals.push({
      name: c.name,
      url: c.url ?? '',
      from: 'site',
      ...(c.yourPage ? { yourPage: c.yourPage } : {}),
      reached: false,
      title: '',
      h1: '',
      description: '',
      hasPricing: false,
      priceSeen: '',
      comparePages: [],
      words: 0,
      proof: false,
    });
  }

  const rivalNames = [
    ...new Set([...rivals.map((r) => r.name), ...namesSeen, ...candidates.map((c) => c.name)].map(compactName)),
  ];
  const said = o.pages.filter((p) => !NOT_POSITIONING_PAGE.test(pathOf(p.url)));
  const mine = headlineWords(said.length ? said : o.pages);
  const mineAll = allWords(o.pages);
  const clean = (t: string) => {
    const w = t.split(' ');
    if (compactName(t).includes(brandC)) return false;
    if (rivalNames.some((n) => n.length >= 3 && compactName(t).includes(n))) return false;
    if (/\d/.test(t)) return false;
    if (/\b(something|went|wrong|unavailable|error|loading|cookie|cookies|sign|menu|every|right|page)\b/.test(t))
      return false;
    if (w.length !== 2 || !w.every((x) => x.length >= 3 && !STOP.has(x))) return false;
    return !FRAGMENT_START.test(w[0]!) && !FRAGMENT_END.test(w[1]!) && !(DOING.test(w[0]!) && /ing$/.test(w[1]!));
  };
  const reachable = voc.length;
  const onlyYou: string[] = [];
  const everyoneSays: string[] = [];
  const theyAllSay: string[] = [];
  if (reachable) {
    const need = Math.max(1, Math.ceil(reachable * 0.6));
    for (const [t, n] of [...mine.entries()].sort((a, b) => b[1] - a[1])) {
      if (!clean(t)) continue;
      const seen = voc.filter((v) => v.all.has(t)).length;
      if (seen === 0 && n >= 1 && onlyYou.length < 10) onlyYou.push(t);
      else if (seen >= need && voc.filter((v) => v.headline.has(t)).length >= need && everyoneSays.length < 10)
        everyoneSays.push(t);
    }
    if (reachable >= 2) {
      const counted = new Map<string, number>();
      for (const v of voc) for (const t of v.headline.keys()) counted.set(t, (counted.get(t) ?? 0) + 1);
      for (const [t, n] of [...counted.entries()].sort((a, b) => b[1] - a[1])) {
        if (n < need || mineAll.has(t) || !clean(t) || theyAllSay.length >= 10) continue;
        theyAllSay.push(t);
      }
    }
  }

  const audience = o.context.audience
    ?.trim()
    .replace(/^for\s+/i, '')
    .replace(/[.\s]+$/, '');
  const unique = o.context.unique?.[0]?.trim().replace(/[.\s]+$/, '');
  const unlike = rivals.find((r) => r.reached)?.name;
  const positioning = o.category
    ? [
        `For ${audience || '[who it is for]'}, ${o.brand} is the ${o.category} ${unique ? thatOrWith(unique) : 'that [does the one thing only you do]'}.`,
        unlike ? `Unlike ${unlike}, it [the difference that matters to them].` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : '';

  return { version: RIVALS_VERSION, rivals, namesSeen, onlyYou, theyAllSay, everyoneSays, positioning };
}
