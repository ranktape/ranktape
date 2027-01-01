export interface Waiting {
  asked: number;
  looked: number;
}
export const waiting = new Map<string, Waiting>();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const GIVE_UP = 21 * DAY;

export function nextLook(w: Waiting): number {
  const age = w.looked - w.asked;
  return w.looked + (age < HOUR ? 2 * MINUTE : age < DAY ? 15 * MINUTE : 4 * HOUR);
}
