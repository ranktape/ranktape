/**
 * The week: once a week the brain asks eight questions about a website, answers each one with that site's own
 * numbers, and names one job (apps/server/src/brain/looks.ts). The server works it out; the dashboard, the
 * mail and the owner's AI read the same answer.
 */

export type LookId = 'google' | 'place' | 'named' | 'links' | 'old' | 'made' | 'after' | 'build';
export const LOOK_ORDER: LookId[] = ['google', 'place', 'named', 'links', 'old', 'made', 'after', 'build'];

/**
 * good: nothing to do. act: something to win or to mend. wait: too early to say. off: it needs something
 * first. unread: we couldn't read it just now, which is never shown as good.
 */
export type LookState = 'good' | 'act' | 'wait' | 'off' | 'unread';

/** What each picture is drawn from. Real numbers only: a part we don't know is left out, never drawn as zero. */
export type LookPicture =
  /** clicks from Google, seven days to a bar, oldest first; and Google's own updates in those weeks */
  | {
      kind: 'google';
      weeks: Array<{ from: string; clicks: number }>;
      updates: Array<{ name: string; start: string; end: string | null }>;
    }
  /** how many searches stand on each part of the road, now and four weeks before, first place last */
  | {
      kind: 'place';
      steps: Array<{ now: number; before: number }>;
      next: { q: string; place: number; into: string } | null;
    }
  /** AI answers read in four weeks: how many named the site, in each app, and who else they named */
  | {
      kind: 'named';
      asked: number;
      you: { name: string; n: number };
      apps: Array<{ name: string; asked: number; n: number }>;
      others: Array<{ name: string; n: number }>;
    }
  /**
   * its place among all websites, what it was before the links of these four weeks, its rivals', and where
   * the next link would bring it
   */
  | {
      kind: 'links';
      of: number;
      place: number | null;
      before: number | null;
      rivals: Array<{ name: string; host: string; place: number }>;
      next: { name: string; place: number } | null;
    }
  /**
   * pages read, and the ones that went out of date: `line` is the title or the heading that says so, when one
   * does
   */
  | { kind: 'old'; read: number; pages: Array<{ path: string; says: string; line: string | null }> }
  /** pages compared, and the ones that are copies of one another */
  | { kind: 'made'; read: number; groups: number[] }
  /**
   * visits from Google and AI: all, the ones that stayed, the ones that saw a buying page, the ones that
   * paid. null: not known.
   */
  | { kind: 'after'; came: number; stayed: number; looked: number | null; paid: number | null }
  /**
   * Google's page one for one search, first place first: what each result is and whose. `people`: how many
   * type it a month, or saw this site for it in four weeks. `map`: how many websites there are, and this
   * one's place among them; every tile then has its own.
   */
  | {
      kind: 'build';
      q: string;
      word: BuildWord;
      people: { n: number; as: 'typed' | 'shown' } | null;
      tiles: PageOneResult[];
      map: { of: number; you: number | null } | null;
      at: number;
    };

/** What people wish for when they type such a search. */
export type BuildWord = 'calculator' | 'converter' | 'checker' | 'generator' | 'template';
/** What a result on page one is, as far as a picture tells them apart. */
export type PageOneTile = 'tool' | 'template' | 'list' | 'text' | 'talk' | 'video' | 'shop' | 'app';
export interface PageOneResult {
  is: PageOneTile;
  host: string;
  url: string;
  /** a page of the site itself */
  you?: true;
  /** its website's place among all of them; null: the map hasn't met it, or nobody links to it */
  place: number | null;
}

/**
 * A screen of the dashboard. The names are its own (router.ts): one it doesn't have fails the dashboard's
 * type check.
 */
export interface WeekGo {
  view: 'seo' | 'grow' | 'audit' | 'behaviour' | 'settings';
  params?: Record<string, string>;
}

/** The screens an answer leads to: where its numbers are, or what it waits for. */
export const WEEK_GO = {
  google: { view: 'seo' },
  place: { view: 'grow', params: { tab: 'rankings' } },
  named: { view: 'grow', params: { tab: 'answers' } },
  links: { view: 'grow', params: { tab: 'domain' } },
  old: { view: 'audit' },
  made: { view: 'audit' },
  after: { view: 'behaviour' },
  build: { view: 'grow', params: { tab: 'keywords' } },
  connect: { view: 'grow', params: { tab: 'connect' } },
  check: { view: 'grow', params: { tab: 'fixes' } },
  install: { view: 'settings', params: { tab: 'install' } },
} satisfies Record<LookId | 'connect' | 'check' | 'install', WeekGo>;

export interface WeekLook {
  id: LookId;
  /** the question, as a person would ask it */
  asks: string;
  state: LookState;
  /** the answer in two or three words, for the tape */
  short: string;
  /** the answer in one sentence, from the site's own numbers */
  says: string;
  /** one more thing worth knowing */
  more: string | null;
  picture: LookPicture | null;
  /** off: what it waits for */
  needs?: 'google' | 'questions' | 'check' | 'visits';
  /** where the numbers behind it are */
  go: WeekGo;
  /** the rules it rests on, each with the page that says so */
  because: Array<{ grade: string; says: string; url: string }>;
  /** why it matters more than usual this week */
  now: string | null;
}

/** What a job is judged by later, as it stood when the job was given. `less`: smaller is better. */
export interface WeekMeasure {
  what: 'place' | 'clicks' | 'presses' | 'left' | 'named' | 'copies' | 'links' | 'shut';
  of: string;
  was: number;
  less: boolean;
}

export interface WeekJob {
  /** the same job keeps its id from week to week */
  id: string;
  look: LookId;
  title: string;
  why: string;
  /** what it can win, only when this site's own numbers can say */
  win: string | null;
  /** the whole request, for the owner's AI */
  how: string;
  page?: string;
  effort: string;
  measure: WeekMeasure;
}

/** `seen`: nobody pressed Done; a later check of the site showed it was done. */
export type WeekAnswer = { what: 'ai' | 'done'; at: number; seen?: true };

/** A job from an earlier week, and what came of it. */
export interface WeekResult {
  week: string;
  title: string;
  look: LookId;
  /** YYYY-MM-DD the owner said it was done */
  done: string;
  was: number;
  now: number | null;
  what: WeekMeasure['what'];
  /** early: too few days have passed to judge. better, worse and same only after that. */
  verdict: 'better' | 'worse' | 'same' | 'early' | 'unknown';
  says: string;
}

export interface SiteWeek {
  v: 1;
  week: string;
  /** when it was worked out, ms */
  at: number;
  /**
   * what Google is doing, in one or two sentences, and its updates of the last twelve weeks. unknown: its
   * status page couldn't be read for two days.
   */
  google: {
    state: 'moving' | 'settling' | 'quiet' | 'unknown';
    says: string;
    coming: { name: string; said: string; about: string | null; url: string } | null;
    updates: Array<{ name: string; start: string; end: string | null; url: string }>;
  };
  looks: WeekLook[];
  job: WeekJob | null;
  answer: WeekAnswer | null;
  /** another job is ready behind this one */
  more: boolean;
  results: WeekResult[];
  /** the weeks before, newest first: their states, their job and how it turned out, to look back on */
  before: Array<{
    week: string;
    states: Partial<Record<LookId, LookState>>;
    job: string | null;
    done: boolean;
    came: WeekResult['verdict'] | null;
  }>;
  /** the rulebook this week: how many rules count, and what we changed our mind about in a month */
  rules: { counting: number; changed: Array<{ was: string; now: string }> };
  /** what Google and Bing wrote lately that touches most websites, newest first. Their words, their links. */
  news: Array<{ date: string; from: 'Google' | 'Bing'; title: string; url: string }>;
}

/** The look the week is about: the one with the job, else the first that isn't good. */
export const weekLook = (w: Pick<SiteWeek, 'looks' | 'job'>): LookId =>
  w.job?.look ?? w.looks.find((l) => l.state === 'act')?.id ?? w.looks.find((l) => l.state !== 'good')?.id ?? 'google';
