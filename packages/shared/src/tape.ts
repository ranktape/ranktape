/**
 * The web as a tape measure (the Domain screen, the first look): where a website stands on it. One length,
 * printed twice as on a real tape: how strong a domain is (0 to 100), and its place among all websites. Each
 * ten times fewer websites ahead is the same step, so both are one straight line.
 */

/** How strong the website at this place is, 0 to 100. */
export const strengthAt = (place: number, of: number): number =>
  100 * (1 - Math.log10(Math.max(1, place)) / Math.log10(of));

/** "10M", "100k", "1" */
export const shortPlace = (n: number): string => (n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}k` : String(n));

export interface Tick {
  /** 0 to 100 */
  at: number;
  /** 2: with a number beside it, 1: a longer line, 0: a short one */
  size: 0 | 1 | 2;
  label?: string;
}

/** The upper edge: a number at every ten times, and the eight lines between them where 2 to 9 times stand. */
export function placeTicks(of: number, to: number, fine = true): Tick[] {
  const out: Tick[] = [];
  for (let ten = 10 ** Math.floor(Math.log10(of)); ten >= 1; ten /= 10) {
    const at = strengthAt(ten, of);
    if (at <= to && at > 1.5) out.push({ at, size: 2, label: shortPlace(ten) });
    if (!fine) continue;
    for (let n = 2; n <= 9; n++) {
      const between = strengthAt(ten * n, of);
      if (ten * n < of && between > 0 && between <= to) out.push({ at: between, size: n === 5 ? 1 : 0 });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The lower edge: 1 to 100 by one, or by five where the tape is narrow. Its start is the end of the tape: no
 * line there.
 */
export function strengthTicks(to: number, step = 1): Tick[] {
  return Array.from({ length: Math.floor(to / step) }, (_, i): Tick => {
    const at = (i + 1) * step;
    return at % 10 === 0 ? { at, size: 2, label: String(at) } : { at, size: at % 5 === 0 ? 1 : 0 };
  });
}
