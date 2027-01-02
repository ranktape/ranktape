import { BEFORE, FIRST_LOOK, LAST_LOOK, MIN_QUIET, proofEngine, type Look } from '../../apps/server/src/grow/proof';
import { Csv } from '../../packages/shared/src/old/csv';
import { coarse, OldFileError, readOldFiles } from '../../packages/shared/src/old/read';
import { differ, mean } from './usual-ways';

/**
 * A website's own days, from whatever its tool exports, and the release question asked on every one of them
 * (yours.ts). Nobody knows the right answers here, so it doesn't claim any: it shows how often each way of
 * looking speaks up, and on which days ours did, for somebody who remembers what happened.
 */
const DAY = 86_400_000;
const key = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface Days {
  /** YYYY-MM-DD of the first one */
  from: string;
  /** one number a day, oldest first; a day the file leaves out is 0 */
  visits: number[];
  /** what the file calls them */
  called: string;
}

export function dayOf(cell: string): string | null {
  const s = cell.trim();
  const m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})(?:$|[T ])/.exec(s);
  const t = m
    ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)
    : /^[A-Za-z]{3,9}\.? \d{1,2},? \d{4}$|^\d{1,2} [A-Za-z]{3,9}\.?,? \d{4}$/.test(s)
      ? Date.parse(`${s} UTC`)
      : NaN;
  if (Number.isNaN(t) || (m && key(t) !== `${m[1]}-${m[2]}-${m[3]}`)) return null;
  return key(t);
}

const count = (cell: string): number | null =>
  /^\d{1,3}([, ]\d{3})+$|^\d+(\.0+)?$/.test(cell.trim()) ? Number(cell.replace(/[, ]/g, '')) : null;

/** The column meant by "visits", best first. */
const MEANT = [
  'visits',
  'sessions',
  'visitors',
  'unique visitors',
  'uniques',
  'active users',
  'total users',
  'users',
  'people',
  'pageviews',
  'page views',
  'views',
  'requests',
  'hits',
];

/** Any table with a day and a number on each line. */
function table(text: string): { by: Map<string, number>; called: string; split: boolean } {
  const rows: string[][] = [];
  const csv = new Csv((cells) => void rows.push(cells));
  // Google Analytics starts its files with a few lines of its own.
  csv.push(text.replace(/^\uFEFF/, '').replace(/^(#[^\n]*\n|\s*\n)+/, ''));
  csv.end();
  const body = rows.filter((r) => r.some((c) => dayOf(c)));
  if (!body.length)
    throw new OldFileError(
      'No day found in this file. It needs a line a day, with a date like 2026-12-03 and a number.',
    );
  const day = body[0]!.findIndex((c) => dayOf(c));
  const heading = (rows[0] === body[0] ? [] : rows[0]!).map((c) => c.trim().toLowerCase());
  const numbers = body[0]!.map((c, i) => (i !== day && count(c) !== null ? i : -1)).filter((i) => i >= 0);
  const at = MEANT.map((m) => heading.indexOf(m)).find((i) => numbers.includes(i)) ?? numbers[0];
  if (at === undefined) throw new OldFileError('No number found beside the dates in this file.');
  const by = new Map<string, number>();
  for (const r of body) {
    const d = dayOf(r[day] ?? '');
    const n = count(r[at] ?? '');
    if (d && n !== null) by.set(d, (by.get(d) ?? 0) + n);
  }
  return {
    by,
    called: heading[at] || 'visits',
    split: body[0]!.some((c, i) => i !== day && /[A-Za-z]{2}|^\//.test(c)),
  };
}

export async function readDays(name: string, data: Blob, now = Date.now()): Promise<Days> {
  let found: { by: Map<string, number>; called: string; split?: boolean };
  try {
    const old = await readOldFiles([{ name, data }], Intl.DateTimeFormat().resolvedOptions().timeZone);
    found = { by: new Map(old.days.map((d) => [d.date, d.visits])), called: 'visits' };
  } catch (e) {
    if (!(e instanceof OldFileError) || /\.zip$/i.test(name)) throw e;
    found = table(await data.text());
    // Split by browser or by page, one person is in several lines, and adding them up would be wrong.
    if (e.tool && found.split) throw e;
  }
  // Today isn't over.
  const days = [...found.by.keys()].filter((d) => d < key(now)).sort();
  if (coarse(days)) throw new OldFileError('This file has one line a week or a month. Export it again by day.');
  if (!days.length) throw new OldFileError('There is no whole day in this file.');
  const start = Date.parse(days[0]!);
  const visits = Array.from(
    { length: (Date.parse(days.at(-1)!) - start) / DAY + 1 },
    (_, i) => found.by.get(key(start + i * DAY)) ?? 0,
  );
  return { from: days[0]!, visits, called: found.called };
}

export interface Turn {
  day: string;
  /** how much, 28 days later, as a share */
  by: number;
}
export interface Asked {
  /** days on which all three ways could look for four weeks */
  days: number;
  week: number;
  test: number;
  ours: number;
  turns: Turn[];
  /** the smallest lasting change that would show here now, as a share */
  smallest: number;
}

/**
 * The first day with enough days before it for every look, and how many days a file needs for this to mean
 * anything.
 */
const FIRST = BEFORE + MIN_QUIET + LAST_LOOK;
export const NEEDED = FIRST + LAST_LOOK + 30;

/**
 * As if something had gone live on each day: who says that it changed something? `released`: days on which
 * something really did.
 */
export function askEveryDay({ from, visits }: Days, released: string[] = []): Asked {
  if (visits.length < NEEDED) throw new OldFileError(`This needs ${NEEDED} days, and the file has ${visits.length}.`);
  const engine = proofEngine({ a: visits });
  const at = (i: number) => key(Date.parse(from) + i * DAY);
  let [week, test, ours, days] = [0, 0, 0, 0];
  const said: Array<{ p: number; dir: number; last: Look }> = [];
  const known = released.map((d) => (Date.parse(d) - Date.parse(from)) / DAY);
  for (let p = FIRST; p + LAST_LOOK < visits.length; p++, days++) {
    const sides = (n: number) => [visits.slice(p - n, p), visits.slice(p + 1, p + 1 + n)] as const;
    const [before, after] = sides(7);
    if (Math.abs(mean(after) - mean(before)) > 0.1 * mean(before)) week++;
    for (let n = FIRST_LOOK; n <= LAST_LOOK; n++)
      if (differ(...sides(n))) {
        test++;
        break;
      }
    const { crossed, looks } = engine.prove(p, { others: known });
    const last = looks.at(-1)!;
    if (!crossed) continue;
    ours++;
    said.push({ p, dir: crossed.dir, last });
  }
  // The days around a real change all see it. The one that sees it clearest stands for them.
  const groups: (typeof said)[] = [];
  for (const s of said) {
    const g = groups.at(-1);
    if (g && g[0]!.dir === s.dir && s.p - g.at(-1)!.p <= 7) g.push(s);
    else groups.push([s]);
  }
  const clearest = groups.map((g) => g.reduce((a, b) => (Math.abs(b.last.z) > Math.abs(a.last.z) ? b : a)));
  // Days around a change aren't quiet ones, so they don't say how far this website moves by itself.
  const others = [...known, ...clearest.map((s) => s.p)];
  const end = visits.length - 1 - LAST_LOOK;
  const now = Array.from({ length: 30 }, (_, i) => engine.prove(end - i, { others }).looks.at(-1)!.smallest).sort(
    (a, b) => a - b,
  );
  const turns = clearest.map((s) => ({ day: at(s.p), by: s.last.estimate }));
  return { days, week: week / days, test: test / days, ours: ours / days, turns, smallest: now[now.length >> 1]! };
}

/** One real release, in a sentence. `others`: the other days something went live. */
export function askOne({ from, visits }: Days, day: string, others: string[] = []): string {
  const place = (d: string) => (Date.parse(d) - Date.parse(from)) / DAY;
  const p = place(day);
  if (!(p >= 0) || p >= visits.length) return 'not in this file';
  const { crossed, looks } = proofEngine({ a: visits }).prove(p, { others: others.map(place) });
  const last = looks.at(-1);
  const pct = (x: number) => `${Math.abs(Math.round(x * 100))}%`;
  if (!last)
    return visits.length - 1 - p < FIRST_LOOK
      ? 'too early: the first look is 7 whole days after it'
      : 'too small to tell: about 9 weeks of days are needed before a release';
  const moved = `${last.estimate < 0 ? '−' : '+'}${pct(last.estimate)}`;
  if (crossed) return `${crossed.dir > 0 ? 'helped' : 'hurt'}: ${moved}, clear from day ${crossed.day}`;
  const until = last.day < LAST_LOOK ? ` after ${last.day} days` : '';
  return last.smallest > 0.5
    ? `too small to tell${until}: only a change above about ${pct(last.smallest)} would show`
    : `no clear change${until}: ${moved}, and only a change above about ${pct(last.smallest)} would show`;
}
