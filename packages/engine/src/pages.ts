import { oneLine } from './sources';
import {
  isBrandSearch,
  pathOf,
  saysIt,
  shortDate,
  type Fight,
  type IndexRow,
  type LinkTip,
  type PageCheck,
  type SearchData,
  type SearchRow,
} from './traffic';
import {
  PAGE_STAGES,
  pageArg,
  plainPage,
  sayable,
  type PagePlan,
  type PageReads,
  type PageSignals,
  type PageStage,
  type PagesPlan,
} from './pagewords';

export * from './pagewords';

export function pageNamer(known: Iterable<string>): (page: string) => string {
  const byPlain = new Map<string, string>();
  for (const k of known) {
    const plain = plainPage(k);
    if (!byPlain.has(plain)) byPlain.set(plain, k);
  }
  return (page) => {
    const plain = plainPage(pathOf(page));
    const hit = byPlain.get(plain);
    if (hit) return hit;
    let out: string;
    try {
      out = encodeURI(plain);
    } catch {
      out = encodeURI(plain.replace(/[^\x20-\x7e]/g, ''));
    }
    return pathOf(out.replace(/\?/g, '%3F').replace(/#/g, '%23'));
  };
}

export function nameSignals(rows: PageSignals[], nameOf: (page: string) => string): PageSignals[] {
  const by = new Map<string, PageSignals>();
  for (const r of rows) {
    const page = nameOf(r.page);
    const had = by.get(page);
    by.set(
      page,
      had
        ? {
            page,
            fromSearch: had.fromSearch + r.fromSearch,
            leftFast: had.leftFast + r.leftFast,
            sales: had.sales + r.sales,
            fromAi: had.fromAi + r.fromAi,
          }
        : { ...r, page },
    );
  }
  return [...by.values()];
}

export function nameReads(rows: PageReads[], nameOf: (page: string) => string): PageReads[] {
  const by = new Map<string, PageReads>();
  for (const r of rows) {
    const page = nameOf(r.page);
    const had = by.get(page);
    by.set(
      page,
      had
        ? {
            page,
            reads: had.reads + r.reads,
            readers: [...new Set([...had.readers, ...r.readers])].sort((a, b) => a.localeCompare(b)).slice(0, 6),
          }
        : { ...r, page },
    );
  }
  return [...by.values()];
}

export interface PagesInput {
  domain: string;
  search: SearchData | null;
  index: IndexRow[];
  checks: PageCheck[];
  signals: PageSignals[] | null;
  reads: { rows: PageReads[]; complete: boolean } | null;
  names: string[];
  fights: Fight[];
  links: LinkTip[];
  skip?: (page: string) => boolean;
  partial?: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const place = (p: number) => String(Math.max(1, Math.round(p)));
const quote = (q: string) => `“${oneLine(q.replace(/[“”"`]/g, "'"), 80)}”`;
const briefFor = (query: string, page: string): string | null =>
  sayable(query) ? `grow brief "${sayable(query)}" --page ${pageArg(page)}` : null;
const keywordsFor = (words: string): string | null => (sayable(words) ? `grow keywords "${sayable(words)}"` : null);
const log = (n: number) => Math.log2(1 + Math.max(0, n));

const THIN = 200;
const ENOUGH_SHOWN = 15;
const ENOUGH_VISITS = 5;
const FEW_SHOWN = 10;
const FULL_LIST = 1000;

function windowDays(search: SearchData | null): number | null {
  const w = search?.now;
  if (!w) return null;
  const days = Math.round((Date.parse(`${w.to}T00:00:00Z`) - Date.parse(`${w.from}T00:00:00Z`)) / 86_400_000) + 1;
  return Number.isFinite(days) && days >= 1 && days <= 120 ? days : null;
}

interface Facts {
  page: string;
  check: PageCheck | undefined;
  index: IndexRow | undefined;
  now: { impressions: number; clicks: number; position: number } | undefined;
  list: SearchRow[];
  main: SearchRow | null;
  nameOnly: boolean;
  signals: PageSignals | undefined;
  seen: boolean;
  linksIn: number | null;
  menuIn: number | null;
  linkFrom: string[];
  twin: string | null;
  twins: number;
  aside: boolean;
  shellPage: boolean;
  nameShown: number;
  anySitemap: boolean;
  rival: string | null;
  tip: LinkTip | undefined;
  pageNumbers: boolean;
  cut: boolean;
  hasSearch: boolean;
  days: number | null;
  was: { position: number; from: string; to: string } | null;
}

type Verdict = Pick<PagePlan, 'stage' | 'why' | 'next' | 'who' | 'tool' | 'score'> & {
  droppingOut?: boolean;
  fix?: boolean;
};

const KEEP: Pick<Verdict, 'next' | 'who' | 'tool' | 'score'> = {
  next: 'Keep it as it is. RankTape tells you if it starts to drop.',
  who: 'none',
  tool: null,
  score: 0,
};

function noLinks(f: Facts): string {
  if (f.linksIn !== 0 || f.aside) return '';
  if (f.menuIn === null) return ' No page of yours links to it in its text.';
  return f.menuIn > 0
    ? ' Only your menu or footer links to it, never the text of a page.'
    : ' No page of yours links to it at all.';
}

const fromWhere = (f: Facts): string => (f.linkFrom.length ? f.linkFrom.join(' and ') : 'a page that fits');
const PICK_SEARCH = 'Pick the one search it should answer, and write the page for that search.';
const pickSearch = (f: Facts): string =>
  f.linksIn === 0
    ? `Link to it from ${fromWhere(f)}, in the text. Then pick the one search it should answer, and write the page for that search.`
    : PICK_SEARCH;

function saysNo(f: Facts): Verdict | null {
  const { check: c, index: i } = f;
  if (c?.hidden) {
    const shown =
      Math.max(
        f.now?.impressions ?? 0,
        f.list.reduce((a, q) => a + q.impressions, 0),
      ) +
      (f.signals?.fromSearch ?? 0) * 10;
    const live = shown > 0;
    return {
      stage: 'hidden',
      why: `The page itself tells search engines not to list it.${live ? ' It is still being found for now, and will drop out.' : ''}${c.inSitemap ? ' Your sitemap still lists it, so the two disagree.' : ''}`,
      next: 'If that is on purpose, leave it. If not, take the “noindex” off the page.',
      who: 'you',
      tool: null,
      score: live ? 34 + log(shown) * 3 : c.inSitemap ? 5 : 1,
      droppingOut: live,
    };
  }
  if (c?.canonicalTo) {
    return {
      stage: 'hidden',
      why: `It names ${c.canonicalTo} as the real page, so Google lists that one instead.`,
      next: 'If this page should be found by itself, make its canonical address its own.',
      who: 'you',
      tool: null,
      score: 4,
    };
  }
  if (f.now?.impressions || f.list.length) return null;
  if (i?.state === 'hidden') {
    return {
      stage: 'hidden',
      why: `Google keeps it out${i.detail ? `: ${quote(i.detail)}` : ''}.`,
      next: 'Open the page in Search Console to see what blocks it, then remove the block.',
      who: 'both',
      tool: null,
      score: 5,
    };
  }
  if (i?.state === 'moved') {
    return {
      stage: 'hidden',
      why: `Google treats it as a copy of another page${i.detail ? `: ${quote(i.detail)}` : ''}.`,
      next: 'If it should be found by itself, give it its own words and its own canonical address. If not, leave it.',
      who: 'you',
      tool: null,
      score: 2,
    };
  }
  return null;
}

function fromGoogle(f: Facts): Verdict {
  const { page, check: c, index: i, now: n, main } = f;
  const lately = f.days ? `in the last ${f.days} days` : 'lately';
  const orphan = noLinks(f);
  const thin = c && c.words > 0 && c.words < THIN && !f.aside ? ` It has ${plural(c.words, 'word')}.` : '';
  const about = keywordsFor(topic(c, page));

  if (main) {
    const brief = briefFor(main.query, page);
    const q = quote(main.query);
    const title = c?.title && !saysIt(main.query, c.title) ? " Its title doesn't say that search." : '';
    const rival = f.rival ? ` Your page ${f.rival} is shown for the same search.` : '';
    const shown = f.list.reduce((a, x) => a + x.impressions, 0);
    const all =
      f.list.length > 1 && shown >= main.impressions * 1.5
        ? `, and ${shown.toLocaleString('en-US')} times in all for ${f.list.length} searches`
        : '';
    const near =
      main.position > 10 ? f.list.find((x) => x !== main && x.position <= 10 && x.impressions >= 5) : undefined;
    const nearby = near ? ` It is already at place ${place(near.position)} for ${quote(near.query)}.` : '';
    const beyond = Math.max(shown, (n?.impressions ?? 0) - f.nameShown);
    if (main.position > 10 && beyond < FEW_SHOWN && !f.list.some((x) => x.clicks > 0)) {
      const what = f.list.length > 1 ? `for ${f.list.length} searches` : `for ${q}`;
      return {
        stage: 'unshown',
        why: `Shown only ${plural(shown, 'time')} ${what}, around place ${place(main.position)}: too few to say where it stands.${orphan}${thin}`,
        next: pickSearch(f),
        who: 'ai',
        tool: keywordsFor(main.query),
        score: 6 + (f.linksIn === 0 ? 2 : 0),
      };
    }
    if (main.position > 20)
      return {
        stage: 'far',
        why: `Shown ${plural(main.impressions, 'time')} for ${q}, at place ${place(main.position)}${all}.${title}${rival}${nearby}`,
        next: 'Too far down to be seen. Make it the best answer for that search.',
        who: 'ai',
        tool: brief,
        score: 10 + log(Math.max(main.impressions, shown)),
      };
    if (main.position > 10)
      return {
        stage: 'close',
        why: `On page two for ${q}: place ${place(main.position)}, shown ${plural(main.impressions, 'time')}${all}.${title}${rival}${nearby}`,
        next: 'Say the search in the title and the first lines, and cover what the top pages cover.',
        who: 'ai',
        tool: brief,
        score: 24 + log(Math.max(main.impressions, shown)) * 2.5,
      };
    if (main.clicks === 0 && main.impressions >= ENOUGH_SHOWN) {
      const noDescription = c?.description === 0 ? ' It has no description for Google to show under the title.' : '';
      return {
        stage: 'unclicked',
        why: `Shown ${plural(main.impressions, 'time')} on page one for ${q}, and nobody clicked.${noDescription}`,
        next: 'Rewrite the title and the description so the person searching wants to click. Say plainly what they get.',
        who: 'ai',
        tool: brief,
        score: 30 + log(main.impressions) * 3,
      };
    }
    const clicks = f.list.reduce((a, x) => a + x.clicks, 0);
    if (clicks > 0)
      return {
        stage: 'working',
        why: `${plural(clicks, 'click')} from Google by people who didn't type your name.`,
        ...KEEP,
      };
    return {
      stage: 'rare',
      why: `Near the top for ${q}, but shown only ${plural(main.impressions, 'time')}.`,
      next: 'Few people type that. Aim the page at a search more people use.',
      who: 'ai',
      tool: keywordsFor(main.query),
      score: 8,
    };
  }

  if (n && n.impressions > 0) {
    if (f.nameOnly) {
      const next = 'For a stranger to find it, it needs a search that is not your name.';
      const only = 'Every search we have for it is your name.';
      if (n.clicks > 0)
        return {
          stage: 'working',
          why: `${plural(n.clicks, 'click')} from Google ${lately}. ${only}`,
          next,
          who: 'ai',
          tool: about,
          score: 8,
        };
      return {
        stage: 'rare',
        why: `Shown ${plural(n.impressions, 'time')} ${lately}. ${only}`,
        next,
        who: 'ai',
        tool: about,
        score: 8,
      };
    }
    const find = 'Find the search it is shown for, and make the page answer it.';
    if (n.position > 10 && n.impressions < FEW_SHOWN && !n.clicks) {
      return {
        stage: 'unshown',
        why: `Shown only ${plural(n.impressions, 'time')} ${lately}, around place ${place(n.position)}: too few to say where it stands.${orphan}${thin}`,
        next: pickSearch(f),
        who: 'ai',
        tool: about,
        score: 6 + (f.linksIn === 0 ? 2 : 0),
      };
    }
    if (n.position > 20)
      return {
        stage: 'far',
        why: `Shown ${plural(n.impressions, 'time')} ${lately}, at place ${place(n.position)} on average.`,
        next: `Too far down to be seen. ${find}`,
        who: 'ai',
        tool: about,
        score: 10 + log(n.impressions),
      };
    if (n.position > 10)
      return {
        stage: 'close',
        why: `On page two on average: place ${place(n.position)}, shown ${plural(n.impressions, 'time')} ${lately}.`,
        next: find,
        who: 'ai',
        tool: about,
        score: 24 + log(n.impressions) * 2.5,
      };
    if (n.clicks > 0) return { stage: 'working', why: `${plural(n.clicks, 'click')} from Google ${lately}.`, ...KEEP };
    if (n.impressions >= ENOUGH_SHOWN)
      return {
        stage: 'unclicked',
        why: `Shown ${plural(n.impressions, 'time')} on page one ${lately}, and nobody clicked.${c?.description === 0 ? ' It has no description for Google to show under the title.' : ''}`,
        next: 'Rewrite the title and the description so the person searching wants to click. Say plainly what they get.',
        who: 'ai',
        tool: about,
        score: 30 + log(n.impressions) * 3,
      };
    return {
      stage: 'rare',
      why: `Near the top, but shown only ${plural(n.impressions, 'time')} ${lately}.`,
      next: 'Few people search for it. Aim the page at a search more people use.',
      who: 'ai',
      tool: about,
      score: 8,
    };
  }

  if (i?.state === 'waiting' || i?.state === 'unknown') {
    const from = (f.tip?.from ?? []).slice(0, 2).map((x) => x.page);
    return {
      stage: 'unlisted',
      why: `${i.state === 'waiting' ? "Google knows the address and hasn't opened the page yet." : "Google doesn't know this page exists."}${orphan}${c && !c.inSitemap ? ' It is not in your sitemap.' : ''}`,
      next: from.length
        ? `Link to it from ${from.join(' and ')}, in the text, with words a reader expects.`
        : 'Link to it from a page Google already reads, and put it in your sitemap.',
      who: 'ai',
      tool: null,
      score: 14 + (f.linksIn === 0 ? 2 : 0),
    };
  }
  if (i?.state === 'passed')
    return {
      stage: 'unlisted',
      why: `Google read this page and chose not to keep it.${thin}${orphan}`,
      next: 'Give it something no other page has: one search, answered fully.',
      who: 'ai',
      tool: about,
      score: 13,
    };

  if (f.pageNumbers && !f.cut) {
    return {
      stage: 'unshown',
      why: `${i?.state === 'listed' ? 'Google keeps this page and' : 'Google'} showed it to nobody ${lately}.${orphan}${thin}`,
      next: pickSearch(f),
      who: 'ai',
      tool: about,
      score: 6 + (f.linksIn === 0 ? 2 : 0),
    };
  }
  const own = ownFacts(f, about);
  if (own.fix || !f.cut) return own;
  return {
    stage: 'unknown',
    why: 'It is not among the pages Google showed most, and the list we read stops there.',
    next: 'Nothing to do yet.',
    who: 'none',
    tool: null,
    score: 0,
  };
}

function ownFacts(f: Facts, about: string | null): Verdict {
  const c = f.check;
  const blind = f.hasSearch
    ? 'We have your searches from Google, but not its numbers for each page.'
    : "We can't see Google's numbers for this page yet.";
  if (!c)
    return {
      stage: 'unknown',
      why: blind,
      next: 'Connect Google, or let your AI send your Search Console numbers.',
      who: 'both',
      tool: 'grow feed --help',
      score: 3,
    };
  const nobody = f.seen && !f.signals?.fromSearch ? 'Nobody arrived on it from a search in 28 days.' : '';
  const say = (...parts: string[]) => parts.filter(Boolean).join(' ');
  if (f.aside) return { stage: 'unknown', why: nobody || blind, next: ASIDE, who: 'none', tool: null, score: 0 };
  if (f.shellPage) {
    const known = Boolean(f.index || f.now || f.list.length || f.nameShown || c.inSitemap);
    return {
      stage: 'unknown',
      why: say(nobody, known ? SHELL_PAGE : '') || blind,
      next: 'Nothing to do on this page yet.',
      who: 'none',
      tool: null,
      score: 0,
    };
  }
  const mend = (why: string, next: string, score: number, tool: string | null = null): Verdict => ({
    stage: 'unknown',
    why: say(nobody, why),
    next,
    who: 'ai',
    tool,
    score,
    fix: true,
  });

  const links = noLinks(f).trim();
  if (links) {
    if (!c.inSitemap) {
      const why =
        f.menuIn === 0
          ? 'No page of yours links to it at all and it is not in your sitemap, so a search engine has no way to find it.'
          : `${links.slice(0, -1)}, and it is not in your sitemap.`;
      return mend(why, `Link to it from ${fromWhere(f)}, in the text, and put it in your sitemap.`, 10);
    }
    return mend(links, `Link to it from ${fromWhere(f)}, in the text, with words a reader expects.`, 9);
  }
  if (!c.title)
    return mend('It has no title.', 'Give it a title that says what the page is, in the words people search with.', 7);
  if (f.twin)
    return mend(
      `It has the same title as ${f.twins > 1 ? `${f.twins} other pages` : f.twin}.`,
      'Give each of them its own title, so a search engine can tell them apart.',
      6,
    );
  if (c.words > 0 && c.words < THIN && !f.signals?.fromSearch)
    return mend(`It has ${plural(c.words, 'word')}.`, 'Give it one search to answer, and answer it fully.', 6, about);
  if (f.anySitemap && !c.inSitemap) return mend('It is not in your sitemap.', 'Put it in your sitemap.', 5);
  if (c.description === 0)
    return mend(
      'It has no description for a search engine to show under the title.',
      'Write a description that says plainly what the page gives.',
      5,
    );

  const has = [
    'a title',
    c.description ? 'a description' : '',
    c.words > 0 ? plural(c.words, 'word') : '',
    f.linksIn ? `links from ${plural(f.linksIn, 'page')} of yours` : '',
  ].filter(Boolean);
  const list = has.length > 1 ? `${has.slice(0, -1).join(', ')} and ${has[has.length - 1]}` : has[0]!;
  return {
    stage: 'unknown',
    why: say(nobody, nobody ? `Nothing we check on the page explains it: it has ${list}.` : `The page has ${list}.`),
    next: 'See how people search for what it is about, and what the pages that rank cover.',
    who: 'ai',
    tool: about,
    score: 3,
  };
}

function slipping(f: Facts, v: Verdict): Verdict {
  const now = f.now?.position;
  if (v.stage !== 'working' || v.who !== 'none' || !f.was || now === undefined || f.nameOnly) return v;
  if (now - f.was.position < 2) return v;
  return {
    ...v,
    why: `${v.why} Its average place was ${place(f.was.position)} from ${shortDate(f.was.from)} to ${shortDate(f.was.to)}, and is ${place(now)} now.`,
    next: 'It is slipping. Look at what changed: the page itself, or the searches it is shown for.',
    who: 'ai',
    tool: f.main ? briefFor(f.main.query, f.page) : keywordsFor(topic(f.check, f.page)),
    score: 18 + log(f.now?.impressions ?? 0) * 2,
  };
}

function judge(f: Facts): Verdict {
  return aside(f, slipping(f, judged(f)));
}

export const ASIDE = 'Nothing to do here. Its address says it is a page for people who already know you.';
const ASIDE_PAGES = new Set(
  'login log-in signin sign-in signup sign-up register join account my-account privacy privacy-policy terms terms-of-service terms-and-conditions tos legal imprint impressum cookies cookie-policy refund-policy refunds contact contact-us support about about-us cart checkout thanks thank-you unsubscribe logout'.split(
    ' ',
  ),
);
export const isAside = (page: string): boolean =>
  ASIDE_PAGES.has(
    (plainPage(page).split('/').filter(Boolean).pop() ?? '').toLowerCase().replace(/\.[a-z0-9]{2,5}$/, ''),
  );

function aside(f: Facts, v: Verdict): Verdict {
  if (!f.aside || f.main || v.stage === 'hidden' || v.stage === 'leaving' || v.who === 'none') return v;
  return { stage: v.stage, why: v.why, next: ASIDE, who: 'none', tool: null, score: 0 };
}

function judged(f: Facts): Verdict {
  const no = saysNo(f);
  if (no) return no;
  const v = f.signals;
  const main = f.main;
  if (v && v.fromSearch >= ENOUGH_VISITS && v.leftFast / v.fromSearch >= 0.6) {
    return {
      stage: 'leaving',
      why: `${plural(v.fromSearch, 'person', 'people')} arrived from a search in 28 days, and ${v.leftFast} left within seconds.`,
      next: main
        ? `They search things like ${quote(main.query)}. Say that at the top of the page, and answer it there.`
        : 'The top of the page does not say what they came for. Find out why they leave, then fix the first screen.',
      who: 'ai',
      tool: `leave ${pageArg(f.page)}`,
      score: 28 + log(v.fromSearch) * 3,
    };
  }
  const g = fromGoogle(f);
  if (!v || v.fromSearch === 0) return g;
  if (g.stage === 'unclicked' || g.stage === 'close' || g.stage === 'far' || g.stage === 'unlisted')
    return { ...g, why: `${g.why} Our script saw ${plural(v.fromSearch, 'visit')} arrive from search in 28 days.` };
  const sold = v.sales ? `, and ${plural(v.sales, 'sale')}` : '';
  if (g.fix)
    return { ...g, stage: 'working', why: `${plural(v.fromSearch, 'visit')} from search in 28 days${sold}. ${g.why}` };
  if (main && main.position > 3.5 && main.impressions >= 20) {
    return {
      stage: 'working',
      why: `${plural(v.fromSearch, 'visit')} from search in 28 days${sold}, from place ${place(main.position)} for ${quote(main.query)}.`,
      next: 'It already brings people from there. Moving it up is the cheapest win you have.',
      who: 'ai',
      tool: briefFor(main.query, f.page),
      score: 12 + log(main.impressions),
    };
  }
  return { stage: 'working', why: `${plural(v.fromSearch, 'visit')} from search in 28 days${sold}.`, ...KEEP };
}

const SMALL = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'for',
  'to',
  'of',
  'in',
  'on',
  'with',
  'that',
  'by',
  'at',
  'from',
  'is',
  'are',
  'your',
  'my',
  'our',
  'it',
  'its',
  'this',
  'vs',
  'how',
  'what',
]);

export function topic(c: Pick<PageCheck, 'h1' | 'title'> | undefined, page: string): string {
  const last = (plainPage(page).split('/').filter(Boolean).pop() ?? '').replace(/\.[a-z0-9]{2,5}$/i, '');
  const slug = last.split(/[-_+\s]+/).filter(Boolean);
  if (
    slug.length >= 2 &&
    slug.length <= 8 &&
    slug.every((w) => /^[\p{L}\p{N}]+$/u.test(w)) &&
    slug.some((w) => /\p{L}{3,}/u.test(w))
  )
    return slug.join(' ').slice(0, 60);
  const text = (c?.h1 || c?.title || last || 'home').replace(/["“”]+/g, ' ');
  const clauses = text
    .split(/[.?!:|·–—]+\s+|[.?!]+$|\s+-\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const clause = clauses.find((x) => x.split(/\s+/).length >= 2) ?? clauses[0] ?? text;
  const words = clause
    .replace(/[-_/,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 6);
  while (words.length > 1 && SMALL.has(words[words.length - 1]!.toLowerCase())) words.pop();
  return words.join(' ').slice(0, 60) || 'home';
}

export const SHELL_PAGE = "It answers the way an address that doesn't exist does, so we can't read what it says.";
export const SHELL_SITE =
  "What your pages say: your site answers with the same page whatever the address, so titles, words and links can't be read from it. A site built as one app often does that until its scripts run.";

export const ONLY_OURS = 'Only our script has seen this address: we have not opened it ourselves.';
export const ONLY_OURS_SAME =
  "Only our script has seen this address, and your site answers the same way for an address that doesn't exist.";
export const OPEN_FIRST = 'Open the address first: it may not be a page of yours.';

function linkSources(read: PageCheck[]): (page: string) => string[] {
  const wordsOf = (page: string): Set<string> =>
    new Set(
      (
        plainPage(page)
          .toLowerCase()
          .match(/[\p{L}\p{N}]{3,}/gu) ?? []
      ).filter((w) => !SMALL.has(w)),
    );
  const open = read.filter((c) => !c.hidden && !c.canonicalTo);
  const words = new Map(open.map((c) => [c.page, wordsOf(c.page)]));
  const carried = new Map<string, number>();
  for (const set of words.values()) for (const w of set) carried.set(w, (carried.get(w) ?? 0) + 1);
  const most = Math.max(2, Math.floor(open.length * 0.2));
  return (page) => {
    const want = words.get(page) ?? wordsOf(page);
    if (!want.size) return [];
    return open
      .filter((c) => c.page !== page && !c.links.includes(page))
      .map((c) => {
        const have = words.get(c.page)!;
        let fit = 0;
        for (const w of want) if (have.has(w) && (carried.get(w) ?? 0) <= most) fit += 1 / (carried.get(w) ?? 1);
        if (fit > 0 && [...have].every((w) => want.has(w))) fit += 1;
        return { page: c.page, fit, size: have.size };
      })
      .filter((x) => x.fit > 0)
      .sort((a, b) => b.fit - a.fit || a.size - b.size || a.page.localeCompare(b.page))
      .slice(0, 2)
      .map((x) => x.page);
  };
}

export function planPages(input: PagesInput): PagesPlan {
  const { search, names } = input;
  const skip = input.skip ?? (() => false);
  const idx = new Map(input.index.map((r) => [pathOf(r.page), r]));
  const nameOf = pageNamer([
    ...input.checks.map((c) => c.page),
    ...idx.keys(),
    ...(search?.now?.pages ?? []).map((p) => pathOf(p.page)),
    ...(search?.queries ?? []).map((q) => pathOf(q.page)),
  ]);
  const sig = new Map(nameSignals(input.signals ?? [], nameOf).map((s) => [s.page, s]));
  const reads = input.reads ? new Map(nameReads(input.reads.rows, nameOf).map((r) => [r.page, r])) : null;
  const allReads = Boolean(input.reads?.complete);
  const now = new Map((search?.now?.pages ?? []).map((p) => [pathOf(p.page), p]));
  const before = new Map((search?.before?.pages ?? []).map((p) => [pathOf(p.page), p]));
  const byPage = new Map(input.checks.map((c) => [c.page, c]));
  const tips = new Map(input.links.map((t) => [t.to, t]));
  const days = windowDays(search);
  const hasSearch = Boolean(search?.now) || Boolean(search?.queries.length);

  const queries = new Map<string, SearchRow[]>();
  const named = new Map<string, number>();
  for (const q of search?.queries ?? []) {
    if (!q.query) continue;
    const p = pathOf(q.page);
    if (isBrandSearch(q.query, names)) {
      named.set(p, (named.get(p) ?? 0) + q.impressions);
      continue;
    }
    const list = queries.get(p) ?? [];
    list.push(q);
    queries.set(p, list);
  }

  const read = input.checks.filter((c) => c.status > 0 && c.status < 400 && !c.movedTo);
  const realPage = (p: string) => idx.has(p) || now.has(p) || queries.has(p) || named.has(p);
  const shell = read.some((c) => c.sameAsMissing && c.page !== '/' && (c.inSitemap || realPage(c.page)));
  const unreadable = (c: PageCheck): boolean => Boolean(c.sameAsMissing) && (shell || c.page !== '/');
  const linksIn = new Map<string, number>();
  for (const c of read)
    for (const to of new Set(c.links)) if (to !== c.page) linksIn.set(to, (linksIn.get(to) ?? 0) + 1);
  const linksKnown = read.length > 0 && !input.partial && !shell;
  const menusRead = linksKnown && read.every((c) => c.menu !== undefined);
  const menuIn = new Map<string, number>();
  for (const c of read)
    for (const to of new Set(c.menu ?? [])) if (to !== c.page) menuIn.set(to, (menuIn.get(to) ?? 0) + 1);
  const sameTitle = new Map<string, string[]>();
  const titleOf = (c: PageCheck) => c.title.trim().toLowerCase();
  for (const c of read)
    if (titleOf(c) && !c.hidden && !c.canonicalTo && !unreadable(c))
      sameTitle.set(titleOf(c), [...(sameTitle.get(titleOf(c)) ?? []), c.page]);
  const anySitemap = read.some((c) => c.inSitemap);
  const linkFrom = linkSources(read.filter((c) => !skip(c.page) && !unreadable(c)));
  const unlinked: PagesPlan['unlinked'] = [];

  const rivals = new Map<string, string>();
  for (const f of input.fights)
    for (const p of f.pages) if (!rivals.has(p)) rivals.set(p, f.pages.find((x) => x !== p) ?? '');

  const known = new Set<string>([...byPage.keys(), ...idx.keys(), ...now.keys(), ...sig.keys(), ...queries.keys()]);
  const pages: PagePlan[] = [];
  for (const page of known) {
    if (skip(page)) continue;
    const c = byPage.get(page);
    if (c && (c.movedTo || c.status >= 400 || c.status === 0)) continue;
    const list = [...(queries.get(page) ?? [])].sort(
      (a, b) => b.impressions - a.impressions || a.position - b.position,
    );
    const main = list[0] ?? null;
    const n = now.get(page);
    const v = sig.get(page);
    const r = reads?.get(page);
    const shellPage = Boolean(c && unreadable(c));
    const check: PageCheck | undefined =
      c && shellPage
        ? {
            ...c,
            title: '',
            h1: '',
            words: 0,
            links: [],
            menu: undefined,
            description: undefined,
            canonicalTo: undefined,
          }
        : c;
    const facts: Facts = {
      page,
      check,
      index: idx.get(page),
      now: n,
      list,
      main,
      nameOnly: !list.length && named.has(page),
      signals: v,
      seen: Boolean(input.signals),
      linksIn: linksKnown ? (linksIn.get(page) ?? 0) : null,
      menuIn: menusRead ? (menuIn.get(page) ?? 0) : null,
      linkFrom: linkFrom(page),
      twin: check && titleOf(check) ? ((sameTitle.get(titleOf(check)) ?? []).find((p) => p !== page) ?? null) : null,
      twins:
        check && titleOf(check)
          ? Math.max(0, (sameTitle.get(titleOf(check)) ?? []).filter((p) => p !== page).length)
          : 0,
      aside: isAside(page),
      shellPage,
      nameShown: named.get(page) ?? 0,
      anySitemap,
      rival: rivals.get(page) || null,
      tip: tips.get(page),
      pageNumbers: Boolean(search?.now),
      cut: (search?.now?.pages.length ?? 0) >= FULL_LIST,
      hasSearch,
      days,
      was: null,
    };
    const b = before.get(page);
    if (search?.before && n && b && n.impressions >= 3 && b.impressions >= 3)
      facts.was = { position: b.position, from: search.before.from, to: search.before.to };
    if (page === '/' && facts.linksIn === 0) facts.linksIn = null;
    const { fix: _fix, ...verdict } = judge(facts);
    if (c && !shellPage && facts.linksIn === 0 && verdict.stage !== 'hidden' && !facts.aside)
      unlinked.push({ page, from: facts.linkFrom, menu: facts.menuIn });
    const strangers = list.reduce((a, q) => a + q.clicks, 0);
    const onlyOurs =
      input.checks.length > 0 &&
      (!c || Boolean(c.sameAsMissing)) &&
      !facts.index &&
      !n &&
      !list.length &&
      !named.has(page) &&
      !c?.inSitemap;
    pages.push({
      page,
      title: c?.title ?? '',
      ...verdict,
      why: onlyOurs ? `${verdict.why} ${c ? ONLY_OURS_SAME : ONLY_OURS}` : verdict.why,
      next: onlyOurs && verdict.who !== 'none' ? `${OPEN_FIRST} ${verdict.next}` : verdict.next,
      droppingOut: Boolean(verdict.droppingOut),
      score: Math.round(verdict.score * 100) / 100,
      search: main
        ? {
            query: main.query,
            position: Math.round(main.position * 10) / 10,
            impressions: main.impressions,
            clicks: main.clicks,
            titleSaysIt: check?.title ? saysIt(main.query, check.title) : null,
          }
        : null,
      searches: list.length,
      google: facts.index?.state ?? null,
      position: n ? Math.round(n.position * 10) / 10 : main ? Math.round(main.position * 10) / 10 : null,
      impressions: n?.impressions ?? list.reduce((a, q) => a + q.impressions, 0),
      clicks: n?.clicks ?? strangers,
      brings: (v?.fromSearch ?? 0) > 0 || strangers > 0 || (n?.clicks ?? 0) > 0,
      fromSearch: v?.fromSearch ?? 0,
      leftFast: v?.leftFast ?? 0,
      sales: v?.sales ?? 0,
      fromAi: v?.fromAi ?? 0,
      aiReads: r ? r.reads : reads && allReads ? 0 : null,
      aiReaders: r?.readers.slice(0, 4) ?? [],
      linksIn: facts.linksIn,
      menuIn: facts.menuIn,
      linkFrom: facts.linksIn === 0 && !facts.aside && !shellPage ? facts.linkFrom : [],
      rival: facts.rival,
      words: c && !shellPage ? c.words : null,
    });
  }
  pages.sort((a, b) => b.score - a.score || b.impressions - a.impressions || a.page.localeCompare(b.page));

  const count = (s: PageStage) => pages.filter((p) => p.stage === s).length;
  const bringing = pages.filter((p) => p.brings).length;
  const total = pages.length;
  const blind: string[] = [];
  if (!hasSearch) blind.push("Google's numbers: without them we only know what our own script saw arrive.");
  else if (!search?.now)
    blind.push("Google's numbers for each page: we have your searches, not how often each page was shown.");
  if (!input.checks.length)
    blind.push("Your pages haven't been opened yet, so titles, word counts and links between pages are unknown.");
  if (shell) blind.push(SHELL_SITE);
  if (!input.index.length && hasSearch)
    blind.push('Whether Google has listed each page: we only know which ones it showed.');
  if (!input.signals)
    blind.push("Our own record of visits couldn't be read just now, so visits from search are missing here.");
  if (!reads) blind.push("Reads by AI: our record of them couldn't be read just now.");
  else if (!allReads)
    blind.push(
      "Reads by AI: your server doesn't report them, so nothing is said about a page with none. `ranktape reads` sets that up.",
    );
  if (input.partial && read.length)
    blind.push(
      `Links between your pages: we opened ${plural(read.length, 'page')}, and the site has more, so a page we found no link to may still have one.`,
    );
  const some = `${plural(bringing, 'page')} of ${total} ${bringing === 1 ? 'brings' : 'bring'} people from search.`;
  const headline = !total
    ? "We haven't found your pages yet."
    : !input.signals
      ? bringing
        ? `At least ${some}`
        : `${plural(total, 'page')}. Which ones bring people can't be told just now.`
      : bringing === total
        ? total === 1
          ? 'Your page brings people from search.'
          : `All ${total} pages bring people from search.`
        : bringing
          ? some
          : `No page of ${total} brings people from search yet.`;
  const order = new Map(pages.map((p, i) => [p.page, i]));
  unlinked.sort((a, b) => (order.get(a.page) ?? 0) - (order.get(b.page) ?? 0));
  return {
    total,
    bringing,
    stages: PAGE_STAGES.map((s) => ({ ...s, count: count(s.id) })).filter((s) => s.count > 0),
    pages,
    unlinked,
    headline,
    blind,
  };
}
