import { mentionsName } from '@ranktape/engine/text';
import type { SpellingResult } from './types';

const NAMES = { google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo' } as const;
type Engine = keyof typeof NAMES;

export interface Box {
  engine: Engine;
  name: (typeof NAMES)[Engine];
  offers: string[];
  you: string | null;
}

export function boxOf(s: Pick<SpellingResult, 'suggested'>, name: string): Box | null {
  const boxes = (Object.keys(NAMES) as Engine[]).flatMap((engine): Box[] => {
    const all = s.suggested?.[engine] ?? [];
    if (!all.length) return [];
    const you = all.find((o) => mentionsName(o, name)) ?? null;
    const five = all.slice(0, 5);
    return [
      { engine, name: NAMES[engine], offers: you && !five.includes(you) ? [...five.slice(0, 4), you] : five, you },
    ];
  });
  return boxes.find((b) => b.you) ?? boxes[0] ?? null;
}

export function placeOf(box: Box | null, country: string): string {
  const name = box?.name ?? 'Google';
  return country && box?.engine !== 'duckduckgo' ? `${name} ${country}` : name;
}

export function googleOffers(
  check: { exact: Pick<SpellingResult, 'suggested'> | null; instead: string | null },
  name: string,
): string {
  const google = check.exact?.suggested?.google;
  if (!google) return '–';
  if (google.some((o) => mentionsName(o, name))) return 'Your name';
  return check.instead ? `"${check.instead}"` : 'Nothing';
}
