import {
  brandReport,
  compactName,
  makeSuggester,
  mentionsName,
  type Fetcher,
  type SpellingResult,
} from '@ranktape/engine';
import type { Site } from '../db/app';
import { engineFetcher } from './fetcher';

/**
 * Your name, asked again now: what Google's search box (and Bing's and DuckDuckGo's) offers as someone types
 * the name and its likeliest misspellings, from the country most visitors come from. A test from days ago
 * said what the box offered then; this says what it offers today, and it is asked at most every half hour per
 * site.
 *
 * The box is one thing, the results another: a box that offers "clipton" while someone types "clipfen" says
 * nothing about where clipfen.com stands when they press Enter. Where it stands comes from Google's own
 * numbers or from a search the owner's AI looked up, never from a guess, and the screen keeps the two apart.
 */

interface NameCheck {
  /** when the search boxes answered */
  at: number;
  name: string;
  /** the country it was asked from, two letters; empty when the site has no visitors yet */
  market: string;
  exact: SpellingResult | null;
  variants: SpellingResult[];
  /** what Google's box offers instead of the name, when it doesn't offer the name itself */
  instead: string | null;
  /** no search box answered at all: say so, never "nobody suggests you" */
  failed: boolean;
}

export const NAME_FRESH_MS = 30 * 60_000;
const VARIANTS = 8;

const kept = new Map<string, NameCheck>();
const running = new Map<string, Promise<NameCheck>>();
const keyOf = (siteId: string, name: string, market: string) => `${siteId}|${compactName(name)}|${market}`;

/** What the box offers instead: its first offer that is neither what was typed nor the name. */
export function insteadOf(check: Pick<SpellingResult, 'typed' | 'suggested'> | null, name: string): string | null {
  const google = check?.suggested?.google ?? [];
  if (!check || google.some((s) => mentionsName(s, name))) return null;
  return google.find((s) => compactName(s) !== compactName(check.typed)) ?? null;
}

async function ask(site: Site, name: string, market: string, fetcher: Fetcher): Promise<NameCheck> {
  const suggest = makeSuggester(fetcher, { delayMs: 80, country: market || undefined });
  const b = await brandReport({
    name,
    host: site.domain,
    pages: [],
    suggest,
    search: null,
    searchSource: '',
    fetcher,
    resolve: null,
    variants: VARIANTS,
  });
  const answered = [b.exact, ...b.variants].some((v) => v && Object.keys(v.suggested ?? {}).length > 0);
  return {
    at: Date.now(),
    name,
    market,
    exact: b.exact,
    variants: b.variants,
    instead: insteadOf(b.exact, name),
    failed: !answered,
  };
}

/**
 * The last answer for this name and country, and whether a fresh one is on its way. Asking starts a new check
 * when the last one is older than half an hour; the screen asks again while `checking` is true.
 */
export function nameCheck(
  site: Site,
  name: string,
  market: string,
  fetcher: Fetcher = engineFetcher,
  now = Date.now(),
): { check: NameCheck | null; checking: boolean } {
  const key = keyOf(site.id, name, market);
  const have = kept.get(key) ?? null;
  if (have && now - have.at < NAME_FRESH_MS) return { check: have, checking: false };
  if (!running.has(key)) {
    const job = ask(site, name, market, fetcher)
      .then((c) => {
        // A failed ask keeps the last good answer, which still says when it was made.
        if (!c.failed || !kept.get(key)) kept.set(key, c);
        return c;
      })
      .catch((e) => {
        console.error('[name] check failed', site.domain, (e as Error).message);
        return null as unknown as NameCheck;
      })
      .finally(() => running.delete(key));
    running.set(key, job);
    if (kept.size > 2000) kept.clear();
  }
  return { check: have, checking: true };
}

/** Wait for a check already on its way (tests, and the first look at a site that was never checked). */
export async function settled(site: Site, name: string, market: string): Promise<NameCheck | null> {
  await running.get(keyOf(site.id, name, market));
  return kept.get(keyOf(site.id, name, market)) ?? null;
}

/** A website was deleted, or its name changed: nothing kept about it may be used again. */
export function forgetName(siteId?: string): void {
  for (const k of [...kept.keys()]) if (!siteId || k.startsWith(`${siteId}|`)) kept.delete(k);
}
