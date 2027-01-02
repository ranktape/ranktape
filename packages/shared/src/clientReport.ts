import type { Racer } from './race';

/** What a maker can leave out. "made" is the line at the foot that says it was made with RankTape. */
export type ReportPart = 'money' | 'visits' | 'climb' | 'rivals' | 'ai' | 'work' | 'made';

export interface ReportDay {
  /** YYYY-MM-DD */
  day: string;
  n: number;
  /** the same day of the period before */
  was: number;
}

export interface ReportClimb {
  q: string;
  /** average place over the period before. null: hardly shown then */
  from: number | null;
  to: number;
  clicks: number;
  /** people a month who search it, when known */
  volume: number | null;
}

export interface ReportWork {
  id: string;
  day: string;
  what: string;
  /** what it did, worked out against the site's own quiet days; null while it can't be told */
  verdict: 'helped' | 'hurt' | 'no_change' | 'too_early' | 'too_few';
  said: string;
}

export interface ReportFacts {
  v: 1;
  domain: string;
  name: string;
  currency: string;
  period: string;
  from: string;
  to: string;
  days: number;
  /** clicks from Google. null: Search Console isn't connected. `to` is the last day Google calls final */
  google: {
    clicks: number;
    before: number;
    shown: number;
    shownBefore: number;
    to: string;
    daily: ReportDay[];
    pageOne: number;
    pageOneBefore: number;
  } | null;
  visits: { people: number; before: number; daily: ReportDay[] };
  money: { made: number; before: number; orders: number } | null;
  climb: ReportClimb[];
  rivals: Racer[] | null;
  /** people who came from an AI's answer, and who AIs named when we asked them */
  ai: {
    people: number;
    before: number;
    from: Array<{ name: string; people: number }>;
    named: { asked: number; names: Array<{ name: string; you: boolean; times: number }> } | null;
  };
  work: ReportWork[];
}

export interface ReportStep {
  id: string;
  title: string;
  why: string;
}

/** What a person wrote on it, and what they chose to leave out. */
export interface ReportWords {
  note: string;
  by: { name: string; site: string };
  next: ReportStep[];
  hide: ReportPart[];
}

/** What the client pressed and wrote. */
export interface ReportReplies {
  /** by step, when they said go ahead */
  yes: Record<string, number>;
  says: Array<{ at: number; text: string }>;
}

/** The page a client opens: hidden parts are gone from it, not only out of sight. */
export interface ClientReport {
  facts: ReportFacts;
  words: Omit<ReportWords, 'hide'>;
  replies: ReportReplies;
  madeAt: number;
  /** "Made with RankTape" stands at the foot */
  made?: boolean;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function periodWords(f: Pick<ReportFacts, 'period' | 'to' | 'days'>): string {
  const [y, m, d] = f.to.split('-').map(Number) as [number, number, number];
  return f.period === '28d'
    ? `${f.days} days to ${d} ${MONTHS[m - 1]} ${y}`
    : `${MONTHS[Number(f.period.slice(5, 7)) - 1]} ${f.period.slice(0, 4)}`;
}

export type Mood = 'up' | 'down' | 'steady' | 'start';

/** Under this many before, a percentage is noise: 2 to 4 clicks is not "100% more". */
export const ENOUGH_TO_COMPARE = 30;

export function moodOf(now: number, before: number): Mood {
  if (before < ENOUGH_TO_COMPARE) return 'start';
  const change = (now - before) / before;
  return change >= 0.05 ? 'up' : change <= -0.05 ? 'down' : 'steady';
}

/** The month in one line, and the sentence that proves it. It says a bad month is a bad month. */
export function reportStory(f: ReportFacts): { mood: Mood; title: string; line: string } {
  const g = f.google;
  const now = g ? g.clicks : f.visits.people;
  const before = g ? g.before : f.visits.before;
  const what = g ? (now === 1 ? 'visit from Google' : 'visits from Google') : now === 1 ? 'person came' : 'people came';
  const n = now.toLocaleString('en-US');
  const mood = moodOf(now, before);
  const change = before ? Math.round(Math.abs((now - before) / before) * 100) : 0;
  const than = `than the ${f.days} days before`;
  if (mood === 'start')
    return {
      mood,
      title: g ? 'Google is starting to send people' : 'The first people are coming',
      line: `${n} ${what}.`,
    };
  if (mood === 'steady')
    return { mood, title: 'A steady month', line: `${n} ${what}, about the same as the ${f.days} days before.` };
  if (mood === 'up')
    return {
      mood,
      title: g ? 'More people found you on Google' : 'More people came',
      line: `${n} ${what}, ${change}% more ${than}.`,
    };
  return {
    mood,
    title: g ? 'Fewer people found you on Google' : 'Fewer people came',
    line: `${n} ${what}, ${change}% fewer ${than}.`,
  };
}
