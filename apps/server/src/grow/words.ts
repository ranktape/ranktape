/** Words a search can drop without changing what it asks for. */
const FILLER = new Set([
  'a',
  'an',
  'the',
  'in',
  'on',
  'for',
  'to',
  'of',
  'and',
  'or',
  'with',
  'by',
  'at',
  'from',
  'is',
  'are',
  'do',
  'does',
  'how',
  'what',
  'which',
  'why',
  'when',
  'where',
  'who',
  'can',
  'i',
  'my',
  'me',
  'you',
  'your',
  'vs',
  'near',
  'best',
]);

/**
 * Plurals as their one: "invoices" is "invoice", "companies" is "company". Rough on purpose: never a wrong
 * miss on the common case.
 */
export const stem = (w: string) =>
  w.length > 4 && w.endsWith('ies')
    ? `${w.slice(0, -3)}y`
    : w.length > 3 && w.endsWith('s') && !w.endsWith('ss')
      ? w.slice(0, -1)
      : w;
const wordsIn = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .match(/[\p{L}\p{N}]+(?:[.'’-][\p{L}\p{N}]+)*/gu) ?? [];

/** The words that carry a text's meaning, as they stand in it. */
export const wordsThatCount = (s: string): string[] => [...new Set(wordsIn(s).filter((w) => !FILLER.has(w)))];
/** Every word of a text as its one, to look another text's words up in. */
export const stemsIn = (s: string): Set<string> => new Set(wordsIn(s).map(stem));
/** The words that carry its meaning, each as its one. */
export const keyWords = (s: string): Set<string> => new Set(wordsThatCount(s).map(stem));

/** Do two texts speak of the same thing? One word is enough when one of them has only one. */
export function touches(a: string, b: string): boolean {
  const [x, y] = [keyWords(a), keyWords(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return both > 0 && both >= Math.min(2, x.size, y.size);
}
