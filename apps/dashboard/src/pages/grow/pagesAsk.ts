import { pagePrompt, pagesPrompt } from '@ranktape/engine/pagewords';
import type { PageSaid } from './trafficTypes';

export const FITS = 3800;
const MOST = 25;

export const runnable = (text: string, cli: string): string => text.replaceAll('`ranktape ', `\`${cli} `);

export const askForOne = (domain: string, cli: string, page: PageSaid): string =>
  runnable(pagePrompt(domain, page), cli);

export function askForSeveral(domain: string, cli: string, pages: PageSaid[]): string {
  let n = Math.min(MOST, pages.filter((p) => p.who !== 'none').length);
  let text = runnable(pagesPrompt(domain, pages, { max: n }), cli);
  while (text.length > FITS && n > 1) text = runnable(pagesPrompt(domain, pages, { max: --n }), cli);
  return text;
}
