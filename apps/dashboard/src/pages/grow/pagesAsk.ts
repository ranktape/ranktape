import { pagePrompt, pagesPrompt } from '@ranktape/engine/pagewords';
import type { PageSaid } from './trafficTypes';

/**
 * The request an owner hands to their AI for one page, or for the pages behind one step of "Where pages
 * stop". Built from the same words the command line prints, so the screen and the terminal never say
 * different things.
 */

/**
 * A job on an AI's list keeps 4,000 characters. The request drops pages from the end before it would lose its
 * rules.
 */
export const FITS = 3800;
const MOST = 25;

/** As an AI can paste it: the server says what the command is really called. */
export const runnable = (text: string, cli: string): string => text.replaceAll('`ranktape ', `\`${cli} `);

export const askForOne = (domain: string, cli: string, page: PageSaid): string =>
  runnable(pagePrompt(domain, page), cli);

export function askForSeveral(domain: string, cli: string, pages: PageSaid[]): string {
  let n = Math.min(MOST, pages.filter((p) => p.who !== 'none').length);
  let text = runnable(pagesPrompt(domain, pages, { max: n }), cli);
  while (text.length > FITS && n > 1) text = runnable(pagesPrompt(domain, pages, { max: --n }), cli);
  return text;
}
