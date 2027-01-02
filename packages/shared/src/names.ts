/**
 * The real name someone probably meant: "sinnup" → "signup", "Sign Up" → "signup", "/thank-yuo" →
 * "/thank-you". Used when a goal never happens, so the owner (or their AI) gets the fix instead of a silent
 * zero.
 */
export interface Seen {
  name: string;
  count: number;
}

/** Case, spaces, dashes and underscores don't make a different event: "Sign_Up" and "signup" are one thing. */
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9/]+/g, '');

/** Edits between two words, a swap of neighbours counting as one ("yuo" → "you"). */
function edits(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 3) return 99;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) rows.push([i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = v;
    }
  }
  return rows[a.length]![b.length]!;
}

/**
 * The seen name closest to what was typed, or null when nothing is close enough to be a typo. Up to six
 * letters allow one slip, longer words two or three; a name that contains the other ("signup" inside "signup
 * completed") counts only when nothing closer exists, and not at all with parts: false. Ties go to the one
 * that happens most.
 */
export function closestName(typed: string, seen: Seen[], opts: { parts?: boolean } = {}): Seen | null {
  const t = plain(typed);
  if (!t) return null;
  // "signin" and "signup" are two real things, two letters apart: short words get one slip only.
  const allowed = t.length <= 6 ? 1 : t.length <= 10 ? 2 : 3;
  let best: { s: Seen; score: number } | null = null;
  for (const s of seen) {
    if (s.name === typed || !s.count) continue;
    const n = plain(s.name);
    if (!n) continue;
    let score = edits(t, n);
    if (score > allowed)
      score =
        opts.parts !== false && t.length >= 4 && n.length >= 4 && (n.includes(t) || t.includes(n)) ? allowed + 0.5 : 99;
    if (score === 99) continue;
    if (!best || score < best.score || (score === best.score && s.count > best.s.count)) best = { s, score };
  }
  return best?.s ?? null;
}
