import { onSaved } from '../db/clickhouse';
import { type Cost, costNow, counted } from '../db/cost';
import { publish } from '../live/live';
import { busy } from '../lib/load';
import { asking, TooBusy } from '../db/line';

/**
 * Reports stay exactly up to date and still cost nothing while a site is quiet.
 *
 * Every site has a version that moves when its data changes. A report is worked out once per version however
 * many tabs ask, and open dashboards are told the moment a new version exists, so nobody has to keep asking.
 *
 * A very big site is different: it saves visits every second, and each of its reports reads millions of rows.
 * Working all of them out again every two seconds kept the database busy without a pause for as long as one
 * dashboard was open. So a heavy report stands for a while, longer the more it reads, then shows its last
 * answer at once while the next one is worked out behind it. A small site's reports stay live.
 */

/** Reports covering "the last 7 days" move with the clock too, even when no new data arrives. */
const LONGEST_MS = 30_000;
const MOST_ANSWERS = 2000;

/**
 * The last answer that worked, for each question. While the database's line is too long (db/line.ts), a
 * report shows it for a few seconds instead of an error. A few seconds old beats an empty card.
 */
const kept = new Map<string, unknown>();
const LATE_FOR_MS = 5_000;

/**
 * Below this many rows read, a report is worked out again with every change. A site with 300,000 page views a
 * month reads less.
 */
const HEAVY_ROWS = 1_000_000;
/** How long a heavy report stands for each million rows it read, and at most. */
const STANDS_MS_PER_MILLION = 2_000;
const STANDS_AT_MOST_MS = 2 * 60_000;
/**
 * A heavy report's last answer is shown while the next is worked out, unless it is older than this: then the
 * reader waits.
 */
const SHOWN_AT_MOST_MS = 15 * 60_000;
/** After a refresh that failed, the next try. */
const TRY_AGAIN_MS = 30_000;
/**
 * On a site with heavy reports, whoever asks for one that has been in the making this long gets that one, not
 * a second one behind it.
 */
const JOIN_AFTER_MS = 1_000;
/**
 * Every question ends by itself before this (db/clickhouse.ts), so nobody joins a report that will never
 * come.
 */
const JOIN_BEFORE_MS = 60_000;

/** How long an answer that read this many rows stands while new visits arrive. */
export const standsFor = (rows: number): number =>
  rows < HEAVY_ROWS ? 0 : Math.min(STANDS_AT_MOST_MS, (rows / 1_000_000) * STANDS_MS_PER_MILLION);

const versions = new Map<string, number>();
/**
 * Moves only when somebody changed something (a goal, a setting, a visit taken out): no heavy report stands
 * past that.
 */
const changes = new Map<string, number>();

interface Answer extends Cost {
  at: number;
  version: number;
  change: number;
  /** For this long the answer stands even when new data arrives (see freshAnswer). */
  steady: number;
  value: Promise<unknown>;
  /** It is there: until then, what it read isn't known. */
  done: boolean;
  /** The next answer, being worked out while this one is shown. */
  next?: Answer;
  /** When a refresh failed: not before this. */
  notBefore?: number;
  /** Open dashboards will be told when this answer stops standing. */
  willTell?: boolean;
}
const answers = new Map<string, Answer>();

/** Sites with at least one heavy report since this server started. */
const heavySites = new Set<string>();

/**
 * What a report being worked out rests on: its own reading, and the oldest of the heavy answers it was made
 * from.
 */
interface Making extends Cost {
  at: number;
  version: number;
}

/**
 * Open dashboards hear about new data at most this often per site. A busy site saves every half second;
 * telling its open dashboards each time would rework every report twice a second for each of them. Still
 * "within seconds".
 */
const TELL_GAP_MS = 2000;
const told = new Map<string, number>();
const telling = new Map<string, ReturnType<typeof setTimeout>>();

/** Somebody changed something on the site: every answer worked out before now is out of date, heavy ones too. */
export function dataChanged(siteId: string): void {
  changes.set(siteId, (changes.get(siteId) ?? 0) + 1);
  rowsSaved(siteId);
}

/**
 * New visits or sales were saved: answers worked out before now are out of date, and open dashboards should
 * look again.
 */
export function rowsSaved(siteId: string): void {
  versions.set(siteId, (versions.get(siteId) ?? 0) + 1);
  tell(siteId);
}

function tell(siteId: string): void {
  const now = Date.now();
  const since = now - (told.get(siteId) ?? 0);
  // While the server is busy, dashboards look again every 10 seconds instead: visits come first.
  const gap = busy() ? 5 * TELL_GAP_MS : TELL_GAP_MS;
  if (since >= gap) {
    told.set(siteId, now);
    if (told.size > 100_000) told.clear();
    publish(siteId, 'data', {});
    return;
  }
  // Told a moment ago: tell once more when the gap is up, so the last change is never missed.
  if (telling.has(siteId)) return;
  telling.set(
    siteId,
    setTimeout(() => {
      telling.delete(siteId);
      told.set(siteId, Date.now());
      publish(siteId, 'data', {});
    }, gap - since),
  );
}

onSaved((siteIds) => {
  for (const id of siteIds) rowsSaved(id);
});

/**
 * What a request asked for, so the same question shares one answer. Use it after the access check. With the
 * dates it covers, so "today" is a new question after midnight and never yesterday's answer.
 */
export function asked(c: { req: { path: string; query: () => Record<string, string> } }, p?: Dates): string {
  const q = Object.entries(c.req.query())
    .filter(([k]) => k !== 'share')
    .sort(([a], [b]) => a.localeCompare(b));
  return `${c.req.path.split('/').pop()}|${JSON.stringify(q)}${p ? `|${startOf(p)}` : ''}`;
}

interface Dates {
  key: string;
  from: Date;
  to: Date;
}
/** The last 24 hours start a moment later every time they are asked for, and are one question all the same. */
const startOf = (p: Dates): string => (p.key === '24h' ? '24h' : String(p.from.getTime()));

/** The dates a report covers, as part of its question. "Up to now" is one question, however often it is asked. */
export function datesKey(p: Dates, now = Date.now()): string {
  const upToNow = Math.abs(now - p.to.getTime()) < 10_000;
  return upToNow ? `${startOf(p)}|now` : `${p.from.getTime()}|${Math.floor(p.to.getTime() / 60_000)}`;
}

/**
 * steadyMs: a report made of many questions that nobody reads to the second keeps its answer this long even
 * while new visits arrive, so on a busy site it is worked out again at most that often, however many
 * dashboards are open.
 */
export function freshAnswer<T>(siteId: string, key: string, work: () => Promise<T>, steadyMs = 0): Promise<T> {
  const now = Date.now();
  // Read before the work starts: rows saved while it runs make the next request work it out again.
  const version = versions.get(siteId) ?? 0;
  const change = changes.get(siteId) ?? 0;
  const k = `${siteId}|${key}`;
  const hit = answers.get(k);
  if (hit) {
    const age = now - hit.at;
    if (age < Math.max(LONGEST_MS, hit.steady) && (hit.version === version || age < hit.steady)) return used(hit);
    const slow = !hit.done && heavySites.has(siteId) && age >= JOIN_AFTER_MS && age < JOIN_BEFORE_MS;
    const stands = standsFor(hit.rows);
    if (hit.change === change && (slow || age < stands)) {
      tellWhenOver(siteId, hit);
      return used(hit);
    }
    if (hit.change === change && stands && age < SHOWN_AT_MOST_MS) {
      if (!hit.next && now >= (hit.notBefore ?? 0)) refresh(siteId, k, hit, work, steadyMs);
      // A report being made from this one waits for the new answer, or it would be out of date before it is
      // shown.
      if (!costNow()) return hit.value as Promise<T>;
      if (hit.next) return used(hit.next);
    }
  }
  if (answers.size >= MOST_ANSWERS) {
    for (const [old, a] of answers) {
      const age = now - a.at;
      const over =
        age >= Math.max(LONGEST_MS, a.steady) || a.version !== (versions.get(old.slice(0, old.indexOf('|'))) ?? 0);
      if (over && age >= (standsFor(a.rows) ? SHOWN_AT_MOST_MS : a.steady)) answers.delete(old);
    }
    if (answers.size >= MOST_ANSWERS) answers.clear();
  }
  const answer = begin(siteId, work, steadyMs);
  const made = answer.value as Promise<T>;
  const value = made.then(
    (v) => {
      kept.delete(k);
      kept.set(k, v);
      if (kept.size > MOST_ANSWERS) kept.delete(kept.keys().next().value!);
      return v;
    },
    (e: unknown) => {
      if (!(e instanceof TooBusy) || !kept.has(k)) throw e;
      // The database's line is too long right now: the last answer, for a few seconds, then work it out
      // again.
      if (answers.get(k) === answer)
        Object.assign(answer, { at: Date.now(), steady: LATE_FOR_MS, version: -1, rows: 0, done: true });
      return kept.get(k) as T;
    },
  );
  answer.value = value;
  answers.set(k, answer);
  value.catch(() => {
    if (answers.get(k) === answer) answers.delete(k);
  });
  return used(answer);
}

/** Starts working an answer out, and writes down what it cost and how old it really is once it is there. */
function begin(siteId: string, work: () => Promise<unknown>, steady: number): Answer {
  const making: Making = { rows: 0, at: Date.now(), version: versions.get(siteId) ?? 0 };
  const answer: Answer = { ...making, change: changes.get(siteId) ?? 0, steady, done: false, value: Promise.resolve() };
  answer.value = counted(making, work).then((v) => {
    Object.assign(answer, making, { done: true });
    if (standsFor(answer.rows)) heavySites.add(siteId);
    return v;
  });
  return answer;
}

/** Works the next answer out while the last one is shown, then tells the open dashboards it is there. */
function refresh(siteId: string, k: string, hit: Answer, work: () => Promise<unknown>, steady: number): void {
  // Behind the numbers somebody is waiting for.
  const answer = asking({ lane: 'soon', site: siteId }, () => begin(siteId, work, steady));
  hit.next = answer;
  answer.value = answer.value.then((v) => {
    kept.delete(k);
    kept.set(k, v);
    if (answers.get(k) === hit) answers.set(k, answer);
    tell(siteId);
    return v;
  });
  // The last answer stays for now. Open dashboards are told when it is time to try again, or nobody would
  // ask.
  answer.value.catch((e: unknown) => {
    hit.next = undefined;
    hit.notBefore = Date.now() + TRY_AGAIN_MS;
    setTimeout(() => tell(siteId), TRY_AGAIN_MS).unref?.();
    if (!(e instanceof TooBusy))
      console.error(
        '[fresh] a report could not be worked out again, the last one stays for now:',
        k.split('|')[1],
        (e as Error).message,
      );
  });
}

/**
 * Visits came in after this answer. If they were the last for now, nobody would say so when it stops
 * standing, and an open dashboard would keep the old numbers: tell it then, once.
 */
function tellWhenOver(siteId: string, hit: Answer): void {
  if (hit.willTell || hit.version === (versions.get(siteId) ?? 0)) return;
  hit.willTell = true;
  const say = () => setTimeout(() => tell(siteId), Math.max(0, hit.at + standsFor(hit.rows) - Date.now())).unref?.();
  hit.value.then(say, () => {});
}

/**
 * Hands an answer over. When another report is being made from it, that report reads what this one read, and
 * is as old as this one: so a report made from others never claims to be newer than its oldest part.
 */
function used<T>(a: Answer): Promise<T> {
  const making = costNow() as Making | undefined;
  if (!making) return a.value as Promise<T>;
  return a.value.then((v) => {
    making.rows += a.rows;
    if (standsFor(a.rows)) {
      making.at = Math.min(making.at, a.at);
      making.version = Math.min(making.version, a.version);
    }
    return v as T;
  });
}
