import type {
  AiSummary,
  DayRow,
  Fall,
  Fight,
  LadderRow,
  LinkTip,
  Mover,
  PushItem,
  Recommend,
  Rung,
  RungId,
  SearchChance,
  SerpRead,
  YourEvidence,
} from '@ranktape/engine/traffic';
import type { EvidenceBar, Source } from '@ranktape/engine/sources';
import type { LabKeyword, LabResult } from '@ranktape/engine/keywordlab';
import type { PageStage } from '@ranktape/engine/pagewords';

export type {
  DayRow,
  Fall,
  Fight,
  LabKeyword,
  LabResult,
  LadderRow,
  Mover,
  PushItem,
  Recommend,
  Rung,
  RungId,
  SearchChance,
  SerpRead,
};

export interface PageSaid {
  page: string;
  stage: PageStage;
  why: string;
  next: string;
  who: 'ai' | 'you' | 'both' | 'none';
  tool: string | null;
  fromAi: number;
  aiReads: number | null;
  aiReaders: string[];
}

export interface EarnedLink {
  url: string;
  by: 'you' | 'ai';
  item?: string;
  addedAt: number;
  checkedAt?: number;
  live?: boolean;
  named?: boolean;
  lostAt?: number;
}

export interface Tracked {
  keyword: string;
  position: number | null;
  change: number | null;
  source: string | null;
  lastDate: string | null;
  page: string | null;
  points: Array<{ date: string; position: number | null }>;
}

export interface TrafficJob {
  startedAt: number;
  step: string;
  done: number;
  of: number;
}

export interface TodayVisit {
  at: number;
  channel: 'organic_search' | 'ai_search';
  source: string;
  page: string;
  country: string;
  visitor: string;
}

export interface TodayRead {
  at: number;
  bot: string;
  org: string;
  purpose: string;
  path: string;
}

export interface Today {
  search: number;
  ai: number;
  visits: TodayVisit[];
  reads: { total: number; complete: boolean; by: Array<{ org: string; hits: number }>; latest: TodayRead[] } | null;
}

export interface TrafficView {
  domain: string;
  cli: string;
  brand: string;
  category: string;
  about: string;
  rivals: string[];
  hasTest: boolean;
  job: TrafficJob | null;
  researchedAt: number | null;
  today: Today;
  google: { source: string; property: string | null; at: number; lastDate: string | null } | null;
  signal: {
    headline: string;
    sub: string;
    sign: string | null;
    best: { page: string; from: number; to: number } | null;
    days: DayRow[];
    peak: number;
    totalClicks: number;
    strangerClicks: number;
    notes: Array<{ date: string; label: string }>;
  };
  fall: Fall | null;
  movers: { up: Mover[]; down: Mover[] };
  ladder: { rungs: Rung[]; rows: LadderRow[] };
  pagePlan?: {
    total: number;
    bringing: number;
    headline: string;
    stages: Array<{ id: PageStage; label: string; note: string; count: number }>;
    blind: string[];
    pages: PageSaid[];
  };
  plan: Array<Omit<PushItem, never> & { state: 'open' | 'done' | 'ai'; stateAt: number | null }>;
  searches: SearchChance[];
  fights: Fight[];
  linkTips: LinkTip[];
  recommend: Recommend[];
  links: {
    rows: EarnedLink[];
    live: number;
    lost: number;
    sent: Array<{ host: string; visitors: number }> | null;
    sentPeople?: number | null;
  };
  tracked: Tracked[];
  labs: Array<{ seed: string; at: number; found: number }>;
  ai: AiSummary & {
    visits: { visitors: number; engines: Array<{ name: string; visitors: number }> } | null;
  };
  serps: SerpRead[];
  briefs: Array<{
    query: string;
    at: number;
    page: string | null;
    pagesRead: number;
    sources: Source[];
    evidence: EvidenceBar | null;
    yours: YourEvidence | null;
    checkedAt?: number;
  }>;
  bought?: BoughtState;
}

interface BoughtState {
  on: boolean;
  stopped: string | null;
  weekly: string[];
  waiting: number;
  engine: string;
  numbers: string;
}

export interface GoogleLook {
  search: string;
  place: number | null;
  verdict: string;
  engine: string;
  looked_at: string;
  from: 'pool' | 'bought';
}
