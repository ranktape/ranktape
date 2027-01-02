export type Stage = 'unknown' | 'known' | 'read' | 'kept' | 'stopped';

/**
 * Which of the four stops a page stands at: found by us, known to Google, read by it, in it. Its square has
 * that stop's colour everywhere.
 */
export const stopOf = (s: Stage | null): number =>
  s === 'known' ? 1 : s === 'read' || s === 'stopped' ? 2 : s === 'kept' ? 3 : 0;
export const tileOf = (s: Stage | null): number | 'held' => (s === 'stopped' ? 'held' : stopOf(s));

export interface AskData {
  now: Array<{ path: string; href: string; people: number; stage: Stage | null }>;
  asked: Array<{ path: string; at: number; came: number | null; stage: Stage | null }>;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "in 3 hours", "in 2 days": how long Google took to come. */
export function took(ms: number): string {
  if (ms < HOUR) return 'within the hour';
  const [n, word] = ms < 2 * DAY ? [Math.round(ms / HOUR), 'hour'] : [Math.round(ms / DAY), 'day'];
  return `in ${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The same, as short as a column wants it: "44 h", "3 d". */
export const tookShort = (ms: number): string =>
  ms < HOUR ? '<1 h' : ms < 2 * DAY ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / DAY)} d`;

/** What became of one page the owner asked Google to look at. Only what Google told us. */
export function cameOf(a: AskData['asked'][number], now: number): string {
  if (a.stage === 'kept') return a.came === null ? 'In Google' : `In Google. It came ${took(a.came)}`;
  if (a.came !== null) return `Google came ${took(a.came)}, and hasn’t kept it yet`;
  return now - a.at < DAY ? 'Asked today' : 'Google hasn’t come yet';
}

/** The line over them all. */
export function askedLine(asked: AskData['asked']): string {
  const kept = asked.filter((a) => a.stage === 'kept').length;
  if (kept) return `${kept} of ${asked.length} you asked for ${kept === 1 ? 'is' : 'are'} in Google`;
  const came = asked.filter((a) => a.came !== null).length;
  return came
    ? `Google came for ${came} of ${asked.length}`
    : `Asked for ${asked.length === 1 ? '1 page' : `${asked.length} pages`}`;
}
