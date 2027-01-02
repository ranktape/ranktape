/**
 * The one thing in a ready-made message that only the owner knows: what theirs does that the others don't.
 * The engine leaves this hole (packages/engine/src/traffic.ts), the server fills it with a line already told
 * (night/pick.ts), and the morning card fills it while the owner types.
 */
export const HOLE = '[one real difference, in your own words]';

export const tidyLine = (line: string): string =>
  line
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!\s]+$/, '');

/**
 * "It might suit your readers because [hole]." → "It might suit your readers for one thing the others don't
 * do: …"
 */
export function fillLine(text: string, line: string | null | undefined): string {
  const l = tidyLine(line ?? '');
  // "I", "AI" and "PDF" keep their capitals; "Sends a reminder" doesn't.
  const first = /^\p{Lu}(?=\p{Ll})/u.test(l) ? l.charAt(0).toLowerCase() + l.slice(1) : l;
  return l ? text.replace(`because ${HOLE}`, () => `for one thing the others don't do: ${first}`) : text;
}
