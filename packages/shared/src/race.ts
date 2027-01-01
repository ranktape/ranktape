import type { Worth } from './worth';

export type Wants = 'learn' | 'compare' | 'buy' | 'find';

export type PlaceFrom = 'google' | 'looked' | 'seen';

export interface Seat {
  place: number;
  page: string;
  from: PlaceFrom;
  at: number;
  move?: 'up' | 'down' | 'new' | 'same';
}

export type Side = 'theirs' | 'behind' | 'ahead';

export interface Why {
  kind: 'yours' | 'about' | 'page' | 'both';
  with: string;
}

export interface Smaller {
  host: string;
  place: number;
  page: string;
  strength: number;
  yours: number;
}

export interface Cited {
  host: string;
  page: string;
  times: number;
  of: number;
  question: string;
}

export interface Taken {
  q: string;
  at: number;
  was: number | null;
  now: number | null;
  came: 'up' | 'down' | 'same' | 'early' | 'unknown';
}

export interface RaceRow {
  q: string;
  side: Side;
  you: (Seat & { shown?: number }) | null;
  rivals: Array<Seat & { host: string }>;
  volume: number | null;
  difficulty: number | null;
  cpc: number | null;
  wants: Wants | null;
  months: number[];
  month: string | null;
  held: number | null;
  reach: boolean;
  page: string | null;
  why: Why | null;
  smaller: Smaller | null;
  worth: Worth | null;
  ai: Cited | null;
  fits: boolean;
}

export interface Racer {
  host: string;
  name: string;
  you: boolean;
  pageOne: number;
  people: number;
  at: number | null;
  total: number | null;
}

export interface Race {
  racers: Racer[];
  rows: RaceRow[];
  sides: Record<Side, number>;
  start: string | null;
  moves: string[];
  names: number;
  unsure: number;
  more: number;
}

export interface RaceView extends Race {
  on: boolean;
  market: {
    country: string;
    name: string;
    language: string;
    languageName: string;
    from: 'you' | 'visitors' | 'start';
    words: string;
  };
  suggest: Array<{ host: string; met: number }>;
  reading: boolean;
  waits: string[];
  stopped: string | null;
  sources: string[];
  search: boolean;
  taken: Taken[];
  homeless: string[];
}

export const hardWord = (difficulty: number): 'Easy' | 'Fair' | 'Hard' | 'Very hard' =>
  difficulty <= 20 ? 'Easy' : difficulty <= 40 ? 'Fair' : difficulty <= 65 ? 'Hard' : 'Very hard';
