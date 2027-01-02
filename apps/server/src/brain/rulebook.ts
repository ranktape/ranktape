import { CHECK_SOURCES, CLAIMS, counts, judge, readAt, type Claim, type OpenedPage } from '@ranktape/engine';
import { db } from '../db/sql';
import { safeFetch } from '../growth/safe-fetch';
import { defineJob, enqueue } from '../ops/queue';

type RuleState = 'found' | 'changed' | 'unreachable' | 'not yet';

type Fetch = (url: string) => Promise<OpenedPage>;
const DAY = 86_400_000;
/** Between two pages of the same site: we read politely. */
export const PAUSE_MS = 1_500;
/** The longest one page may take to answer. */
export const FETCH_MS = 20_000;
/**
 * The job's own time limit: every page may take its full wait, plus the pause before it, with a minute to
 * spare. A fixed 15 minutes stopped being enough at 68 pages (68 × 21.5 s is 24 minutes), so a night of slow
 * pages would have cut the reading short and started it over. It grows with the rulebook.
 */
export const RULE_CHECK_LIMIT_MS = Math.max(
  15 * 60_000,
  new Set(CLAIMS.map(readAt)).size * (FETCH_MS + PAUSE_MS) + 60_000,
);

let fetcher: Fetch = (url) => safeFetch(url, { timeoutMs: FETCH_MS, maxBytes: 3_000_000 });
let pause = (ms: number) => Bun.sleep(ms);

/** Tests only: answer pages from a table, without waiting between them. */
export function useRuleFetch(f: Fetch | null): void {
  fetcher = f ?? ((url) => safeFetch(url, { timeoutMs: FETCH_MS, maxBytes: 3_000_000 }));
  pause = f ? async () => {} : (ms) => Bun.sleep(ms);
}

/** Opens every source once and looks for every quote on it. Returns how many claims landed in each state. */
export async function checkRulebook(
  now = Date.now(),
  claims: Claim[] = CLAIMS,
): Promise<Record<Exclude<RuleState, 'not yet'>, number>> {
  const byUrl = new Map<string, Claim[]>();
  for (const c of claims) byUrl.set(readAt(c), [...(byUrl.get(readAt(c)) ?? []), c]);
  const tally = { found: 0, changed: 0, unreachable: 0 };
  let first = true;
  for (const [url, list] of byUrl) {
    if (!first) await pause(PAUSE_MS);
    first = false;
    let page: OpenedPage | null = null;
    let failed = '';
    try {
      page = await fetcher(url);
    } catch (e) {
      failed = (e as Error).message.slice(0, 200);
    }
    for (const c of list) {
      // What counts as a page that was really read is decided in one place, for us and for everybody's own
      // copy (reread.ts).
      const { state, note } = page ? judge(page, c) : { state: 'unreachable' as const, note: failed };
      tally[state]++;
      if (state === 'changed') console.error(`[rulebook] ${c.id}: the quote is no longer on ${url} (${note})`);
      if (state === 'unreachable') console.error(`[rulebook] ${c.id}: ${url} did not open (${note})`);
      // A page that didn't open keeps what we knew: one bad night is no reason to switch good advice off.
      await db.run(
        `INSERT INTO rule_checks (claim_id, state, note, checked_at, changed_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (claim_id) DO UPDATE SET
           state = CASE WHEN excluded.state = 'unreachable' AND rule_checks.state <> 'unreachable' THEN rule_checks.state ELSE excluded.state END,
           note = excluded.note,
           checked_at = excluded.checked_at,
           changed_at = CASE WHEN excluded.state = 'changed' AND rule_checks.state <> 'changed' THEN excluded.checked_at ELSE rule_checks.changed_at END`,
        c.id,
        state,
        state === 'changed' ? 'The quote is no longer on the page.' : note,
        now,
        state === 'changed' ? now : null,
      );
    }
  }
  return tally;
}

defineJob('rule-check', {
  run: async () => void (await checkRulebook()),
  concurrency: 1,
  leaseMs: 120_000,
  maxTries: 3,
  timeoutMs: RULE_CHECK_LIMIT_MS,
});

/** Once a week: the job's name is the week, so however many servers ask, it runs once. */
export async function planRulebook(now = Date.now()): Promise<boolean> {
  const last = await db.get<{ at: number | null }>('SELECT max(checked_at) AS at FROM rule_checks');
  if (last?.at && now - Number(last.at) < 7 * DAY) return false;
  const week = Math.floor(now / (7 * DAY));
  return (await enqueue('rule-check', { id: `rules:${week}` }, now)).added;
}

export function startRulebook(): () => void {
  const tick = () => void planRulebook().catch((e) => console.error('[rulebook] plan', (e as Error).message));
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export interface RuleView {
  id: string;
  says: string;
  grade: Claim['grade'];
  topic: Claim['topic'];
  source: Claim['source'];
  quote: string;
  /** read by a person */
  checked: string;
  expires: string;
  /** read again by our weekly check */
  state: RuleState;
  lastRead: number | null;
  /** whether it counts as advice today */
  counts: boolean;
  /** the checks whose reason rests on it */
  checks: string[];
  /** the Shield only: the place whose own rule it is */
  place?: string;
}

/** Every claim, what the weekly check last saw, and the checks that rest on it. */
export async function rulebookView(
  now = Date.now(),
): Promise<{ claims: RuleView[]; summary: Record<RuleState, number> & { counting: number } }> {
  const rows = await db.all<{ claim_id: string; state: RuleState; checked_at: number }>(
    'SELECT claim_id, state, checked_at FROM rule_checks',
  );
  const seen = new Map(rows.map((r) => [r.claim_id, r]));
  const today = new Date(now).toISOString().slice(0, 10);
  const users = new Map<string, string[]>();
  for (const [check, ids] of Object.entries(CHECK_SOURCES))
    for (const id of ids) users.set(id, [...(users.get(id) ?? []), check]);
  const summary = { found: 0, changed: 0, unreachable: 0, 'not yet': 0, counting: 0 };
  const claims = CLAIMS.map((c): RuleView => {
    const r = seen.get(c.id);
    const state: RuleState = r?.state ?? 'not yet';
    const ok = counts(c, today) && state !== 'changed';
    summary[state]++;
    if (ok) summary.counting++;
    return {
      id: c.id,
      says: c.says,
      grade: c.grade,
      topic: c.topic,
      source: c.source,
      quote: c.quote,
      checked: c.checked,
      expires: c.expires,
      state,
      lastRead: r ? Number(r.checked_at) : null,
      counts: ok,
      checks: users.get(c.id) ?? [],
      ...(c.place ? { place: c.place } : {}),
    };
  });
  return { claims, summary };
}
