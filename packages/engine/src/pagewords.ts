import { KEEP_RULES, OUTSIDE_WORDS, SOURCED } from './rules';
import type { IndexState } from './traffic';

export type PageStage =
  | 'working'
  | 'leaving'
  | 'unclicked'
  | 'close'
  | 'rare'
  | 'far'
  | 'unshown'
  | 'unlisted'
  | 'hidden'
  | 'unknown';

export interface PageSignals {
  page: string;
  fromSearch: number;
  leftFast: number;
  sales: number;
  fromAi: number;
}

export interface PageReads {
  page: string;
  reads: number;
  readers: string[];
}

export interface PagePlan {
  page: string;
  title: string;
  stage: PageStage;
  why: string;
  next: string;
  who: 'ai' | 'you' | 'both' | 'none';
  tool: string | null;
  search: { query: string; position: number; impressions: number; clicks: number; titleSaysIt: boolean | null } | null;
  searches: number;
  google: IndexState | null;
  position: number | null;
  impressions: number;
  clicks: number;
  fromSearch: number;
  leftFast: number;
  sales: number;
  fromAi: number;
  aiReads: number | null;
  aiReaders: string[];
  linksIn: number | null;
  menuIn: number | null;
  linkFrom: string[];
  brings: boolean;
  droppingOut: boolean;
  rival: string | null;
  words: number | null;
  score: number;
}

export interface PagesPlan {
  total: number;
  bringing: number;
  stages: Array<{ id: PageStage; label: string; note: string; count: number }>;
  pages: PagePlan[];
  unlinked: Array<{ page: string; from: string[]; menu: number | null }>;
  headline: string;
  blind: string[];
}

export const PAGE_STAGES: Array<{ id: PageStage; label: string; note: string }> = [
  { id: 'working', label: 'Working', note: 'It brings people from search.' },
  { id: 'leaving', label: 'People leave at once', note: 'They arrive from a search and go within seconds.' },
  { id: 'unclicked', label: 'Seen, not clicked', note: 'On page one, and nobody chooses it.' },
  { id: 'close', label: 'Close', note: 'On page two: one push from being seen.' },
  { id: 'rare', label: 'Rarely searched', note: 'Near the top, for a search few people type.' },
  { id: 'far', label: 'Too far down', note: 'Shown, beyond page two.' },
  { id: 'unshown', label: 'Hardly shown', note: 'Google shows it to nobody, or to a handful of people.' },
  { id: 'unlisted', label: 'Not listed', note: "Google hasn't opened it, or read it and left it out." },
  { id: 'hidden', label: 'Hidden', note: 'The page asks not to be listed, or names another page as the real one.' },
  {
    id: 'unknown',
    label: "Can't tell yet",
    note: 'No numbers from Google for it. What we measured ourselves is said.',
  },
];

export const stageLabel = (stage: PageStage): string => PAGE_STAGES.find((s) => s.id === stage)?.label ?? stage;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function sayable(text: string, max = 80): string {
  let out = '';
  for (const ch of text) out += /[\p{L}\p{N}.,'+-]/u.test(ch) ? ch : ' ';
  const words = out
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-\s]+/, '');
  return [...words].slice(0, max).join('').trim();
}

export function pageArg(page: string): string {
  let out = '';
  for (const ch of page.slice(0, 400)) {
    if (/[\p{L}\p{N}/_.~%+:@-]/u.test(ch)) {
      out += ch;
      continue;
    }
    const code = ch.codePointAt(0)!;
    if (code < 0x80) out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    else {
      try {
        out += encodeURIComponent(ch);
      } catch {}
    }
  }
  return out.startsWith('/') ? out : `/${out}`;
}

export function plainPage(page: string): string {
  try {
    return decodeURIComponent(page);
  } catch {
    return page;
  }
}

export function samePage(a: string, b: string): boolean {
  const plain = (p: string) => {
    let x = plainPage(p.split(/[?#]/)[0] ?? '');
    if (!x.startsWith('/')) x = `/${x}`;
    if (x.length > 1) x = x.replace(/\/+$/, '') || '/';
    return x.toLowerCase();
  };
  return plain(a) === plain(b);
}

export function aiLine(p: Pick<PagePlan, 'aiReads' | 'aiReaders' | 'fromAi'>): string | null {
  const visits = p.fromAi ? `${plural(p.fromAi, 'visit')} came from AI answers in 28 days` : '';
  if (p.aiReads === null) return visits ? `${visits}.` : null;
  if (!p.aiReads)
    return visits
      ? `No AI was seen reading this page in 30 days, though ${visits}.`
      : 'No AI was seen reading this page in 30 days.';
  return `Read ${plural(p.aiReads, 'time')} by ${p.aiReaders.length ? p.aiReaders.join(', ') : 'AI'} in 30 days${visits ? `, and ${visits}` : ''}.`;
}

type Said = Pick<PagePlan, 'page' | 'why' | 'next' | 'tool' | 'stage' | 'who'>;

const writes = (p: Pick<PagePlan, 'stage'>) => p.stage !== 'hidden' && p.stage !== 'unlisted';
const ASK_FIRST = 'A page that is hidden may be hidden on purpose: ask me before you change it.';
const AFTER = 'RankTape reads the page again and shows what moved.';

export function handoverRules(pages: Array<Pick<PagePlan, 'stage'>>): string {
  return [
    KEEP_RULES,
    pages.some(writes) ? SOURCED : '',
    pages.some((p) => p.stage === 'hidden') ? ASK_FIRST : '',
    OUTSIDE_WORDS,
  ]
    .filter(Boolean)
    .join(' ');
}

export const afterLive = (many = false): string =>
  `After ${many ? 'they are' : 'it is'} live, run \`ranktape deploy --message "<what changed>"\`. ${many ? AFTER.replace('the page', 'the pages') : AFTER}`;

export function pagePrompt(domain: string, p: Said): string {
  const at = pageArg(p.page);
  return [
    `On ${domain}, the page ${p.page}: ${p.why}`,
    p.next,
    `Start with \`ranktape grow page ${at}\`: it prints everything measured about this page.${p.tool ? ` Then \`ranktape ${p.tool}\`.` : ''}`,
    handoverRules([p]),
    afterLive(),
  ].join('\n\n');
}

export function pagesPrompt(
  domain: string,
  pages: Said[],
  opts: { max?: number; lead?: (n: number) => string } = {},
): string {
  const todo = pages.filter((p) => p.who !== 'none');
  const list = todo.slice(0, opts.max ?? 25);
  const n = list.length;
  const lead = opts.lead
    ? opts.lead(n)
    : n === 1
      ? 'this page has something measured to fix'
      : `these ${n} pages each have something measured to fix`;
  return [
    `On ${domain}, ${lead}${todo.length > n ? ` (the first ${n} of ${todo.length}, most to win first)` : ''}:`,
    list.map((p) => `- ${p.page}: ${p.why} ${p.next}`).join('\n'),
    n === 1
      ? `Start with \`ranktape grow page ${pageArg(list[0]!.page)}\`: it prints everything measured about this page and the command that gives the facts for the change.`
      : 'Work through them one at a time, the first one first. For each, run `ranktape grow page <page>`: it prints everything measured about that page and the command that gives the facts for the change.',
    handoverRules(list),
    afterLive(n !== 1),
  ].join('\n\n');
}

export function stagePrompt(domain: string, stage: PageStage, pages: PagePlan[], max = 25): string {
  const s = PAGE_STAGES.find((x) => x.id === stage)!;
  const what = `“${s.label}” (${s.note.replace(/\.$/, '')})`;
  return pagesPrompt(
    domain,
    pages.filter((p) => p.stage === stage),
    { max, lead: (n) => (n === 1 ? `this page stands at ${what}` : `these ${n} pages stand at ${what}`) },
  );
}
