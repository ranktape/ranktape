import { meansOther, nobodySays, openness, type NeedSeen, type Opening } from '@ranktape/engine';
import type { Site } from '../db/app';
import { library } from '../grow/traffic';
import { limits } from '../lib/ratelimit';
import { publish } from '../live/live';

/**
 * Questions people type that no page standing there answers, kept for the dashboard and for a connected AI.
 * The looking is done on the owner's computer, by their own AI: here it is checked, kept and shown, widest
 * hole first. What comes in is a stranger's text until it has passed `keepUnanswered`.
 */
export class UnansweredError extends Error {}

const KEEP = 24;
const MOST_NEEDS = 6;
const MOST_PAGES = 12;

interface KeptHole {
  question: string;
  at: number;
  /** did people type it, or did an AI think it up? */
  typed: boolean;
  needs: NeedSeen[];
  pages: string[];
  /** pages that couldn't be opened: an answer may stand there */
  missed: number;
  /** your place among the results, or null */
  place: number | null;
  /** pages that mean the same thing by it, when that was asked */
  about: number | null;
}
interface Kept {
  holes: KeptHole[];
}
export interface HoleView extends KeptHole {
  /** how many of the needs nobody meets */
  open: number;
  /** most who type it mean something else */
  other: boolean;
}

const text = (v: unknown, most: number): string =>
  typeof v === 'string'
    ? v
        .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
        .trim()
        .slice(0, most)
    : '';
const address = (v: unknown): string => {
  const s = text(v, 500);
  return /^https?:\/\//i.test(s) && URL.canParse(s) ? s : '';
};
const count = (v: unknown, most: number): number =>
  Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, most) : 0;

function holeIn(raw: unknown, typed: boolean, at: number): KeptHole | null {
  const o = (raw ?? {}) as Partial<Opening>;
  const question = text(o.question, 200);
  const pages = (Array.isArray(o.pages) ? o.pages : [])
    .map((p) => address((p as { url?: unknown } | null)?.url))
    .filter(Boolean)
    .slice(0, MOST_PAGES);
  if (question.length < 5 || o.failed || pages.length < 2) return null;
  const needs = (Array.isArray(o.needs) ? o.needs : []).slice(0, MOST_NEEDS).flatMap((n): NeedSeen[] => {
    const ask = text(n?.ask, 240);
    // Only a page that was read can have answered.
    const by = (Array.isArray(n?.by) ? n.by : [])
      .map((b) => ({ url: address(b?.url), words: text(b?.words, 300) }))
      .filter((b) => b.words && pages.includes(b.url));
    return ask ? [{ ask, by, yours: text(n?.yours, 300) || null }] : [];
  });
  if (needs.length < 2) return null;
  return {
    question,
    at,
    typed,
    needs,
    pages,
    missed: count(Array.isArray(o.missed) ? o.missed.length : 0, 20),
    place: count(o.place, 100) || null,
    about: o.about === null || o.about === undefined ? null : count(o.about, pages.length),
  };
}

/** What `ranktape unanswered` found. A question looked at again replaces what was known of it. */
export async function keepUnanswered(site: Site, raw: unknown, now = Date.now()): Promise<{ kept: number }> {
  const b = (raw ?? {}) as { typed?: unknown; openings?: unknown };
  const fresh = (Array.isArray(b.openings) ? b.openings.slice(0, 20) : [])
    .map((o) => holeIn(o, b.typed === true, now))
    .filter((h): h is KeptHole => h !== null);
  if (!fresh.length) throw new UnansweredError('That result could not be read. Update the command and run it again.');
  if (!limits.blindKeep.take(site.id))
    throw new UnansweredError('That is a lot of results in a short time. Try again in an hour.');
  const had = await library.read<Kept>(site.id, 'unanswered', { holes: [] });
  const same = (a: KeptHole, c: KeptHole) => a.question.toLowerCase() === c.question.toLowerCase();
  const holes = [...fresh, ...had.holes.filter((h) => !fresh.some((f) => same(f, h)))].slice(0, KEEP);
  await library.write(site.id, 'unanswered', { holes } satisfies Kept);
  publish(site.id, 'unanswered', { kept: fresh.length });
  return { kept: fresh.length };
}

/**
 * The holes, widest first; one that means something else to most people behind them, and what is answered
 * last.
 */
export async function unanswered(site: Site): Promise<HoleView[]> {
  const { holes } = await library.read<Kept>(site.id, 'unanswered', { holes: [] });
  const wide = (h: KeptHole) => (openness(h.needs) * h.pages.length) / (h.pages.length + h.missed);
  const seen = holes.map((h) => ({
    ...h,
    open: nobodySays(h).length,
    other: meansOther({ about: h.about, pages: h.pages.map((url) => ({ url, kind: 'page' as const })) }),
  }));
  return seen.sort(
    (a, b) =>
      Number(!a.open) - Number(!b.open) || Number(a.other) - Number(b.other) || wide(b) - wide(a) || b.at - a.at,
  );
}
