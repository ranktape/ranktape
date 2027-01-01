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

export const wordsThatCount = (s: string): string[] => [...new Set(wordsIn(s).filter((w) => !FILLER.has(w)))];
export const stemsIn = (s: string): Set<string> => new Set(wordsIn(s).map(stem));
export const keyWords = (s: string): Set<string> => new Set(wordsThatCount(s).map(stem));

export function touches(a: string, b: string): boolean {
  const [x, y] = [keyWords(a), keyWords(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return both > 0 && both >= Math.min(2, x.size, y.size);
}
