export const HOLE = '[one real difference, in your own words]';

export const tidyLine = (line: string): string =>
  line
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!\s]+$/, '');

export function fillLine(text: string, line: string | null | undefined): string {
  const l = tidyLine(line ?? '');
  const first = /^\p{Lu}(?=\p{Ll})/u.test(l) ? l.charAt(0).toLowerCase() + l.slice(1) : l;
  return l ? text.replace(`because ${HOLE}`, () => `for one thing the others don't do: ${first}`) : text;
}
