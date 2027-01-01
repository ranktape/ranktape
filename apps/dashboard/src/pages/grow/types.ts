import type { Comparison } from '@ranktape/engine/compare';
import type { Report } from '@ranktape/engine/types';
import type { DoorCheck, DoorRow } from '@ranktape/shared/src/doors';

export type { Comparison, DoorCheck, DoorRow, Report };
export type { Check, Keyword, Rival, SectionId, SpellingResult } from '@ranktape/engine/types';
export type RankedFix = Report['fixes'][number];

export type GrowGoal = 'google' | 'ai';

export interface TestSummary {
  id: string;
  score: number;
  local: boolean;
  source: string;
  at: number;
  sections: Array<{ id: string; score: number | null }>;
  fixes: number;
  pages: number;
}

export interface AgentEvent {
  id: number;
  run_id: string;
  kind: string;
  text: string;
  detail: string;
  at: number;
}

export interface AgentNote {
  id: string;
  run_id: string | null;
  author: 'owner' | 'agent' | 'rules';
  rule: string;
  text: string;
  at: number;
  read_at: number | null;
}

export interface RunSummary {
  id: string;
  agent: string;
  goal: string;
  status: 'running' | 'done' | 'stopped';
  started_at: number;
  ended_at: number | null;
  score_start: number | null;
  score_end: number | null;
}

export interface AgentRun extends RunSummary {
  summary: string;
  last_at: number;
  quiet: boolean;
  events: AgentEvent[];
  notes: AgentNote[];
}

export interface Deploy {
  id: string;
  source: 'tracker' | 'cli' | 'agent';
  sha: string;
  message: string;
  url: string;
  page: string;
  pages?: string[];
  at: number;
}

export type PageState = 'waiting' | 'ok' | 'broken' | 'moved' | 'hidden';

export interface SitemapPage {
  path: string;
  state: PageState;
  code: number;
  google: 'unknown' | 'listed' | 'not-listed';
  why?: string;
  since?: number;
}

export interface SitemapCheck {
  state: 'running' | 'done' | 'failed';
  error?: string;
  startedAt: number;
  finishedAt: number | null;
  found: boolean;
  sources: string[];
  problems: string[];
  total: number;
  checked: number;
  pages: SitemapPage[];
  missing: string[];
  robotsPoints: boolean;
  comparedAt?: number;
  gone?: Array<{ path: string; at: number }>;
  shut?: { at: number; why: string };
  bing: { ready: boolean; told: number; waiting: number };
  google: {
    connected: boolean;
    canSubmit: boolean;
    property: string | null;
    sitemap: {
      submitted: boolean;
      lastSubmitted: string | null;
      lastRead: string | null;
      pending: boolean;
      errors: number;
      warnings: number;
    } | null;
    inspected: number;
    listed: number;
    consoleUrl: string | null;
  };
}

export interface TestJob {
  siteId: string;
  startedAt: number;
  step: string;
  detail: string;
  done?: number;
  of?: number;
}

export interface ImpactSide {
  visitors: number;
  google: number;
  aiAnswers: number;
  revenue: number;
  clicks: number;
  impressions: number;
}

export interface Impact {
  since: number;
  days: number;
  tooEarly: boolean;
  before: ImpactSide;
  after: ImpactSide;
  hasSearchConsole: boolean;
  searchDays: number;
}

export interface GrowData {
  goals: GrowGoal[];
  tests: TestSummary[];
  latest: { id: string; at: number; report: Report } | null;
  job: TestJob | null;
  shut?: { at: number; why: string } | null;
  run: AgentRun | null;
  runs: RunSummary[];
  deploys: Deploy[];
  sitemap: SitemapCheck | null;
  doors: DoorCheck | null;
  loop?: {
    map: { at: number; areas: number; rivals: number; stale: boolean; by: string | null } | null;
    found: { search: number | null; ai: number | null; searchBefore: number | null; aiBefore: number | null };
  };
}

export type GrowTab =
  | 'setup'
  | 'week'
  | 'look'
  | 'spots'
  | 'traffic'
  | 'rankings'
  | 'connect'
  | 'searches'
  | 'keywords'
  | 'links'
  | 'answers'
  | 'checkout'
  | 'fixes'
  | 'google'
  | 'ai'
  | 'name'
  | 'rivals'
  | 'rewind'
  | 'domain'
  | 'compare'
  | 'agent'
  | 'launch'
  | 'idea'
  | 'campaigns'
  | 'report';

export type Verdict = 'helped' | 'hurt' | 'no_change' | 'too_early' | 'too_few';

export interface ResultTotals {
  visits: number;
  google: number;
  ai: number;
  money: number;
}

export interface ResultCheckpoint {
  days: 7 | 14 | 28;
  verdict: Verdict;
  ready_on: string;
  before: ResultTotals | null;
  after: ResultTotals | null;
  change: number | null;
  estimate: number | null;
  smallest: number | null;
  control: 'pages' | 'past' | null;
  clear_on_day: number | null;
  normal: { expected: number; band: number; pairs: number } | null;
  overlaps: number;
  google: Array<{ name: string; start: string; end: string | null; url: string }>;
  said: string;
}

export interface ChangeResult {
  day: string;
  at: number;
  what: string[];
  ids: string[];
  pages: string[];
  checkpoints: ResultCheckpoint[];
  so_far: { day: number; verdict: Exclude<Verdict, 'too_early'>; estimate: number; smallest: number } | null;
}

export type SeenState = 'seen' | 'not_yet' | 'unknown';

export interface SeenMark {
  engine: 'chatgpt' | 'claude' | 'perplexity' | 'google';
  name: string;
  org: string;
  state: SeenState;
  at: number | null;
  days_after: number | null;
  by: 'crawler' | 'live' | null;
  reads: number;
  last_before: number | null;
  label: string;
  usual: { days: number; over: boolean } | null;
}

export interface PageSeen {
  page: string;
  since: number;
  marks: SeenMark[];
  say: string;
}

export interface ReleasePrediction {
  id: string;
  measure: 'page_visits' | 'google' | 'ai' | 'sales';
  direction: 'up' | 'down';
  size: number;
  page: string;
  days: 7 | 14 | 28;
  author: 'owner' | 'agent';
  at: number;
  hash: string;
  intact: boolean;
  words: string;
  grade: 'right' | 'wrong' | 'cant_tell';
  why: string;
  before: number | null;
  after: number | null;
  change: number | null;
  ready_on: string | null;
}

export interface Release {
  day: string;
  at: number;
  ids: string[];
  pages: PageSeen[];
  blind: string;
  predictions: ReleasePrediction[];
}
