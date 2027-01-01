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

interface NameCheck {
  at: number;
  name: string;
  market: string;
  exact: SpellingResult | null;
  variants: SpellingResult[];
  instead: string | null;
  failed: boolean;
}

export const NAME_FRESH_MS = 30 * 60_000;
const VARIANTS = 8;

const kept = new Map<string, NameCheck>();
const running = new Map<string, Promise<NameCheck>>();
const keyOf = (siteId: string, name: string, market: string) => `${siteId}|${compactName(name)}|${market}`;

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

export async function settled(site: Site, name: string, market: string): Promise<NameCheck | null> {
  await running.get(keyOf(site.id, name, market));
  return kept.get(keyOf(site.id, name, market)) ?? null;
}

export function forgetName(siteId?: string): void {
  for (const k of [...kept.keys()]) if (!siteId || k.startsWith(`${siteId}|`)) kept.delete(k);
}
