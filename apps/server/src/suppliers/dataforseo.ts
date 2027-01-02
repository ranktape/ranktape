import { serverKey } from '../ops/keys';
import {
  answerKey,
  BALANCE_FLOOR_USD,
  balanceLeft,
  budgetLeft,
  buy,
  freeLeft,
  pooledMany,
  poolMany,
  SpendCapped,
  useBalance,
  type BalanceReading,
  type Bought,
} from '../spend/spend';

const API = 'https://api.dataforseo.com/v3';
const DAY = 86_400_000;
export const PRICE = {
  serpPage: 0.002,
  serpMain: 0.004,
  smallAi: 0.0009,
  serpPageSlow: 0.0006,
  volumeTask: 0.09,
  aiTask: 0.0012,
  aiNow: 0.004,
  labsTask: 0.012,
  labsRow: 0.00012,
} as const;
/**
 * The most an AI task is held at under the caps: the live price, above the standard one; settled at the real
 * cost.
 */
const AI_TASK_MOST = 0.004;

/** Google operators DataForSEO charges five times the price for, each. */
const PRICED_OPERATOR =
  /(?:^|\s)-?(?:site|inurl|intitle|intext|filetype|link|define|id|info|inanchor|allinurl|allintitle|allintext|allinanchor):/gi;
/** How many of them a keyword holds. */
export const operatorsIn = (keyword: string) => keyword.match(PRICED_OPERATOR)?.length ?? 0;
const VOLUME_PER_MINUTE = 12;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let send: Fetch = (url, init) => fetch(url, init);
/** Tests answer for DataForSEO. */
export function useFetch(f: Fetch | null): void {
  send = f ?? ((url, init) => fetch(url, init));
  // A stand-in isn't DataForSEO: what was sent to it doesn't count against their limit of 12 a minute.
  volumeCalls.length = 0;
}

/** A failure DataForSEO reported, with what it charged for it (usually nothing). */
export class SupplierError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly cost: number | null = null,
    /** DataForSEO's own status code for the task, when it gave one */
    readonly code: number | null = null,
  ) {
    super(message);
  }
}

export function dataforseoOn(): boolean {
  return Boolean(serverKey('dataforseo_login') && serverKey('dataforseo_password'));
}

const auth = (login: string, password: string) => `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;

/** Their codes for an account with no money left. */
const NO_MONEY = new Set([40200, 40210]);

interface Envelope<R> {
  status_code?: number;
  status_message?: string;
  cost?: number;
  tasks_error?: number;
  tasks?: Array<{ id?: string; status_code?: number; status_message?: string; cost?: number; result?: R[] | null }>;
}

/**
 * One question to DataForSEO. Only for the files in this folder: everyone else asks through a function with a
 * price.
 */
export async function call<R>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  creds?: { login: string; password: string },
  ms = 30_000,
): Promise<{ result: R[]; cost: number | null; id: string | null }> {
  const login = creds?.login ?? serverKey('dataforseo_login');
  const password = creds?.password ?? serverKey('dataforseo_password');
  if (!login || !password)
    throw new SupplierError('Bought search data is off: set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in .env.', 0);
  const res = await send(`${API}${path}`, {
    method,
    headers: { authorization: auth(login, password), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });
  if (res.status === 401 || res.status === 403)
    throw new SupplierError('DataForSEO refused the login and password.', res.status, 0);
  const j = (await res.json().catch(() => null)) as Envelope<R> | null;
  if (res.status === 402 || NO_MONEY.has(j?.status_code ?? 0)) noteBalance(0);
  if (!res.ok || !j)
    throw new SupplierError(
      `DataForSEO answered ${res.status}${j?.status_message ? `: ${j.status_message}` : ''}`,
      res.status,
      0,
      j?.status_code ?? null,
    );
  const task = j.tasks?.[0];
  const cost = typeof j.cost === 'number' ? j.cost : typeof task?.cost === 'number' ? task.cost : null;
  // A task's own code below 20000 or from 40000 up is an error (their codes run 10000 to 60000; 20000 is
  // "Ok.").
  const code = task?.status_code ?? j.status_code ?? 0;
  if (NO_MONEY.has(code)) noteBalance(0);
  if (code < 20000 || code >= 30000)
    throw new SupplierError(
      `DataForSEO: ${task?.status_message ?? j.status_message ?? 'no answer'} (${code})`,
      res.status,
      cost ?? 0,
      code,
    );
  return { result: task?.result ?? [], cost, id: typeof task?.id === 'string' ? task.id : null };
}

/**
 * The account by its own count: what it holds, and what anybody with this login spent today and since the
 * account began.
 */
export type Account = { balance: number | null } & Pick<BalanceReading, 'today' | 'ever'>;

/**
 * The account: is the login right, how much money is left, and what was spent. Free. Used to check a login
 * before saving it.
 */
async function dataforseoAccount(creds?: { login: string; password: string }): Promise<Account> {
  const { result } = await call<{
    money?: { total?: unknown; balance?: unknown; statistics?: { day?: { value?: unknown; total?: unknown } } };
  }>('GET', '/appendix/user_data', undefined, creds);
  const money = result[0]?.money;
  const number = (raw: unknown): number | null => {
    const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const [balance, paidIn, usd] = [number(money?.balance), number(money?.total), number(money?.statistics?.day?.total)];
  const day = String(money?.statistics?.day?.value ?? '');
  return {
    balance,
    ...(usd !== null && /^\d{4}-\d\d-\d\d$/.test(day) ? { today: { day, usd } } : {}),
    ...(balance !== null && paidIn !== null && paidIn >= balance ? { ever: paidIn - balance } : {}),
  };
}

// the balance

/** The balance is asked for at most this often, per server copy. */
const BALANCE_EVERY_MS = 10 * 60_000;
/** Under this, the AI watch asks each question weekly, so a small balance (or a small budget) lasts. */
const STRETCH_UNDER_USD = 5;

let lastReading: BalanceReading | null = null;
let triedAt = 0;
let reading: Promise<BalanceReading | null> | null = null;

/**
 * What the account holds: the last reading, or a new one when the last try is 10 minutes old. A failed read
 * keeps the last reading, which stays safe to spend against: spend.ts takes off everything held or spent
 * since it was made.
 */
function readBalance(): Promise<BalanceReading | null> {
  // Being read right now: the last reading will do; without one, wait for this one. (The first purchase after
  // a start used to begin the reading and the second, a moment later, was refused for an hour as "couldn't be
  // read".)
  if (reading) return lastReading ? Promise.resolve(lastReading) : reading;
  if (Date.now() - triedAt < BALANCE_EVERY_MS) return Promise.resolve(lastReading);
  triedAt = Date.now();
  reading = dataforseoAccount()
    .then(({ balance, ...spent }) => {
      if (balance === null)
        console.error('[dataforseo] the account answered without a balance; keeping the last reading');
      else lastReading = { balance, at: Date.now(), ...spent };
      return lastReading;
    })
    .catch((e) => {
      console.error('[dataforseo] the balance could not be read; keeping the last reading:', (e as Error).message);
      return lastReading;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** A balance we were just told ("no money" in an answer). null: forget it. */
export function noteBalance(
  balance: number | null,
  at = Date.now(),
  spent: Pick<BalanceReading, 'today' | 'ever'> = {},
): void {
  lastReading = balance === null ? null : { balance, at, ...spent };
  triedAt = balance === null ? 0 : Date.now();
}

/** What is left now: the last reading less everything held or spent since. null: never read. */
async function dollarsLeft(opts: { fresh?: boolean } = {}): Promise<number | null> {
  const r = opts.fresh ? await readBalance() : lastReading;
  return r ? balanceLeft('dataforseo', r) : null;
}

/**
 * The sentence to show when bought data can't buy even one search now, or null. `fresh` asks the account when
 * the last reading is old (a background job); a screen never waits on the network and says nothing until
 * there is a reading.
 */
export async function boughtPaused(opts: { fresh?: boolean } = {}): Promise<string | null> {
  if (!dataforseoOn()) return null;
  const r = opts.fresh ? await readBalance() : lastReading;
  if (!r) return opts.fresh ? new SpendCapped('balance', 0, 'unknown').message : null;
  return (await balanceLeft('dataforseo', r)) - PRICE.serpPage < BALANCE_FLOOR_USD
    ? new SpendCapped('balance', 0, 'out').message
    : null;
}

/** Is the balance low enough to stretch (under $5 left)? No reading yet: no. */
export async function balanceLow(): Promise<boolean> {
  const left = await dollarsLeft();
  return left !== null && left < STRETCH_UNDER_USD;
}

/**
 * Little left to spend, so what repeats by itself goes weekly: under $5 at DataForSEO, or in the testing
 * purse. A workspace that pays has its own share (spend/spend.ts), so for it only the balance counts.
 */
export async function moneyShort(
  whose: { pays: boolean; free: boolean } = { pays: false, free: false },
): Promise<boolean> {
  if (await balanceLow()) return true;
  if (whose.pays) return false;
  return whose.free ? (await freeLeft()) < 1 : (await budgetLeft()) < STRETCH_UNDER_USD;
}

// Every hold for DataForSEO is checked against this from the moment this file is loaded.
useBalance('dataforseo', readBalance);

export interface SerpItem {
  type: string;
  rank: number;
  /** the page. '' when Google hid it, so nobody is ever sent to a wrong one */
  url: string;
  /** its site. '' when Google hid that too */
  domain: string;
  title: string;
  /** the text Google shows under the title, when it shows one */
  description?: string;
  /** Google's own door to a page it hides: a person's browser goes through it, we don't */
  door?: string;
}

/** Google searches for the words as they were typed, and never for others it likes better. */
const AS_TYPED = '&nfpr=1';

/** Google's own door: a link through it doesn't say where it goes. */
const GOOGLE_DOOR = /^https?:\/\/(?:www\.)?google\.[a-z.]{2,8}\/(?:goto|url)\?/i;
/** An address as Google prints it above a title: "https://github.com › AminForou › mcp-gsc". Not "1.2K views". */
const PRINTED_SITE = /^(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+))(?=$|[\s›/:])/iu;
/** Sites Google prints by name instead ("Reddit · r/SEO"), with a count or a date where the address would be. */
const PRINTED_NAME: Record<string, string> = {
  facebook: 'facebook.com',
  instagram: 'instagram.com',
  linkedin: 'linkedin.com',
  medium: 'medium.com',
  pinterest: 'pinterest.com',
  quora: 'quora.com',
  reddit: 'reddit.com',
  tiktok: 'tiktok.com',
  x: 'x.com',
  youtube: 'youtube.com',
};

/**
 * Where a result goes. One that comes back through Google's door keeps its page unknown rather than wrong,
 * and its site is the one Google prints above the title.
 */
function whereTo(i: Record<string, unknown>): { url: string; domain: string } {
  const url = String(i.url ?? '');
  if (!GOOGLE_DOOR.test(url)) return { url, domain: String(i.domain ?? '') };
  const printed = PRINTED_SITE.exec(String(i.breadcrumb ?? '').trim())?.[1];
  const named =
    PRINTED_NAME[
      String(i.website_name ?? '')
        .split('·')[0]!
        .trim()
        .toLowerCase()
    ];
  return { url: '', domain: (printed ?? named ?? '').toLowerCase() };
}

/** Opening Google's links takes DataForSEO about a minute, and giving up early would still be paid for. */
const RESULTS_MS = 120_000;

type RawResults = { items?: Array<Record<string, unknown>> };
/** The results as we read them, from either way of asking. */
function itemsIn(raw: RawResults | undefined): SerpItem[] {
  return (raw?.items ?? []).map((i) => ({
    type: String(i.type ?? ''),
    rank: Number(i.rank_absolute ?? i.rank_group ?? 0),
    ...whereTo(i),
    title: String(i.title ?? ''),
    ...(typeof i.description === 'string' && i.description ? { description: i.description.slice(0, 600) } : {}),
  }));
}
/** The question as the pool knows it: the same search, asked either way, is one answer. */
const searchOf = (q: { keyword: string; location: number; language: string }, depth: number, exact: boolean) => ({
  keyword: q.keyword.trim().toLowerCase(),
  location: q.location,
  language: q.language,
  depth,
  exact,
  tab: 'web',
  as: 'typed',
});

/**
 * Google's results for one search, in one place and language, from its Web tab (above, why). Kept in the
 * shared pool a day. Answers in seconds with the site of each result; `exact` also opens Google's links for
 * the page itself, which takes about a minute: for work in the background, and where the pages will be read.
 * `again`: a second look on the same day, when the first one is hard to believe (grow/traffic.ts).
 * `youngerMs`: for somebody who wants it as it is now.
 */
export async function googleResults(
  q: {
    keyword: string;
    location: number;
    language: string;
    depth?: number;
    exact?: boolean;
    again?: boolean;
    youngerMs?: number;
  },
  site: string | null,
): Promise<Bought<SerpItem[]>> {
  const depth = Math.min(Math.max(q.depth ?? 10, 10), 100);
  const pages = Math.ceil(depth / 10);
  const exact = q.exact === true;
  const question = { ...searchOf(q, depth, exact), ...(q.again ? { again: true } : {}) };
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'google_results',
    question,
    keepMs: DAY,
    youngerMs: q.youngerMs,
    // The most it can cost, held under the caps before buying: five times as much for each operator, to be
    // safe.
    most: pages * PRICE.serpPage * 5 ** operatorsIn(question.keyword),
    buy: async () => {
      const { result, cost } = await call<RawResults>(
        'POST',
        '/serp/google/web_mode/live/advanced',
        [
          {
            keyword: question.keyword,
            location_code: q.location,
            language_code: q.language,
            depth,
            resolve_goto_urls: exact,
            search_param: AS_TYPED,
          },
        ],
        undefined,
        RESULTS_MS,
      );
      const items = itemsIn(result[0]);
      const links = items.filter((i) => i.type === 'organic');
      const hidden = links.filter((i) => !i.url).length;
      if (exact && hidden)
        console.warn(`[dataforseo] Google hid ${hidden} of ${links.length} links for "${question.keyword}"`);
      return { value: items, cost };
    },
  });
}

/** Google's page as people see it: what stands around the results as well. */
export interface GooglePage {
  items: SerpItem[];
  /** Google's own AI answer, in plain markdown, and the names of what it read. null: this search has none */
  answer: { text: string; sources: string[] } | null;
  /** "People also ask" */
  asks: string[];
  /** "People also search for" */
  related: string[];
  /** Google had shown a false page, so the results are the Web tab's */
  repaired: boolean;
}

/**
 * What Google puts into its AI answer for its own page: marks of what it paints, small numbers with links, a
 * name said twice.
 */
export function plainAnswer(markdown: string): string {
  return (
    markdown
      .replace(/\s*`?\s*\[Highlight (?:start|end)\]\s*`?[ ]*/g, ' ')
      // "Zoho +2[[1]](…)[[2]](…)": the small label of a source, then its numbers.
      .replace(/\u2060[^\n\u2060[\]]{0,90}(?=\[\[\d+\]\])/g, '')
      .replace(/(?:\[\[\d+\]\]\([^)\s]*\))+/g, '')
      // "Zoho Invoice[Zoho Invoice](…)" and "[Matomo](…)": the links go through Google's door, so only the name
      // is kept.
      .replace(/([^\n[\]]{2,90})\[\1\]\([^)\s]*\)/g, '$1')
      .replace(/\[([^[\]\n]{1,200})\]\([^)\s]*\)/g, '$1')
      .replace(/[ \t]*\*\*[ \t]*([:,.;])[ \t]*\*\*[ \t]*/g, '$1 ')
      .replace(/\*\*[ \t]*([^*\n]+?)[ \t]*\*\*/g, '**$1**')
      // Bold that only held what stood between two links: "**(and Looker Studio):**", "** / HubSpot /**".
      .replace(/[ \t]*\*\*([(/][^*\n]*)\*\*[ \t]?/g, ' $1 ')
      .replace(/\u2060/g, '')
      .replace(/[ \t]+([,.;:!?)])(?=[\s:,.;]|$)/g, '$1')
      .replace(/([^\s])[ ]{2,}/g, '$1 ')
      .replace(/[ \t]+$/gm, '')
      .trim()
  );
}

type Loose = Record<string, unknown>;
const text = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
const listOf = (v: unknown): Loose[] =>
  Array.isArray(v) ? (v as unknown[]).filter((x): x is Loose => Boolean(x) && typeof x === 'object') : [];

/** The main page as we read it. */
export function pageIn(raw: RawResults | undefined): GooglePage {
  const all = raw?.items ?? [];
  const items = itemsIn(raw).map((i, n) =>
    !i.url && /^https:\/\//.test(String(all[n]!.url ?? '')) ? { ...i, door: String(all[n]!.url).slice(0, 700) } : i,
  );
  const ai = all.find((i) => i.type === 'ai_overview' && typeof i.markdown === 'string' && i.markdown.trim());
  const words = (type: string) =>
    all.filter((i) => i.type === type).flatMap((i) => (Array.isArray(i.items) ? (i.items as unknown[]) : []));
  const once = (xs: string[], most: number) =>
    [
      ...new Map(
        xs
          .map((x) => x.replace(/\s+/g, ' ').trim())
          .filter((x) => x.length > 1)
          .map((x) => [x.toLowerCase(), x]),
      ).values(),
    ].slice(0, most);
  const links = all.filter((i) => i.type === 'organic');
  return {
    items: items.filter((i) => i.type === 'organic'),
    repaired:
      links.length > 0 &&
      links.filter((i) => Array.isArray(i.checks) && i.checks.includes('from_web')).length > links.length / 2,
    answer: ai
      ? {
          text: plainAnswer(text(ai.markdown, 20_000)).slice(0, 8_000),
          sources: once(
            listOf(ai.references).map((r) => text(r.source, 80)),
            12,
          ),
        }
      : null,
    asks: once(
      words('people_also_ask').map((x) => text((x as Loose | null)?.title, 200)),
      8,
    ),
    related: once(
      words('related_searches').map((x) => text(x, 120)),
      10,
    ),
  };
}

/**
 * Google's main page for one search as it stands now, with its AI answer, held against the Web tab by the
 * supplier (above).
 */
export async function googlePage(
  q: { keyword: string; location: number; language: string; youngerMs?: number },
  site: string | null,
): Promise<Bought<GooglePage>> {
  const keyword = q.keyword.trim().toLowerCase();
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'google_page',
    question: { keyword, location: q.location, language: q.language, as: 'typed' },
    keepMs: DAY,
    youngerMs: q.youngerMs,
    most: PRICE.serpMain * 5 ** operatorsIn(keyword),
    buy: async () => {
      const { result, cost } = await call<RawResults>(
        'POST',
        '/serp/google/organic/live/advanced',
        [
          {
            keyword,
            location_code: q.location,
            language_code: q.language,
            depth: 10,
            search_param: AS_TYPED,
            resolve_poisoned_results: true,
          },
        ],
        undefined,
        PAGE_MS,
      );
      return { value: pageIn(result[0]), cost };
    },
  });
}
const PAGE_MS = 40_000;

/** Google's first ten if anybody bought them today, however they were asked for: free. */
export async function pooledResults(
  q: { keyword: string; location: number; language: string },
  now = Date.now(),
): Promise<{ value: SerpItem[]; at: number } | null> {
  const key = answerKey('google_results', searchOf(q, 10, true));
  return (await pooledMany<SerpItem[]>('dataforseo', [key], now)).get(key) ?? null;
}

/**
 * Ask for Google's first ten the slow way: bought now, at less than a third of the live price, and fetched
 * with getGoogleTask when it is ready. Google's own links come back opened. The same search is bought once a
 * day, whoever asks.
 */
export async function postGoogleTask(
  q: { keyword: string; location: number; language: string; day: string },
  site: string | null,
): Promise<Bought<string>> {
  const { keyword } = searchOf(q, 10, true);
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'google_task',
    question: { keyword, location: q.location, language: q.language, day: q.day, tab: 'web', as: 'typed' },
    keepMs: 2 * DAY,
    // Held at the live price, above the slow one; settled at the real cost.
    most: PRICE.serpPage * 5 ** operatorsIn(keyword),
    buy: async () => {
      const { id, cost } = await call<unknown>('POST', '/serp/google/web_mode/task_post', [
        {
          keyword,
          location_code: q.location,
          language_code: q.language,
          depth: 10,
          priority: 1,
          search_param: AS_TYPED,
        },
      ]);
      if (!id) throw new SupplierError('DataForSEO took the task but gave no id for it', 200, cost);
      return { value: id, cost };
    },
  });
}

/**
 * The results of a task bought with postGoogleTask, or NotReady. Fetching is free; the answer joins today's
 * pool.
 */
export async function getGoogleTask(
  id: string,
  q: { keyword: string; location: number; language: string },
  now = Date.now(),
): Promise<{ value: SerpItem[]; at: number }> {
  let got: { result: RawResults[] };
  try {
    got = await call<RawResults>('GET', `/serp/google/web_mode/task_get/advanced/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof SupplierError && (e.code === 40601 || e.code === 40602))
      throw new NotReady(`not ready yet (${e.code})`);
    throw e;
  }
  if (!got.result[0]) throw new NotReady('no results in the task yet');
  const value = itemsIn(got.result[0]);
  await poolMany('dataforseo', [{ key: answerKey('google_results', searchOf(q, 10, true)), value }], DAY, now);
  return { value, at: now };
}

interface Volume {
  keyword: string;
  volume: number | null;
  cpc: number | null;
  competition: string | null;
  monthly: Array<{ year: number; month: number; volume: number }>;
  /** the newest month in `monthly`, YYYY-MM */
  month: string | null;
}

/** The newest month Google Ads counted, as YYYY-MM. */
function newestMonth(monthly: Volume['monthly']): string | null {
  const best = monthly
    .filter((m) => m.year > 2000 && m.month >= 1 && m.month <= 12)
    .sort((a, b) => b.year * 12 + b.month - (a.year * 12 + a.month))[0];
  return best ? `${best.year}-${String(best.month).padStart(2, '0')}` : null;
}

const volumeCalls: number[] = [];

/**
 * How many people search each keyword a month (Google Ads), up to 1,000 at once. Kept in the shared pool 30
 * days.
 */
async function keywordVolumes(
  q: { keywords: string[]; location: number; language: string },
  site: string | null,
  forPaying = false,
): Promise<Bought<Volume[]>> {
  const keywords = [...new Set(q.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))].sort().slice(0, 1000);
  if (!keywords.length) return { value: [], from: 'pool', cost: 0, at: Date.now() };
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'keyword_volumes',
    forPaying,
    question: { keywords, location: q.location, language: q.language },
    keepMs: 30 * DAY,
    most: PRICE.volumeTask,
    buy: async () => {
      // Their limit is 12 a minute for the account: past it, wait our turn rather than be refused.
      const now = Date.now();
      while (volumeCalls.length && now - volumeCalls[0]! > 60_000) volumeCalls.shift();
      if (volumeCalls.length >= VOLUME_PER_MINUTE)
        await new Promise((r) => setTimeout(r, 60_000 - (now - volumeCalls[0]!)));
      volumeCalls.push(Date.now());
      const { result, cost } = await call<Record<string, unknown>>(
        'POST',
        '/keywords_data/google_ads/search_volume/live',
        [{ keywords, location_code: q.location, language_code: q.language }],
      );
      const value = result.map((r) => {
        const monthly = Array.isArray(r.monthly_searches)
          ? (r.monthly_searches as Array<Record<string, unknown>>).map((m) => ({
              year: Number(m.year),
              month: Number(m.month),
              volume: Number(m.search_volume ?? 0),
            }))
          : [];
        return {
          keyword: String(r.keyword ?? ''),
          volume: r.search_volume == null ? null : Number(r.search_volume),
          cpc: r.cpc == null ? null : Number(r.cpc),
          competition: r.competition == null ? null : String(r.competition),
          monthly,
          month: newestMonth(monthly),
        };
      });
      return { value, cost };
    },
  });
}

/** Where bought volumes come from, said beside every one of them. */
export const VOLUME_SOURCE = 'Google Ads, via DataForSEO';
/** The search used for bought results, said beside every place they give. */
export const SERP_ENGINE = "Google's Web tab, via DataForSEO";
export const FALSE_ENGINE = 'Google, via DataForSEO';

/**
 * A keyword as Google Ads takes it, or null when it would be refused. Their rules: at most 80 characters and
 * 10 words, made lowercase, no UTF symbols or emoji, none of `, ! @ % ^ ( ) = { } ; ~ \` < > ? \ | ―`, no
 * 4-byte characters; and one refused keyword fails the whole task of 1,000. So only what is surely allowed is
 * sent: letters a-z with or without accents (Latin), digits, spaces and # $ & ' - . / : _. "+" is left out
 * too: it comes back as a space, and the number would not find its keyword. Anything else is skipped, never
 * changed into something the owner didn't search.
 */
const ADS_SAFE = /^[ a-z0-9#$&'\-./:_\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f]+$/;
export function adsKeyword(raw: string): string | null {
  const k = raw.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!k || k.length > 80 || k.split(' ').length > 10 || !ADS_SAFE.test(k)) return null;
  return /[a-z0-9\u00c0-\u024f]/.test(k) ? k : null;
}

/** One keyword's numbers as kept in the pool. null: Google Ads has no number for it. */
export interface VolumeNumber {
  volume: number | null;
  cpc: number | null;
  competition: string | null;
  month: string | null;
  /** how hard page one is, 0 to 100, when the answer said (labs.ts) */
  difficulty?: number | null;
}

const VOLUME_KEEP_MS = 30 * DAY;
export const VOLUME_KEPT_MS = VOLUME_KEEP_MS;
export const volumeKey = (keyword: string, location: number, language: string) =>
  answerKey('keyword_volume', { keyword, location, language });

/**
 * Numbers already bought for these keywords (made with adsKeyword), by anyone in the last 30 days, each with
 * when.
 */
export async function pooledVolumes(
  keywords: string[],
  location: number,
  language: string,
  now = Date.now(),
): Promise<Map<string, VolumeNumber & { at: number }>> {
  const keys = new Map(keywords.map((k) => [volumeKey(k, location, language), k]));
  const got = await pooledMany<VolumeNumber>('dataforseo', [...keys.keys()], now);
  const out = new Map<string, VolumeNumber & { at: number }>();
  for (const [key, v] of got) {
    const k = keys.get(key);
    if (k) out.set(k, { ...v.value, at: v.at });
  }
  return out;
}

export async function buyVolumes(
  keywords: string[],
  location: number,
  language: string,
  forPaying = false,
): Promise<{ numbers: Map<string, VolumeNumber & { at: number }>; from: 'pool' | 'bought'; cost: number }> {
  const want = [...new Set(keywords)].slice(0, 1000);
  const r = await keywordVolumes({ keywords: want, location, language }, null, forPaying);
  const by = new Map(r.value.map((v) => [v.keyword.trim().toLowerCase(), v]));
  const numbers = new Map<string, VolumeNumber & { at: number }>();
  const rows: Array<{ key: string; value: VolumeNumber }> = [];
  for (const k of want) {
    const v = by.get(k);
    const n: VolumeNumber = {
      volume: v?.volume ?? null,
      cpc: v?.cpc ?? null,
      competition: v?.competition ?? null,
      month: v?.month ?? null,
    };
    numbers.set(k, { ...n, at: r.at });
    rows.push({ key: volumeKey(k, location, language), value: n });
  }
  await poolMany('dataforseo', rows, VOLUME_KEEP_MS, r.at);
  return { numbers, from: r.from, cost: r.cost };
}

/**
 * A keyword Google Ads refused by itself: pooled with no number for 30 days, so nobody pays to be refused
 * again.
 */
export async function poolNoNumber(
  keyword: string,
  location: number,
  language: string,
  now = Date.now(),
): Promise<void> {
  const none: VolumeNumber = { volume: null, cpc: null, competition: null, month: null };
  await poolMany('dataforseo', [{ key: volumeKey(keyword, location, language), value: none }], VOLUME_KEEP_MS, now);
}

const ordinary = (items: SerpItem[], most: number) =>
  items
    .filter((i) => i.type === 'organic')
    .sort((a, b) => a.rank - b.rank)
    .slice(0, most);

/**
 * The ordinary results of a search, in Google's order, as the rest of Grow reads results: the first ten. One
 * whose page Google hid is its site's front page, marked `siteOnly`: right for who ranks and where, not a
 * page to read.
 */
export function organicTop(items: SerpItem[], most = 10): Array<{ url: string; title: string; siteOnly?: true }> {
  return ordinary(items, most).flatMap((i) => {
    if (/^https?:\/\//i.test(i.url)) return [{ url: i.url, title: i.title }];
    return i.domain ? [{ url: `https://${i.domain}/`, title: i.title, siteOnly: true as const }] : [];
  });
}

/**
 * How many of the first ten could be anybody's: Google hid the page and the site. Then nobody's place is
 * certain.
 */
export const siteHidden = (items: SerpItem[], most = 10) =>
  ordinary(items, most).filter((i) => !i.url && !i.domain).length;

// AI answers

export type AiEngine = 'chatgpt' | 'gemini' | 'ai_mode';
export const AI_ENGINES: AiEngine[] = ['chatgpt', 'gemini', 'ai_mode'];
const AI_PATH: Record<AiEngine, string> = {
  chatgpt: '/ai_optimization/chat_gpt/llm_scraper',
  gemini: '/ai_optimization/gemini/llm_scraper',
  ai_mode: '/serp/google/ai_mode',
};

/** The answer isn't ready yet: ask again later. Quiet: the queue doesn't log it as a failure. */
class NotReady extends Error {
  readonly quiet = true;
}

export interface AiTaskAnswer {
  markdown: string;
  sources: Array<{ url: string; domain?: string; title?: string }>;
  brands: string[];
  model: string;
  /**
   * ChatGPT only: the searches it ran before answering (DataForSEO's `fan_out_queries`). Absent when the
   * engine doesn't say (Gemini and AI Mode document none), so "no searches" is never confused with "can't
   * tell".
   */
  searches?: string[];
  /** ChatGPT only: every page those searches brought back, in order, used or not (`search_results`). */
  retrieved?: Array<{ url: string; domain?: string; title?: string }>;
}

/** ChatGPT marks every link with ?utm_source=chatgpt.com; the page is the same without it. */
function cleanAiUrl(raw: string): string {
  if (!URL.canParse(raw)) return raw;
  const u = new URL(raw);
  if (/chatgpt|openai/i.test(u.searchParams.get('utm_source') ?? '')) u.searchParams.delete('utm_source');
  return u.toString().replace(/\?$/, '');
}

/**
 * Ask one AI one question, the slow cheap way: the task is bought now and its answer fetched later with
 * getAiTask. Through the pool, so the same question asked of the same AI on the same day is bought once,
 * whoever asks. `site`: the website it is bought for, out of whose share it comes.
 */
export async function postAiTask(
  engine: AiEngine,
  q: { question: string; location: number; language: string; day: string },
  site: string | null = null,
): Promise<Bought<string>> {
  const keyword = q.question.trim().slice(0, engine === 'ai_mode' ? 700 : 2000);
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'ai_task',
    question: { engine, keyword: keyword.toLowerCase(), location: q.location, language: q.language, day: q.day },
    keepMs: 2 * DAY,
    most: AI_TASK_MOST,
    buy: async () => {
      const { id, cost } = await call<unknown>('POST', `${AI_PATH[engine]}/task_post`, [
        {
          keyword,
          location_code: q.location,
          language_code: q.language,
          ...(engine === 'chatgpt' ? { force_web_search: true } : {}),
        },
      ]);
      if (!id) throw new SupplierError('DataForSEO took the task but gave no id for it', 200, cost);
      return { value: id, cost };
    },
  });
}

/**
 * ChatGPT's answer now, for somebody who waits for it: the page a person gets, with the searches it ran and
 * the pages it read. The same question in the same place is one answer for a day, whoever asks.
 */
export async function chatgptNow(
  q: { question: string; location: number; language: string; youngerMs?: number },
  site: string | null,
): Promise<Bought<AiTaskAnswer>> {
  const keyword = q.question.replace(/\s+/g, ' ').trim().slice(0, 2000);
  return buy({
    supplier: 'dataforseo',
    site,
    what: 'ai_now',
    question: { engine: 'chatgpt', keyword: keyword.toLowerCase(), location: q.location, language: q.language },
    keepMs: DAY,
    youngerMs: q.youngerMs,
    most: 2 * PRICE.aiNow,
    buy: async () => {
      const { result, cost } = await call<Loose>(
        'POST',
        `${AI_PATH.chatgpt}/live/advanced`,
        [{ keyword, location_code: q.location, language_code: q.language, force_web_search: true }],
        undefined,
        ANSWER_MS,
      );
      if (!result[0]) throw new SupplierError('ChatGPT gave no answer just now', 200, cost);
      return { value: chatgptAnswer(result[0]), cost };
    },
  });
}
/** Their own limit is 120 seconds, and giving up before it would still be paid for. */
const ANSWER_MS = 130_000;

const SMALL_AI = 'claude-haiku-5-5';
/** What one message may hold, theirs. */
const MESSAGE = 500;

/**
 * One short job for a small AI: facts first, one message each, then what to do with them. Its answer is a
 * draft. Whoever asks checks it by rule before anybody sees it, because it will write what sounds good.
 */
export async function askSmallAi(
  q: { what: string; system: string; facts: string[]; ask: string; most?: number },
  site: string | null,
): Promise<Bought<string>> {
  const facts = q.facts.map((f) => f.slice(0, MESSAGE)).slice(0, 5);
  const chain = facts.flatMap((message) => [
    { role: 'user', message },
    { role: 'ai', message: 'Noted.' },
  ]);
  const question = { system: q.system.slice(0, MESSAGE), facts, ask: q.ask.slice(0, MESSAGE) };
  return buy({
    supplier: 'dataforseo',
    site,
    what: q.what,
    question: { ai: SMALL_AI, ...question },
    keepMs: DAY,
    most: 3 * PRICE.smallAi,
    buy: async () => {
      const { result, cost } = await call<Loose>(
        'POST',
        '/ai_optimization/claude/llm_responses/live',
        [
          {
            model_name: SMALL_AI,
            system_message: question.system,
            message_chain: chain,
            user_prompt: question.ask,
            max_output_tokens: q.most ?? 700,
          },
        ],
        undefined,
        SMALL_MS,
      );
      const said = listOf(result[0]?.items)
        .flatMap((i) => listOf(i.sections))
        .map((x) => text(x.text, 8_000))
        .join('');
      if (!said) throw new SupplierError('the small AI gave no answer', 200, cost);
      return { value: said, cost };
    },
  });
}
const SMALL_MS = 25_000;

/** Every link an AI Mode answer cites, wherever it sits in the items. */
function referencesIn(v: unknown, out: AiTaskAnswer['sources'], depth = 0): void {
  if (depth > 6 || out.length >= 60 || !v || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const x of v) referencesIn(x, out, depth + 1);
    return;
  }
  const o = v as Loose;
  if (o.type === 'ai_overview_reference' && typeof o.url === 'string') {
    out.push({
      url: o.url,
      ...(text(o.domain, 200) ? { domain: text(o.domain, 200) } : {}),
      ...(text(o.title, 300) ? { title: text(o.title, 300) } : {}),
    });
  }
  for (const k of ['items', 'references']) if (k in o) referencesIn(o[k], out, depth + 1);
}

/** The answer to a task bought with postAiTask, or NotReady. Fetching costs nothing. */
export async function getAiTask(engine: AiEngine, id: string): Promise<AiTaskAnswer> {
  let got: { result: Loose[]; cost: number | null };
  try {
    got = await call<Loose>('GET', `${AI_PATH[engine]}/task_get/advanced/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof SupplierError && (e.code === 40601 || e.code === 40602))
      throw new NotReady(`not ready yet (${e.code})`);
    throw e;
  }
  // AI Mode repeats the task's own price here.
  if (got.cost && got.cost > PRICE.aiTask)
    console.warn(`[dataforseo] fetching a ${engine} answer cost $${got.cost}: the ledger only counts the task itself`);
  const r = got.result[0];
  if (!r) throw new NotReady('no answer in the task yet');
  if (engine === 'ai_mode') {
    const items = (Array.isArray(r.items) ? r.items : []) as Loose[];
    const overviews = items.filter((i) => i.type === 'ai_overview');
    const parts = overviews
      .flatMap((o) => [
        text(o.markdown, 40_000) || text(o.text, 40_000),
        ...((Array.isArray(o.items) ? o.items : []) as Loose[]).map(
          (e) => text(e.markdown, 8_000) || text(e.text, 8_000),
        ),
      ])
      .filter(Boolean);
    const sources: AiTaskAnswer['sources'] = [];
    referencesIn(overviews, sources);
    return {
      markdown: [...new Set(parts)].join('\n\n').slice(0, 40_000),
      sources,
      brands: [],
      model: 'Google AI Mode',
    };
  }
  return chatgptAnswer(r);
}

/** An answer of ChatGPT (or Gemini, which sends the same fields) as we keep it. */
function chatgptAnswer(r: Loose): AiTaskAnswer {
  const sources = ((Array.isArray(r.sources) ? r.sources : []) as Loose[])
    .filter((x) => typeof x.url === 'string')
    .slice(0, 60)
    .map((x) => ({
      url: String(x.url),
      ...(text(x.domain, 200) ? { domain: text(x.domain, 200) } : {}),
      ...(text(x.title, 300) ? { title: text(x.title, 300) } : {}),
    }));
  const brands = ((Array.isArray(r.brand_entities) ? r.brand_entities : []) as Loose[])
    .map((b) => text(b.title, 80))
    .filter(Boolean)
    .slice(0, 40);
  const answer: AiTaskAnswer = { markdown: text(r.markdown, 40_000), sources, brands, model: text(r.model, 80) };
  // Kept only when DataForSEO sends the list at all: a missing list means the engine didn't say, not "no
  // searches".
  if (Array.isArray(r.fan_out_queries))
    answer.searches = [
      ...new Set((r.fan_out_queries as unknown[]).map((q) => text(q, 300).replace(/\s+/g, ' ').trim()).filter(Boolean)),
    ].slice(0, 30);
  if (Array.isArray(r.search_results)) {
    answer.retrieved = (r.search_results as Loose[])
      .filter((x) => typeof x.url === 'string')
      .slice(0, 100)
      .map((x) => ({
        url: cleanAiUrl(String(x.url)),
        ...(text(x.domain, 200) ? { domain: text(x.domain, 200) } : {}),
        ...(text(x.title, 300) ? { title: text(x.title, 300) } : {}),
      }));
  }
  return answer;
}
