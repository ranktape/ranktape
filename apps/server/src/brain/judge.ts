import { dayName } from '@ranktape/engine';
import type { WeekJob, WeekMeasure, WeekResult } from '@ranktape/shared';
import { pCounts, pDiff } from '../api/stats';

/**
 * What came of a job, by the number it was given for. Plain rules again, and slow on purpose: nothing is said
 * before enough days have passed, a move inside the usual ups and downs is "the same", and it says what
 * happened after the job, never that the job did it. When one of Google's own updates ran in between, it says
 * that too.
 */

/** Whole days after a job was done before its number is looked at. */
export const WAIT: Record<WeekMeasure['what'], number> = {
  copies: 1,
  links: 1,
  shut: 1,
  presses: 7,
  left: 14,
  place: 14,
  named: 14,
  clicks: 28,
};
/**
 * People answer a message after days, and a new page is found after weeks: a link that isn't there yet is not
 * a no before this.
 */
const LINK_DAYS = 28;
/** Google finds, reads and tries out a new page over weeks: not being shown yet is not a no before this. */
const NEW_PAGE_DAYS = 42;
/** Google's numbers for a day are final about three days later. */
const LAG: Partial<Record<WeekMeasure['what'], number>> = { place: 3, clicks: 3 };
/** Counted on fewer than this, a number says nothing. */
const LEAST: Record<WeekMeasure['what'], number> = {
  copies: 0,
  links: 0,
  shut: 0,
  presses: 0,
  left: 20,
  place: 10,
  named: 10,
  clicks: 0,
};
const OF: Partial<Record<WeekMeasure['what'], string>> = { left: 'visits', named: 'answers', place: 'times on Google' };

/** The number after the job was done. */
export interface Reading {
  /** whole days it covers */
  days: number;
  /**
   * in the measure's own unit: a place, clicks in the last four weeks, visits that pressed it in these days,
   * the share that left, the share of answers that name the site, copies left, or whether the link is there
   * (1) or not (0)
   */
  now: number;
  /** how many things it was counted on: times shown, visits, answers */
  of: number;
  /** left: the four weeks before the job was done, counted the same way */
  before?: { left: number; of: number };
  /** links: where that one link brought the domain, among all websites */
  moved?: { from: number; to: number };
}

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
const visits = (n: number) => `${n0(n)} ${Math.round(n) === 1 ? 'visit' : 'visits'}`;

/** The first day a job done on `done` can be judged. */
export const judgeFrom = (what: WeekMeasure['what'], done: string): string =>
  addDays(done, WAIT[what] + (LAG[what] ?? 0));

export function judge(i: {
  job: Pick<WeekJob, 'title' | 'look' | 'measure'>;
  week: string;
  done: string;
  today: string;
  reading: Reading | null | undefined;
  update: string | null;
}): WeekResult {
  const { what, of, was } = i.job.measure;
  const r = i.reading;
  const base = { week: i.week, title: i.job.title, look: i.job.look, done: i.done, was, what };
  const say = (verdict: WeekResult['verdict'], says: string, now: number | null = r?.now ?? null): WeekResult => ({
    ...base,
    now,
    verdict,
    says,
  });
  const from = judgeFrom(what, i.done);
  if (i.today < from) return say('early', `Too early to say. We look on ${dayName(from)}.`, null);
  // undefined: it couldn't be read. null: there is nothing to read yet, like a check that hasn't run since.
  if (r === undefined) return say('unknown', "We couldn't read it just now.", null);
  if (r === null || r.days < WAIT[what])
    return say(
      'early',
      what === 'copies' || what === 'shut'
        ? 'The next check of your pages will say.'
        : 'Too early to say. The numbers are still coming in.',
      null,
    );
  if (what === 'place' && !was && r.of < LEAST.place)
    return r.days < NEW_PAGE_DAYS
      ? say('early', `Google hasn't shown you for it yet. A new page takes weeks.`, null)
      : say('same', `Google still hardly shows you for “${of}”.`, null);
  if (r.of < LEAST[what]) return say('unknown', `Too few ${OF[what] ?? 'visits'} since then to judge.`);
  // Places and clicks also move when Google changes its ranking, whatever anybody did.
  const ran = i.update && (what === 'place' || what === 'clicks') ? ` Google's ${i.update} ran in between.` : '';

  switch (what) {
    case 'place': {
      const name = `“${of.length > 60 ? `${of.slice(0, 59)}…` : of}”`;
      const [a, b] = [Math.round(was), Math.round(r.now)];
      // A search Google never showed the site for before the job (a new tool): any place is a new one.
      if (!was) return say('better', `Google shows you for ${name} now, around place ${b}. Before, it didn't.${ran}`);
      const band = Math.max(1, was * 0.15);
      if (r.now <= was - band && b < a) return say('better', `${name} climbed from place ${a} to ${b}.${ran}`);
      if (r.now >= was + band && b > a) return say('worse', `${name} slipped from place ${a} to ${b}.${ran}`);
      return say('same', `${name} is still around place ${b}.${ran}`);
    }
    case 'clicks': {
      const name = of ? `${of === '/' ? 'Your home page' : of} gets` : 'Google brings';
      const real = Math.abs(r.now - was) >= Math.max(5, was * 0.15) && pCounts(r.now, was) < 0.05;
      const clicks = `${n0(r.now)} ${r.now === 1 ? 'click' : 'clicks'} in 4 weeks`;
      if (!real) return say('same', `${name} ${clicks}, about the same as before (${n0(was)}).${ran}`);
      return r.now > was
        ? say('better', `${name} ${clicks} now, up from ${n0(was)}.${ran}`)
        : say('worse', `${name} ${clicks} now, down from ${n0(was)}.${ran}`);
    }
    case 'presses': {
      const due = (was * r.days) / 28;
      if (!r.now)
        return due >= 3
          ? say('better', 'Nobody has pressed it in vain since.')
          : say('unknown', 'Nobody pressed it since, but too few would have to be sure.');
      const same = `Still pressed in vain, in ${visits(r.now)} since.`;
      if (r.now <= due / 2 && pCounts(r.now, due) < 0.1)
        return say('better', `Pressed in vain in ${visits(r.now)} since. About ${n0(due)} would be usual.`);
      return r.now >= due * 1.5 && pCounts(r.now, due) < 0.1 ? say('worse', same) : say('same', same);
    }
    case 'left': {
      const b = r.before;
      const p = b ? pDiff(Math.round((r.now / 100) * r.of), r.of, b.left, b.of) : 1;
      if (p >= 0.1) return say('same', `Still ${n0(r.now)}% leave right away there. It was ${n0(was)}%.`);
      return r.now < was
        ? say('better', `${n0(r.now)}% leave right away there now. It was ${n0(was)}%.`)
        : say('worse', `${n0(r.now)}% leave right away there now. It was ${n0(was)}%.`);
    }
    case 'named':
      if (Math.abs(r.now - was) < 10)
        return say('same', `AI apps name you in ${n0(r.now)}% of answers. It was ${n0(was)}%.`);
      return say(
        r.now > was ? 'better' : 'worse',
        `AI apps name you in ${n0(r.now)}% of answers now. It was ${n0(was)}%.`,
      );
    case 'links':
      if (r.now)
        return say(
          'better',
          `${of} links to you.${r.moved ? ` It moved you from #${n0(r.moved.from)} to #${n0(r.moved.to)}.` : ''}`,
        );
      return r.days < LINK_DAYS
        ? say('early', `No link there yet. We look every day.`)
        : say('same', `Still no link from ${of}.`);
    case 'shut':
      return r.now ? say('same', `Still kept out: ${of}.`) : say('better', 'They can read you now.');
    case 'copies':
      if (!r.now) return say('better', 'No copies left.');
      return r.now < was
        ? say('better', `${n0(r.now)} copies left of ${n0(was)}.`)
        : say('same', `All ${n0(r.now)} are still there.`);
  }
}
