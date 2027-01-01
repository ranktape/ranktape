export type LookId = 'google' | 'place' | 'named' | 'links' | 'old' | 'made' | 'after' | 'build';
export const LOOK_ORDER: LookId[] = ['google', 'place', 'named', 'links', 'old', 'made', 'after', 'build'];

export type LookState = 'good' | 'act' | 'wait' | 'off' | 'unread';

export type LookPicture =
  | {
      kind: 'google';
      weeks: Array<{ from: string; clicks: number }>;
      updates: Array<{ name: string; start: string; end: string | null }>;
    }
  | {
      kind: 'place';
      steps: Array<{ now: number; before: number }>;
      next: { q: string; place: number; into: string } | null;
    }
  | {
      kind: 'named';
      asked: number;
      you: { name: string; n: number };
      apps: Array<{ name: string; asked: number; n: number }>;
      others: Array<{ name: string; n: number }>;
    }
  | {
      kind: 'links';
      of: number;
      place: number | null;
      before: number | null;
      rivals: Array<{ name: string; host: string; place: number }>;
      next: { name: string; place: number } | null;
    }
  | { kind: 'old'; read: number; pages: Array<{ path: string; says: string; line: string | null }> }
  | { kind: 'made'; read: number; groups: number[] }
  | { kind: 'after'; came: number; stayed: number; looked: number | null; paid: number | null }
  | {
      kind: 'build';
      q: string;
      word: BuildWord;
      people: { n: number; as: 'typed' | 'shown' } | null;
      tiles: PageOneResult[];
      map: { of: number; you: number | null } | null;
      at: number;
    };

export type BuildWord = 'calculator' | 'converter' | 'checker' | 'generator' | 'template';
export type PageOneTile = 'tool' | 'template' | 'list' | 'text' | 'talk' | 'video' | 'shop' | 'app';
export interface PageOneResult {
  is: PageOneTile;
  host: string;
  url: string;
  you?: true;
  place: number | null;
}

export interface WeekGo {
  view: 'seo' | 'grow' | 'audit' | 'behaviour' | 'settings';
  params?: Record<string, string>;
}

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
  asks: string;
  state: LookState;
  short: string;
  says: string;
  more: string | null;
  picture: LookPicture | null;
  needs?: 'google' | 'questions' | 'check' | 'visits';
  go: WeekGo;
  because: Array<{ grade: string; says: string; url: string }>;
  now: string | null;
}

export interface WeekMeasure {
  what: 'place' | 'clicks' | 'presses' | 'left' | 'named' | 'copies' | 'links' | 'shut';
  of: string;
  was: number;
  less: boolean;
}

export interface WeekJob {
  id: string;
  look: LookId;
  title: string;
  why: string;
  win: string | null;
  how: string;
  page?: string;
  effort: string;
  measure: WeekMeasure;
}

export type WeekAnswer = { what: 'ai' | 'done'; at: number; seen?: true };

export interface WeekResult {
  week: string;
  title: string;
  look: LookId;
  done: string;
  was: number;
  now: number | null;
  what: WeekMeasure['what'];
  verdict: 'better' | 'worse' | 'same' | 'early' | 'unknown';
  says: string;
}

export interface SiteWeek {
  v: 1;
  week: string;
  at: number;
  google: {
    state: 'moving' | 'settling' | 'quiet' | 'unknown';
    says: string;
    coming: { name: string; said: string; about: string | null; url: string } | null;
    updates: Array<{ name: string; start: string; end: string | null; url: string }>;
  };
  looks: WeekLook[];
  job: WeekJob | null;
  answer: WeekAnswer | null;
  more: boolean;
  results: WeekResult[];
  before: Array<{
    week: string;
    states: Partial<Record<LookId, LookState>>;
    job: string | null;
    done: boolean;
    came: WeekResult['verdict'] | null;
  }>;
  rules: { counting: number; changed: Array<{ was: string; now: string }> };
  news: Array<{ date: string; from: 'Google' | 'Bing'; title: string; url: string }>;
}

export const weekLook = (w: Pick<SiteWeek, 'looks' | 'job'>): LookId =>
  w.job?.look ?? w.looks.find((l) => l.state === 'act')?.id ?? w.looks.find((l) => l.state !== 'good')?.id ?? 'google';
