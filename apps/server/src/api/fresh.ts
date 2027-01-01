import { onSaved } from '../db/clickhouse';
import { type Cost, costNow, counted } from '../db/cost';
import { publish } from '../live/live';
import { busy } from '../lib/load';
import { asking, TooBusy } from '../db/line';

const LONGEST_MS = 30_000;
const MOST_ANSWERS = 2000;

const kept = new Map<string, unknown>();
const LATE_FOR_MS = 5_000;

const HEAVY_ROWS = 1_000_000;
const STANDS_MS_PER_MILLION = 2_000;
const STANDS_AT_MOST_MS = 2 * 60_000;
const SHOWN_AT_MOST_MS = 15 * 60_000;
const TRY_AGAIN_MS = 30_000;
const JOIN_AFTER_MS = 1_000;
const JOIN_BEFORE_MS = 60_000;

export const standsFor = (rows: number): number =>
  rows < HEAVY_ROWS ? 0 : Math.min(STANDS_AT_MOST_MS, (rows / 1_000_000) * STANDS_MS_PER_MILLION);

const versions = new Map<string, number>();
const changes = new Map<string, number>();

interface Answer extends Cost {
  at: number;
  version: number;
  change: number;
  steady: number;
  value: Promise<unknown>;
  done: boolean;
  next?: Answer;
  notBefore?: number;
  willTell?: boolean;
}
const answers = new Map<string, Answer>();

const heavySites = new Set<string>();

interface Making extends Cost {
  at: number;
  version: number;
}

const TELL_GAP_MS = 2000;
const told = new Map<string, number>();
const telling = new Map<string, ReturnType<typeof setTimeout>>();

export function dataChanged(siteId: string): void {
  changes.set(siteId, (changes.get(siteId) ?? 0) + 1);
  rowsSaved(siteId);
}

export function rowsSaved(siteId: string): void {
  versions.set(siteId, (versions.get(siteId) ?? 0) + 1);
  tell(siteId);
}

function tell(siteId: string): void {
  const now = Date.now();
  const since = now - (told.get(siteId) ?? 0);
  const gap = busy() ? 5 * TELL_GAP_MS : TELL_GAP_MS;
  if (since >= gap) {
    told.set(siteId, now);
    if (told.size > 100_000) told.clear();
    publish(siteId, 'data', {});
    return;
  }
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
const startOf = (p: Dates): string => (p.key === '24h' ? '24h' : String(p.from.getTime()));

export function datesKey(p: Dates, now = Date.now()): string {
  const upToNow = Math.abs(now - p.to.getTime()) < 10_000;
  return upToNow ? `${startOf(p)}|now` : `${p.from.getTime()}|${Math.floor(p.to.getTime() / 60_000)}`;
}

export function freshAnswer<T>(siteId: string, key: string, work: () => Promise<T>, steadyMs = 0): Promise<T> {
  const now = Date.now();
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

function refresh(siteId: string, k: string, hit: Answer, work: () => Promise<unknown>, steady: number): void {
  const answer = asking({ lane: 'soon', site: siteId }, () => begin(siteId, work, steady));
  hit.next = answer;
  answer.value = answer.value.then((v) => {
    kept.delete(k);
    kept.set(k, v);
    if (answers.get(k) === hit) answers.set(k, answer);
    tell(siteId);
    return v;
  });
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

function tellWhenOver(siteId: string, hit: Answer): void {
  if (hit.willTell || hit.version === (versions.get(siteId) ?? 0)) return;
  hit.willTell = true;
  const say = () => setTimeout(() => tell(siteId), Math.max(0, hit.at + standsFor(hit.rows) - Date.now())).unref?.();
  hit.value.then(say, () => {});
}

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
