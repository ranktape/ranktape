/**
 * Websites that said yes to Google and whose proof isn't on them yet. We look by ourselves, so nobody has to
 * come back and press Check: often while they are at it, and less and less after that. Kept in memory and
 * read back when the server starts (proofs.ts).
 */
export interface Waiting {
  /** when Google gave the proof */
  asked: number;
  /** when we looked last */
  looked: number;
}
export const waiting = new Map<string, Waiting>();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** After this the owner has given up or forgotten: Check still works, and so does their AI. */
export const GIVE_UP = 21 * DAY;

export function nextLook(w: Waiting): number {
  const age = w.looked - w.asked;
  return w.looked + (age < HOUR ? 2 * MINUTE : age < DAY ? 15 * MINUTE : 4 * HOUR);
}
