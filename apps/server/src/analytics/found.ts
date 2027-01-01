import { CONTINUED, FOUND_EVENTS } from '@ranktape/shared/src/found';
import { kvGet, kvSet, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { publish } from '../live/live';
import type { FunnelStep } from './funnels';
import { createGoal, FOUND_BY, goalCondition, listGoals, type Goal } from './goals';
import { NEW_SALE } from './money';

const GOAL_NAMES: Record<string, string> = {
  [FOUND_EVENTS.signup]: 'Sign-ups',
  [FOUND_EVENTS.checkout]: 'Checkouts opened',
  [FOUND_EVENTS.email]: 'Emails left',
  [FOUND_EVENTS.contact]: 'Messages sent',
};

const SIGN_UP = /sign(?:s|ed)?.?up|regist|creat\w* .{0,14}account|account.{0,3}creat|new.?(?:account|user)/i;
const SAME: Record<string, RegExp> = {
  [FOUND_EVENTS.signup]: SIGN_UP,
  [FOUND_EVENTS.checkout]: /check.?out/i,
  [FOUND_EVENTS.email]: /newsletter|subscrib|wait.?list|email/i,
  [FOUND_EVENTS.contact]: /contact|enquir|inquir|message/i,
};

export function sentByItself(name: string): boolean {
  return (
    name === FOUND_EVENTS.login ||
    name in GOAL_NAMES ||
    (name.startsWith(CONTINUED) && name.length <= 40) ||
    name.startsWith('Outbound Link')
  );
}

interface FoundOne {
  name: string;
  path: string;
  at: number;
  goal?: string;
}

export const foundKey = (siteId: string) => `found:${siteId}`;

const known = new Set<string>();

export function forgetFound(siteId?: string): void {
  if (!siteId) return known.clear();
  for (const k of known) if (k.startsWith(`${siteId}:`)) known.delete(k);
}

export async function foundOn(siteId: string): Promise<FoundOne[]> {
  return (await kvGet<FoundOne[]>(foundKey(siteId))) ?? [];
}

const sameMoment = (g: Goal, name: string) => g.match === name || (SAME[name]?.test(`${g.name} ${g.match}`) ?? false);

export async function noteFound(site: Site, name: string, path: string, now = Date.now()): Promise<FoundOne | null> {
  const continued = name.startsWith(CONTINUED);
  const title = GOAL_NAMES[name] ?? (continued && name.length <= 40 ? name : null);
  if (!title) return null;
  const key = `${site.id}:${name}`;
  if (known.has(key)) return null;
  known.add(key);
  try {
    const before = await foundOn(site.id);
    if (before.some((f) => f.name === name)) return null;
    const goals = await listGoals(site.id);
    const one: FoundOne = { name, path: path.slice(0, 200), at: now };
    if (!goals.some((g) => sameMoment(g, name)))
      one.goal = (await createGoal(site, { name: title, kind: 'event', match: name }, FOUND_BY)).id;
    await kvSet(foundKey(site.id), [...before, one]);
    publish(site.id, 'setup', { type: 'found', name, goal: one.goal ?? null });
    return one;
  } catch (e) {
    known.delete(key);
    throw e;
  }
}

export const MOMENTS = ['came', 'signup', 'checkout', 'paid'] as const;
export type Moment = (typeof MOMENTS)[number];
export const isMoment = (s: string): s is Moment => (MOMENTS as readonly string[]).includes(s);

export const MOMENT_WORDS: Record<Moment, string> = {
  came: 'Came',
  signup: 'Signed up or in',
  checkout: 'Opened the checkout',
  paid: 'Paid',
};

export function momentCondition(m: Moment, goals: Goal[], p: string, params: Record<string, unknown>): string {
  if (m === 'came') return `(type = 'pageview')`;
  if (m === 'paid') return `(${NEW_SALE})`;
  const event = m === 'signup' ? FOUND_EVENTS.signup : FOUND_EVENTS.checkout;
  params[p] = event;
  const ways = [`(type = 'event' AND name = {${p}:String})`];
  if (m === 'signup') {
    params[`${p}w`] = CONTINUED;
    ways.push(`(type = 'event' AND startsWith(name, {${p}w:String}))`);
  }
  goals
    .filter((g) => g.match !== event && sameMoment(g, event))
    .forEach((g, i) => ways.push(goalCondition(g, `${p}g${i}`, params)));
  return `(${ways.join(' OR ')})`;
}

const PRICES = '(?i)^/(?:[a-z-]+/)?(?:pricing|prices|plans?|upgrade)(?:/|$)';

export async function moneyPath(site: Site): Promise<FunnelStep[] | null> {
  const goals = await listGoals(site.id);
  const params: Record<string, unknown> = { site: site.id, prices: PRICES };
  const is = (m: Moment) => momentCondition(m, goals, `mp_${m}`, params);
  const [signup, checkout, paid] = [is('signup'), is('checkout'), is('paid')];
  const recent = `site_id = {site:String} AND ts > now() - INTERVAL 30 DAY`;
  const [seen, price] = await Promise.all([
    query<{ signed: number; opened: number; bought: number; before: number; after: number }>(
      `SELECT countIf(s > 0) AS signed, countIf(c > 0) AS opened, countIf(b > 0) AS bought,
              countIf(s > 0 AND b > 0 AND s <= b) AS before, countIf(s > 0 AND b > 0 AND s > b) AS after
       FROM (SELECT visitor_id, toUnixTimestamp64Milli(minIf(ts, ${signup})) AS s, toUnixTimestamp64Milli(minIf(ts, ${checkout})) AS c,
                    toUnixTimestamp64Milli(minIf(ts, ${paid})) AS b
             FROM ${EVENTS} WHERE ${recent} AND (${signup} OR ${checkout} OR ${paid}) GROUP BY visitor_id)`,
      params,
    ),
    query<{ page: string }>(
      `SELECT path AS page FROM ${EVENTS} WHERE ${recent} AND type = 'pageview' AND match(path, {prices:String})
       GROUP BY path ORDER BY uniq(visitor_id) DESC LIMIT 1`,
      params,
    ),
  ]);
  const n = seen[0] ?? { signed: 0, opened: 0, bought: 0, before: 0, after: 0 };
  const steps: FunnelStep[] = [{ kind: 'moment', match: 'came', label: MOMENT_WORDS.came }];
  if (price[0]) steps.push({ kind: 'page', match: price[0].page, label: 'Saw the price' });
  if (Number(n.signed) && Number(n.after) <= Number(n.before))
    steps.push({ kind: 'moment', match: 'signup', label: MOMENT_WORDS.signup });
  if (Number(n.opened)) steps.push({ kind: 'moment', match: 'checkout', label: MOMENT_WORDS.checkout });
  if (Number(n.bought)) steps.push({ kind: 'moment', match: 'paid', label: MOMENT_WORDS.paid });
  return steps.some((s) => s.kind === 'moment' && s.match !== 'came') ? steps : null;
}
