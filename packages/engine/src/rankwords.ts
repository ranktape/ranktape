import { afterLive, pageArg, sayable } from './pagewords';
import { KEEP_RULES, OUTSIDE_WORDS, SOURCED } from './rules';

export const PLACES_ARE =
  "A place is the order of the results when your AI ran the search, in the search it used. It is not Google's own number, and it says nothing about how many people a place brings.";

const PLACE_NOTE =
  "The place is the order of the results in that search when it was looked up. It is not Google's own number, and another search tool can order them differently.";

export interface RankAsked {
  query: string;
  place: number | null;
  page: string | null;
  engine: string;
  top: Array<{ place: number; host: string; you: boolean }>;
}

const hostWord = (host: string): string =>
  [...host]
    .filter((ch) => /[\p{L}\p{N}.-]/u.test(ch))
    .slice(0, 80)
    .join('');

const listed = (names: string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export const rankHasWork = (r: Pick<RankAsked, 'place'>): boolean => r.place !== 1;

export function rankPrompt(domain: string, r: RankAsked): string {
  const q = sayable(r.query, 120);
  if (!q || !rankHasWork(r)) return '';
  const used = sayable(r.engine, 40) || 'a web search';
  const above = r.top
    .filter((t) => !t.you && (r.place === null || t.place < r.place))
    .map((t) => hostWord(t.host))
    .filter(Boolean);
  const names = listed([...new Set(above)].slice(0, 3));
  const page = r.place !== null && r.page ? pageArg(r.page) : '';
  if (r.place === null) {
    return [
      `On ${domain}, for the search "${q}": no page of mine is among the first ten results in ${used}.${names ? ` The first ones are from ${names}.` : ''}`,
      `First look in my code for a page that already answers this search. If there is one, run \`ranktape grow brief "${q}" --page <its address>\` and improve that page. If there is none, run \`ranktape grow brief "${q}"\` and show me an outline of one new page before you write it. The brief reads the first pages and prints what they cover, the questions they answer and the sources they rest on.`,
      `Write in my own words and with my own facts. Never copy their text. ${KEEP_RULES} ${SOURCED} ${OUTSIDE_WORDS} ${PLACE_NOTE}`,
      afterLive(),
    ].join('\n\n');
  }
  return [
    `On ${domain}, for the search "${q}": ${page ? `my page ${page}` : 'my site'} is at place ${r.place} of the first ten results in ${used}.${names ? ` Above it: ${names}.` : ''}`,
    `Start with \`ranktape grow brief "${q}"${page ? ` --page ${page}` : ''}\`: it reads the pages above mine and prints what they cover, the questions they answer, what my page leaves out and the sources they rest on. Then improve my page: answer the search in its first lines and add what is missing.`,
    `Write in my own words and with my own facts. Never copy their text. ${KEEP_RULES} ${SOURCED} ${OUTSIDE_WORDS} ${PLACE_NOTE}`,
    afterLive(),
  ].join('\n\n');
}
