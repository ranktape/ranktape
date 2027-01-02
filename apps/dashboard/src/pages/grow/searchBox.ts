import { mentionsName } from '@ranktape/engine/text';
import type { SpellingResult } from './types';

/** The search boxes we ask, Google's first. */
const NAMES = { google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo' } as const;
type Engine = keyof typeof NAMES;

export interface Box {
  engine: Engine;
  name: (typeof NAMES)[Engine];
  offers: string[];
  /** the offer that is you, when it has one */
  you: string | null;
}

/**
 * Whose search box to show for a spelling: one that offers you, if any does, and Google's first. The offers,
 * the logo and the words under them then come from one search engine; "Offers you" beside another engine's
 * list is a riddle.
 */
export function boxOf(s: Pick<SpellingResult, 'suggested'>, name: string): Box | null {
  const boxes = (Object.keys(NAMES) as Engine[]).flatMap((engine): Box[] => {
    const all = s.suggested?.[engine] ?? [];
    if (!all.length) return [];
    const you = all.find((o) => mentionsName(o, name)) ?? null;
    // Five fit on the screen. The one that is you is always among them.
    const five = all.slice(0, 5);
    return [
      { engine, name: NAMES[engine], offers: you && !five.includes(you) ? [...five.slice(0, 4), you] : five, you },
    ];
  });
  return boxes.find((b) => b.you) ?? boxes[0] ?? null;
}

/** Where the answer on the screen came from: "Google India", "Bing India". DuckDuckGo isn't asked by country. */
export function placeOf(box: Box | null, country: string): string {
  const name = box?.name ?? 'Google';
  return country && box?.engine !== 'duckduckgo' ? `${name} ${country}` : name;
}

/** What Google's own box offers for the name: Google's answer only, never another box's under Google's name. */
export function googleOffers(
  check: { exact: Pick<SpellingResult, 'suggested'> | null; instead: string | null },
  name: string,
): string {
  const google = check.exact?.suggested?.google;
  if (!google) return '–';
  if (google.some((o) => mentionsName(o, name))) return 'Your name';
  return check.instead ? `"${check.instead}"` : 'Nothing';
}
