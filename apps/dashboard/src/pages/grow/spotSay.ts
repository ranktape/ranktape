export interface Spot {
  search: string;
  often: 0 | 1 | 2 | 3 | null;
  sites: number | null;
  also?: string[];
  shown?: { times: number; place: number; page: string };
  paid?: true;
}
export interface Spots {
  thing: string;
  at: number;
  near: Spot[];
  open: Spot[];
  crowded: Spot[];
  buyers: Array<{ who: string; sales: number; visits: number }>;
  crawl: string;
  read: number;
}
export interface SpotsView {
  on: boolean;
  busy: boolean;
  why: string;
  things: string[];
  spots: Spots | null;
}

export function manyPages(n: number): string {
  const [by, word] = n >= 1e9 ? [1e9, 'billion'] : [1e6, 'million'];
  return `${(n / by).toFixed(n / by < 10 ? 1 : 0).replace(/\.0$/, '')} ${word}`;
}

export const count = (sites: number | null): string =>
  sites === null ? '?' : sites === 0 ? '0–2' : sites < 8 ? String(sites) : `${sites.toLocaleString('en-US')}+`;

export const saySites = (sites: number | null): string =>
  sites ? `${count(sites)} websites have this page.` : 'Two websites at the most have this page.';

export const typedSays = ['Nobody seems to type it', 'Typed a little', 'Typed often', 'Typed very often'] as const;

export function nth(place: number): string {
  const n = Math.round(place);
  const end = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${end}`;
}

export function headline(s: Pick<Spots, 'near' | 'open'>): string {
  const n = s.near.length + s.open.length;
  return n ? `${n} ${n === 1 ? 'search' : 'searches'} with room for you` : 'No open spot here';
}

export function spotPrompt(domain: string, cli: string, s: Spot): string {
  const who = / for (.+)$/.exec(s.search)?.[1] ?? 'the people who type this';
  const why = [
    s.shown
      ? `Google showed ${domain} for it ${s.shown.times} times in 90 days, in ${nth(s.shown.place)} place, with ${s.shown.page}, a page about something else.`
      : '',
    s.often ? `Google names it by itself when somebody types, so people look for it.` : '',
    s.sites
      ? `About ${count(s.sites)} websites have made a page for exactly this.`
      : 'Two websites at the most have made a page for exactly this.',
    s.paid ? `Customers like these have paid ${domain} before.` : '',
  ].filter(Boolean);
  return [
    `Make one page on ${domain} for the search “${s.search}”.`,
    `Why this one: ${why.join(' ')}`,
    s.also?.length
      ? `The same page should answer these too: ${s.also
          .slice(0, 5)
          .map((x) => `“${x}”`)
          .join(', ')}.`
      : '',
    [
      'In this order:',
      `1. Search for it yourself. If good pages for exactly this stand there already, tell me and stop: no count sees every page.`,
      `2. Ask me three things only I know about ${who}: what they do differently, one real case, one number. Without them, don't write it.`,
      `3. Write the page from my answers, in my design. Answer the search in its first lines. Don't take another page of ours and swap the customer's name: Google takes such pages out.`,
      `4. Check it: \`${cli} write <page> --query "${s.search}"\`. Link to it from a page people already visit.`,
    ].join('\n'),
    `Work on a branch, don't deploy, and make this one page only.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
