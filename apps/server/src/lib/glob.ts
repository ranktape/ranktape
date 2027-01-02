const LITERAL = 0;
const ONE = 1;
const STAR = 2;
const DEEP = 3;

export interface Glob {
  /** what each place in the pattern is */
  kind: Uint8Array;
  /** the character a literal place needs */
  char: Uint16Array;
  /** nothing but letters: compared in one step */
  plain: string | null;
}

export function compileGlob(pattern: string): Glob {
  const text = pattern.trim().slice(0, 300);
  const kind: number[] = [];
  const char: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '*') {
      let deep = false;
      while (text[i + 1] === '*') {
        deep = true;
        i++;
      }
      // Stars next to each other are one star: the wider of the two.
      const last = kind.length - 1;
      if (kind[last] === STAR || kind[last] === DEEP) kind[last] = deep || kind[last] === DEEP ? DEEP : STAR;
      else {
        kind.push(deep ? DEEP : STAR);
        char.push(0);
      }
    } else {
      kind.push(c === '?' ? ONE : LITERAL);
      char.push(c.charCodeAt(0));
    }
  }
  return {
    kind: Uint8Array.from(kind),
    char: Uint16Array.from(char),
    plain: kind.every((k) => k === LITERAL) ? text : null,
  };
}

/** How much work one address may cost across all of a site's patterns. Real patterns use a few hundred steps. */
const GLOB_BUDGET = 40_000;

/**
 * Does the whole text match? `budget.left` is shared between calls: when it runs out the answer is "no
 * match", so a pattern made to be slow only stops matching.
 */
export function globMatch(g: Glob, text: string, budget: { left: number } = { left: GLOB_BUDGET }): boolean {
  if (g.plain !== null) return g.plain === text;
  const n = g.kind.length;
  const SLASH = 47;
  // Every place in the pattern we could be at, after each character. A star also lets us stand just past it.
  let now = new Uint8Array(n + 1);
  let next = new Uint8Array(n + 1);
  let active: number[] = [];
  const reach = (set: Uint8Array, list: number[], i: number) => {
    while (i <= n && !set[i]) {
      set[i] = 1;
      list.push(i);
      if (i < n && (g.kind[i] === STAR || g.kind[i] === DEEP)) i++;
      else break;
    }
  };
  reach(now, active, 0);
  for (let t = 0; t < text.length; t++) {
    const c = text.charCodeAt(t);
    const after: number[] = [];
    budget.left -= active.length;
    if (budget.left < 0) return false;
    for (const i of active) {
      now[i] = 0;
      if (i === n) continue;
      const k = g.kind[i];
      if (k === LITERAL) {
        if (g.char[i] === c) reach(next, after, i + 1);
      } else if (k === ONE) reach(next, after, i + 1);
      else if (k === DEEP || c !== SLASH) reach(next, after, i);
    }
    if (!after.length) return false;
    active = after;
    [now, next] = [next, now];
  }
  return now[n] === 1;
}

/** A site's list of patterns, ready to ask "does any of them match this address?". */
export function globSet(patterns: string[]): (text: string) => boolean {
  const globs = patterns
    .slice(0, 50)
    .map(compileGlob)
    .filter((g) => g.kind.length > 0);
  return (text) => {
    const budget = { left: GLOB_BUDGET };
    const t = text.length > 500 ? text.slice(0, 500) : text;
    for (const g of globs) if (globMatch(g, t, budget)) return true;
    return false;
  };
}

/**
 * The "pages that show someone wants to buy" setting is a small pattern like `pricing|checkout|sign-?up`.
 * Only the parts that can never be slow are allowed: words, `|`, `( )`, `^ $`, `.`, and up to four `?`.
 * Returns what's wrong in plain words, or null when it's fine.
 */
export function keyPagesProblem(pattern: string): string | null {
  if (pattern.length > 300) return 'Keep it under 300 characters.';
  if (!/^[\p{L}\p{N}_\-/.|()^$? ]*$/u.test(pattern))
    return 'Use words separated by | like pricing|checkout|signup. Signs like * + { } \\ [ ] are not needed here.';
  if ((pattern.match(/\?/g) ?? []).length > 4) return 'Use at most four ? marks.';
  if (/\(\?|\?\?|\)\?|[|(^]\?|^\?/.test(pattern)) return 'A ? goes right after a letter, like sign-?up.';
  try {
    new RegExp(pattern);
  } catch {
    return 'That pattern is not complete. Try pricing|checkout|signup.';
  }
  return null;
}
