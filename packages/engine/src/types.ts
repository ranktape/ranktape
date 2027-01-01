import type { AgedReport } from './aged';
import type { OpenForm } from './forms';
import type { MadeReport } from './made';
export const SCHEMA = 1;

export type SectionId = 'found' | 'read' | 'named' | 'wanted' | 'chosen' | 'trusted';

export const SECTIONS: Record<SectionId, { title: string; question: string; weight: number }> = {
  found: { title: 'Found', question: 'Can Google and Bing find and list your pages?', weight: 25 },
  read: { title: 'Read', question: 'Can AI assistants read you and quote you?', weight: 20 },
  named: { title: 'Named', question: 'Do people reach you when they type your name, even misspelled?', weight: 15 },
  wanted: { title: 'Wanted', question: 'Do your pages use the words people actually search?', weight: 15 },
  chosen: { title: 'Chosen', question: 'Why would someone pick you over the others?', weight: 10 },
  trusted: { title: 'Trusted', question: 'Would a stranger believe you in five seconds?', weight: 15 },
};
export const SECTION_ORDER: SectionId[] = ['found', 'read', 'named', 'wanted', 'chosen', 'trusted'];

export type Status = 'pass' | 'warn' | 'fail' | 'info' | 'unknown';

export interface Evidence {
  url?: string;
  saw?: string;
}

export interface CodeFix {
  lang: string;
  file?: string;
  text: string;
}

export interface Fix {
  what: string;
  how: string;
  code?: CodeFix;
  effort: 'minutes' | 'hours' | 'days';
  speed: 'today' | 'days' | 'weeks';
  who: 'agent' | 'you';
  impact: 1 | 2 | 3;
}

export interface Check {
  id: string;
  section: SectionId;
  status: Status;
  weight: number;
  title: string;
  why: string;
  evidence?: Evidence[];
  fix?: Fix;
  sources?: string[];
}

export interface SectionScore {
  id: SectionId;
  title: string;
  question: string;
  score: number | null;
  passed: number;
  warned: number;
  failed: number;
  unknown: number;
}

export interface JsonLdItem {
  type: string;
  data: Record<string, unknown>;
}

export interface Heading {
  level: number;
  text: string;
}

export interface PageFacts {
  apart?: string[];
  url: string;
  finalUrl: string;
  status: number;
  ms: number;
  bytes: number;
  xRobots: string;
  contentType: string;
  title: string;
  description: string;
  robots: string;
  canonical: string;
  lang: string;
  viewport: boolean;
  h1: string[];
  headings: Heading[];
  subhead: string;
  ogTitle: string;
  ogImage: string;
  ogSiteName: string;
  twitterCard: string;
  favicon: string;
  generator: string;
  hreflangs: Array<{ lang: string; href: string }>;
  jsonLd: JsonLdItem[];
  jsonLdErrors: number;
  words: number;
  text: string;
  own?: string;
  links: Array<{ href: string; text: string; internal: boolean; place: 'nav' | 'footer' | 'main' }>;
  anchors?: string[];
  images: number;
  imagesNoAlt: number;
  insecure: number;
  openForms: OpenForm[];
  scripts: string[];
  styles: string[];
  heroCtas: string[];
  allCtas: number;
  questions: number;
  answered: number;
  stats: number;
  quotes: number;
  tables: number;
  lists: number;
  date: string;
  author: string;
  hasPrice: boolean;
  depth: number;
  unseen?: true;
  fromCopy?: true;
}

export type Engine = 'google' | 'bing' | 'duckduckgo';

export interface SpellingResult {
  typed: string;
  how: string;
  likely: number;
  suggested: Partial<Record<Engine, string[]>>;
  reachesYou: boolean;
  leadsTo: string;
  rank: number | null;
  topResult: string;
}

export interface TypoDomain {
  domain: string;
  taken: boolean | null;
  title?: string;
}

export interface BrandReport {
  name: string;
  writtenAs: string[];
  spellRisk: number;
  spellNotes: string[];
  exact: SpellingResult | null;
  variants: SpellingResult[];
  intents: Array<{ query: string; covered: boolean; page?: string }>;
  typoDomains: TypoDomain[];
  wikidata: { found: boolean; label?: string; description?: string } | null;
  alternateNames: string[];
  rankSource: string;
}

export interface Keyword {
  text: string;
  demand: number;
  fit: number;
  intent: 'buy' | 'compare' | 'learn' | 'brand' | 'other';
  engines: Engine[];
  page: string;
  suggestPage: string;
  reach: 'specialty' | 'wide';
  impressions?: number;
  clicks?: number;
  position?: number;
}

export interface KeywordReport {
  seeds: string[];
  keywords: Keyword[];
  questions: string[];
  gaps: string[];
  source: string;
}

export interface Rival {
  name: string;
  url: string;
  from: 'you' | 'site' | 'search' | 'suggest';
  yourPage?: string;
  reached: boolean;
  title: string;
  h1: string;
  description: string;
  hasPricing: boolean;
  priceSeen: string;
  comparePages: string[];
  words: number;
  proof: boolean;
}

export const RIVALS_VERSION = 2;

export interface RivalsReport {
  version?: number;
  rivals: Rival[];
  namesSeen: string[];
  onlyYou: string[];
  theyAllSay: string[];
  everyoneSays: string[];
  positioning: string;
}

export interface HumanReview {
  headline: string;
  subhead: string;
  whatItIs: { clear: boolean; partial: boolean; word: string };
  whoItsFor: { clear: boolean; word: string };
  emptyWords: string[];
  readingEase: number;
  mainButton: string;
  buttonIsClear: boolean;
  price: 'shown' | 'linked' | 'hidden';
  priceSeen: string;
  proof: string[];
  people: boolean;
  contact: boolean;
  legal: boolean;
  lastUpdated: string;
  review: string[];
  taglines: string[];
  routes: Array<{ path: string; why: string; have: boolean; page?: string }>;
}

export interface Stack {
  name: string;
  id: string;
  confidence: 'sure' | 'likely' | 'guess';
  signs: string[];
}

export interface Report {
  schema: number;
  tool: { name: string; version: string };
  id: string;
  url: string;
  host: string;
  startedAt: string;
  finishedAt: string;
  ms: number;
  local: boolean;
  context: SiteContext;
  told?: SiteContext;
  kind?: Kind;
  stack: Stack;
  score: number;
  sections: SectionScore[];
  checks: Check[];
  fixes: Array<Fix & { id: string; section: SectionId; title: string }>;
  brand: BrandReport;
  keywords: KeywordReport;
  rivals: RivalsReport;
  human: HumanReview;
  pages: Array<
    Pick<PageFacts, 'url' | 'status' | 'title' | 'description' | 'words' | 'h1' | 'depth' | 'ms' | 'anchors'>
  >;
  sitemap: { found: boolean; urls: number; sampled: number; healthy: number; sources: string[] };
  made?: MadeReport;
  aged?: AgedReport;
  limits: string[];
  unread?: true;
  agentTasks: AgentTask[];
  plan: PlanStep[];
  notes?: Note[];
}

export interface AgentTask {
  id: string;
  kind: 'search' | 'rivals';
  query: string;
  then: string;
}

export interface PlanStep {
  when: 'today' | 'this week' | 'this month';
  what: string;
  why: string;
  measure: string;
  who: 'agent' | 'you';
}

export interface SiteContext {
  brand?: string;
  oneLine?: string;
  category?: string;
  audience?: string;
  unique?: string[];
  rivals?: Array<string | { name: string; url?: string }>;
  keywords?: string[];
  countries?: string[];
  language?: string;
}

export interface Kind {
  text: string;
  from: 'you' | 'site';
  also: string[];
}

export interface Note {
  id: 'home' | 'words' | 'pages' | 'doors' | 'name' | 'kind' | 'searches' | 'rivals';
  tone: 'good' | 'gap' | 'fact';
  says: string;
  seen?: string[];
}

export interface ProgressEvent {
  step: string;
  detail?: string;
  done?: number;
  of?: number;
  note?: Note;
}

export const scoreOf = (
  r: { score: number; sections: Array<{ id: string; score: number | null }> } | null | undefined,
): number | null => (r && r.sections.some((s) => s.id !== 'found' && s.score !== null) ? r.score : null);
