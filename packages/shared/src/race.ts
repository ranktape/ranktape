import type { Worth } from './worth';

/**
 * You and your rivals, search by search, as the server says it and the screen draws it. How each place is
 * known is part of the place: Google's own average, read from Google that day, or the last time it was seen,
 * with its date.
 */
export type Wants = 'learn' | 'compare' | 'buy' | 'find';

export type PlaceFrom = 'google' | 'looked' | 'seen';

export interface Seat {
  place: number;
  /** a path for you, a full address for them; '' when only the site was seen */
  page: string;
  from: PlaceFrom;
  /** when it was true (ms) */
  at: number;
  move?: 'up' | 'down' | 'new' | 'same';
}

export type Side = 'theirs' | 'behind' | 'ahead';

/** Why a search fits the product (server: grow/fit.ts). `with`: what it is about, or how many rivals. */
export interface Why {
  kind: 'yours' | 'about' | 'page' | 'both';
  with: string;
}

/** A site on page one that fewer and weaker websites link to than to yours (the map of the web, 0 to 100). */
export interface Smaller {
  host: string;
  place: number;
  page: string;
  strength: number;
  yours: number;
}

/** A page AI assistants opened to answer a question with the same words in it, in the last four weeks. */
export interface Cited {
  host: string;
  page: string;
  /** in so many of the answers to that question */
  times: number;
  of: number;
  question: string;
}

/** A search the owner took on, and what came of it. */
export interface Taken {
  q: string;
  /** the day it was taken on (ms) */
  at: number;
  /** its place then and now. null: not found */
  was: number | null;
  now: number | null;
  /** early: under four weeks ago, too soon to say. unknown: nobody has looked since */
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
  /** monthly searches, oldest first, at most 12, and the newest of those months (YYYY-MM) */
  months: number[];
  month: string | null;
  /** how many searches at least this hard you already hold page one for. null: how hard it is isn't known */
  held: number | null;
  /** page one is as hard as what you already hold: HELD_ENOUGH searches or more say so */
  reach: boolean;
  /** a page of yours that is already about this, so it is made better instead of written twice */
  page: string | null;
  /** what says that it is about your product; null: nothing does, or your product isn't known yet */
  why: Why | null;
  /**
   * on page one when it was read, with weaker links than yours: proof that it can be won. null: nobody, or it
   * isn't known
   */
  smaller: Smaller | null;
  /**
   * what it could bring here, from this website's own clicks and sales (worth.ts). null: not known, or
   * nothing to gain
   */
  worth: Worth | null;
  /**
   * a page that AI assistants read for the same question, by somebody who is neither you nor a rival: a place
   * to be named. null: none known
   */
  ai: Cited | null;
  /**
   * false: your product is known, and nothing says this search is about it. Folded away, never counted and
   * never suggested
   */
  fits: boolean;
}

export interface Racer {
  host: string;
  name: string;
  you: boolean;
  /** searches on page one, of those on the table with a known number of people */
  pageOne: number;
  /** people a month who search something this site is on page one for */
  people: number;
  /** when their searches were last read (ms). null: never, only what was looked up is known */
  at: number | null;
  /** how many searches they were seen in, all told */
  total: number | null;
}

export interface Race {
  racers: Racer[];
  rows: RaceRow[];
  sides: Record<Side, number>;
  /** the one to work on first */
  start: string | null;
  /** the three to work on, `start` first: each needs a page of its own */
  moves: string[];
  /** searches for someone's own name, left out: nobody wins those from the owner of the name */
  names: number;
  /**
   * searches they are found for that say nothing about your product: on the list after all others, in no
   * other count
   */
  unsure: number;
  more: number;
}

/** What the Rivals screen reads (server: grow/racing.ts). */
export interface RaceView extends Race {
  /** bought search data is on for this server */
  on: boolean;
  /** which Google: chosen by the owner, taken from where visitors come from, or where everybody starts */
  market: {
    country: string;
    name: string;
    language: string;
    languageName: string;
    from: 'you' | 'visitors' | 'start';
    words: string;
  };
  /** met often in searches that were looked up, and not on the track yet */
  suggest: Array<{ host: string; met: number }>;
  reading: boolean;
  waits: string[];
  /** why nothing more is being read, in one sentence */
  stopped: string | null;
  /** where the numbers came from */
  sources: string[];
  /** Search Console's own places for this site are in */
  search: boolean;
  /** the searches taken on before, newest first, and what came of them: misses too */
  taken: Taken[];
  /** rivals with only a page on somebody else's website, by name: nobody can say what that page is found for */
  homeless: string[];
}

/** How hard page one is, as a word. The number is the supplier's, 0 to 100; the word is ours, and only that. */
export const hardWord = (difficulty: number): 'Easy' | 'Fair' | 'Hard' | 'Very hard' =>
  difficulty <= 20 ? 'Easy' : difficulty <= 40 ? 'Fair' : difficulty <= 65 ? 'Hard' : 'Very hard';
