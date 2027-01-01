import { googleLine, updatesBetween, weekOf } from '@ranktape/engine';
import {
  LOOK_ORDER,
  type LookId,
  type LookState,
  type SiteWeek,
  type WeekAnswer,
  type WeekJob,
  type WeekLook,
  type WeekResult,
} from '@ranktape/shared';
import { localDateKey } from '../api/period';
import { getSite, type Site } from '../db/app';
import { googleUpdates } from '../google/updates';
import { itemSaid, library, setItem } from '../grow/traffic';
import { linkFrom } from '../linkmap/watch';
import { addDays } from '../gsc/fresh';
import { asking } from '../db/line';
import { orElse, tell } from '../lib/fellback';
import { publish } from '../live/live';
import { defineJob, type Job } from '../ops/queue';
import { judge, judgeFrom } from './judge';
import { chooseJob, dress, learn } from './looks';
import { theWeek } from './news';
import { pathOf, readNumbers, readSince, shutOut, updateBetween, type Check } from './numbers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FRESH_MS = 6 * HOUR;
const SOON_MS = 10 * 60_000;
const KEEP_WEEKS = 26;
const SHOW_WEEKS = 12;
const REST_MS = 56 * DAY;
const IGNORED_REST_MS = 21 * DAY;
const JUDGE_FOR_MS = 84 * DAY;
const SPARES = 4;

interface Passed {
  id: string;
  title: string;
  at: number;
}

interface Now {
  week: string;
  at: number;
  google: SiteWeek['google'];
  looks: WeekLook[];
  job: WeekJob | null;
  given: number;
  pages: number;
  answer: WeekAnswer | null;
  spare: WeekJob[];
  passed: Passed[];
  results: WeekResult[];
  rules: SiteWeek['rules'];
  news: SiteWeek['news'];
  outcome?: WeekResult;
}

interface Past {
  week: string;
  at: number;
  states: Partial<Record<LookId, LookState>>;
  job: Omit<WeekJob, 'how'> | null;
  answer: WeekAnswer | null;
  passed: Passed[];
  outcome?: WeekResult;
}

export interface Kept {
  now: Now | null;
  past: Past[];
}

const read = (siteId: string) => library.read<Kept>(siteId, 'week', { now: null, past: [] });
const today = (site: Pick<Site, 'timezone'>, now: number) => localDateKey(new Date(now), site.timezone || 'UTC');
export const weekHere = (site: Pick<Site, 'timezone'>, now: number): string =>
  weekOf(Date.parse(`${today(site, now)}T12:00:00Z`));

const turns = new Map<string, Promise<void>>();
function inTurn<T>(siteId: string, change: () => Promise<T>): Promise<T> {
  const mine = (turns.get(siteId) ?? Promise.resolve()).then(change);
  const over = () => {
    if (turns.get(siteId) === done) turns.delete(siteId);
  };
  const done: Promise<void> = mine.then(over, over);
  turns.set(siteId, done);
  return mine;
}

function toPast(n: Now): Past {
  const { how: _how, ...job } = n.job ?? ({} as WeekJob);
  return {
    week: n.week,
    at: n.at,
    states: Object.fromEntries(n.looks.map((l) => [l.id, l.state])),
    job: n.job ? job : null,
    answer: n.answer,
    passed: n.passed,
    ...(n.outcome ? { outcome: n.outcome } : {}),
  };
}

export function resting(k: Kept, now: number): Set<string> {
  const out = new Set<string>();
  const weeks: Array<Pick<Past, 'job' | 'answer' | 'passed' | 'at'>> = [...(k.now ? [k.now] : []), ...k.past];
  for (const w of weeks) {
    for (const p of w.passed) if (now - p.at < REST_MS) out.add(p.id);
    if (w.job && w.answer?.what === 'done' && now - w.answer.at < REST_MS) out.add(w.job.id);
  }
  k.past.forEach((w, i) => {
    const before = k.past[i + 1];
    if (w.job && !w.answer && before?.job?.id === w.job.id && !before.answer && now - w.at < IGNORED_REST_MS)
      out.add(w.job.id);
  });
  return out;
}

const pagesRead = (c: Check | null): number => c?.aged?.read ?? c?.made?.read ?? 0;

async function seenDone(
  site: Site,
  job: WeekJob,
  given: number,
  pages: number,
  check: Check | null,
  built: Set<string>,
): Promise<boolean> {
  if (job.look === 'links') return (await linkFrom(site, job.measure.of)).there;
  if (job.look === 'build') return built.has(job.id);
  if (job.measure.what === 'shut') {
    const doors = await shutOut(site);
    const asked = job.measure.of.split(', ');
    return doors !== null && doors.at > given && !doors.shut.some((s) => asked.includes(s.token));
  }
  if (!check || check.at <= given || pagesRead(check) < pages * 0.8) return false;
  if (job.look === 'made' && check.made)
    return check.made.read > 0 && !check.made.groups.some((g) => g.shared === job.measure.of);
  if (job.look === 'old' && check.aged && job.page) {
    return !check.aged.pages.some((p) => pathOf(p.url) === job.page) && (await check.opened()).has(job.page);
  }
  return false;
}

async function outcomes(site: Site, k: Kept, now: number, check: Check | null): Promise<WeekResult[]> {
  const day = today(site, now);
  const done = [...(k.now ? [k.now] : []), ...k.past].filter(
    (w) => w.job && w.answer?.what === 'done' && now - w.answer.at < JUDGE_FOR_MS,
  );
  return Promise.all(
    done.map(async (w) => {
      if (w.outcome) return w.outcome;
      const job = w.job!;
      const doneOn = today(site, w.answer!.at);
      const early = day < judgeFrom(job.measure.what, doneOn);
      const [reading, update] = early
        ? [null, null]
        : await Promise.all([
            readSince(site, job, doneOn, now, check).catch(orElse(undefined, '[week] what came of a job', site.domain)),
            updateBetween(doneOn, day).catch(orElse(null, "[week] Google's updates beside a job", site.domain)),
          ]);
      return judge({ job, week: w.week, done: doneOn, today: day, reading, update });
    }),
  );
}

const FINAL = new Set<WeekResult['verdict']>(['better', 'worse', 'same']);

async function work(site: Site, now: number): Promise<SiteWeek> {
  const shared = await theWeek(now);
  const week = weekHere(site, now);
  const { answers, check, built } = await readNumbers(site, now, shared);
  const before = await read(site.id);
  const results = await outcomes(site, before, now, check);
  const looks = shared.week.looks
    .map((l) => dress(l, answers[l.id]))
    .sort((a, b) => LOOK_ORDER.indexOf(a.id) - LOOK_ORDER.indexOf(b.id));

  return inTurn(site.id, async () => {
    const kept = await read(site.id);
    let cur = kept.now;
    let past = kept.past;
    if (cur && cur.week !== week) {
      past = [toPast(cur), ...past.filter((p) => p.week !== cur!.week)].slice(0, KEEP_WEEKS);
      cur = null;
    }
    const final = new Map(results.filter((r) => FINAL.has(r.verdict)).map((r) => [r.week, r]));
    past = past.map((p) =>
      final.has(p.week) && p.answer?.what === 'done' ? { ...p, outcome: final.get(p.week)! } : p,
    );

    const all = LOOK_ORDER.flatMap((id) => answers[id].jobs);
    const lifted = new Set(looks.filter((l) => l.now).map((l) => l.id));
    const learned = learn([
      ...past.flatMap((p) => (p.outcome ? [p.outcome] : [])),
      ...(cur?.outcome ? [cur.outcome] : []),
    ]);
    const rest = resting({ now: cur, past }, now);
    let job = cur?.job ?? null;
    let given = cur?.given ?? now;
    let pages = cur?.pages ?? 0;
    let answer = cur?.answer ?? null;
    if (job && answer?.what !== 'done' && (await seenDone(site, job, given, pages, check, built)))
      answer = { what: 'done', at: now, seen: true };
    const taken = new Set(rest);
    if (!job) {
      job = chooseJob(all, rest, lifted, learned);
      given = now;
      pages = pagesRead(check);
      const last = past[0];
      answer = job && last?.job?.id === job.id && last.answer?.what === 'ai' ? last.answer : null;
    }
    if (job) taken.add(job.id);
    const spare: WeekJob[] = [];
    while (spare.length < SPARES) {
      const next = chooseJob(all, taken, lifted, learned);
      if (!next) break;
      taken.add(next.id);
      spare.push(next);
    }
    const w = shared.week;
    const made: Now = {
      week,
      at: now,
      google: {
        ...(shared.sure
          ? { state: w.google.state, says: googleLine(w.google), coming: w.google.coming }
          : {
              state: 'unknown',
              says: "Google's own status page hasn't opened for two days, so we can't say what it is doing.",
              coming: null,
            }),
        updates: updatesBetween(await googleUpdates(), addDays(today(site, now), -83), today(site, now)),
      },
      looks,
      job,
      given,
      pages,
      answer,
      spare,
      passed: cur?.passed ?? [],
      results: results.slice(0, 4),
      rules: { counting: w.rules.counting, changed: w.mind.map((m) => ({ was: m.was, now: m.now })) },
      news: [...w.news, ...(w.before ? [w.before] : [])]
        .slice(0, 3)
        .map((n) => ({ date: n.date, from: n.from, title: n.title, url: n.url })),
      ...(cur?.outcome ? { outcome: cur.outcome } : final.has(week) ? { outcome: final.get(week)! } : {}),
    };
    const next: Kept = { now: made, past };
    await library.write(site.id, 'week', next);
    publish(site.id, 'grow', { type: 'week' });
    return viewOf(next)!;
  });
}

function viewOf(k: Kept): SiteWeek | null {
  const n = k.now;
  if (!n) return null;
  return {
    v: 1,
    week: n.week,
    at: n.at,
    google: n.google,
    looks: n.looks,
    job: n.job,
    answer: n.answer,
    more: n.spare.length > 0,
    results: n.results,
    before: k.past
      .slice(0, SHOW_WEEKS)
      .map((p) => ({
        week: p.week,
        states: p.states,
        job: p.job?.title ?? null,
        done: p.answer?.what === 'done',
        came: p.outcome?.verdict ?? null,
      })),
    rules: n.rules,
    news: n.news,
  };
}

const going = new Map<string, Promise<SiteWeek>>();
export function workWeek(site: Site, now = Date.now()): Promise<SiteWeek> {
  const busy = going.get(site.id);
  if (busy) return busy;
  const mine = work(site, now).finally(() => going.delete(site.id));
  going.set(site.id, mine);
  return mine;
}

export async function weekView(site: Site, now = Date.now()): Promise<SiteWeek> {
  const k = await read(site.id);
  const n = k.now;
  if (!n || n.week !== weekHere(site, now)) return workWeek(site, now);
  const waiting = n.looks.some((l) => l.state === 'off' || l.state === 'unread');
  if (now - n.at > (waiting ? SOON_MS : FRESH_MS))
    void asking({ lane: 'later', site: site.id }, () => workWeek(site, now)).catch((e) =>
      tell('[week] working it out again', site.domain, e),
    );
  return viewOf(k)!;
}

type Said = 'done' | 'ai' | 'no' | 'open';

const itemOf = (id: string): string | null =>
  id.startsWith('links:') && !id.startsWith('links:back:') ? `map:${id.slice('links:'.length)}` : null;
itemSaid.push(async (site, item, state) => {
  const w = item.startsWith('map:') ? await weekKept(site.id) : null;
  const what: Said = state === 'skip' ? 'no' : state;
  if (w?.job && itemOf(w.job.id) === item && (w.answer?.what ?? 'open') !== what)
    await answer(site, w.job.id, what, Date.now());
});

export async function answerWeek(site: Site, id: string, what: Said, now = Date.now()): Promise<SiteWeek> {
  const w = await answer(site, id, what, now);
  const item = itemOf(id);
  if (item) await setItem(site, item, what === 'no' ? 'skip' : what);
  return w;
}

function answer(site: Site, id: string, what: Said, now: number): Promise<SiteWeek> {
  return inTurn(site.id, async () => {
    const k = await read(site.id);
    const n = k.now;
    if (!n?.job || n.job.id !== id) throw new Error("That is not this week's job any more.");
    if (what === 'no') {
      n.passed.push({ id, title: n.job.title, at: now });
      n.job = n.spare.shift() ?? null;
      n.given = now;
      n.answer = null;
    } else {
      n.answer = what === 'open' ? null : { what, at: now };
      const others = n.results.filter((r) => r.week !== n.week);
      const day = today(site, now);
      n.results =
        what === 'done'
          ? [judge({ job: n.job, week: n.week, done: day, today: day, reading: null, update: null }), ...others].slice(
              0,
              4,
            )
          : others;
    }
    await library.write(site.id, 'week', k);
    publish(site.id, 'grow', { type: 'week' });
    return viewOf(k)!;
  });
}

export const weekKept = async (siteId: string): Promise<SiteWeek | null> => viewOf(await read(siteId));

export async function finishWeek(site: Site, id: string, now = Date.now()): Promise<boolean> {
  if ((await weekKept(site.id))?.job?.id !== id) return false;
  await answerWeek(site, id, 'done', now);
  return true;
}

export async function weekLines(site: Site, now = Date.now()): Promise<string[]> {
  const w = await weekView(site, now);
  const out: string[] = [];
  const came = w.results.find((r) => FINAL.has(r.verdict));
  if (w.job && w.answer?.what !== 'done')
    out.push(
      '',
      `This week's job: ${w.job.title}.`,
      w.job.why,
      ...(w.job.win ? [w.job.win] : []),
      'It is ready for your AI: open Grow.',
    );
  if (came) out.push('', `What came of "${came.title}": ${came.says}`);
  return out;
}

defineJob('week', {
  run: async (job: Job) => {
    const site = job.siteId ? getSite(job.siteId) : null;
    if (site) await workWeek(site);
  },
  concurrency: 2,
  leaseMs: 60_000,
  maxTries: 3,
  timeoutMs: 3 * 60_000,
});
