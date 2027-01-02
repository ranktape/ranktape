import type { Asked, FirstPage } from './rewind';

/**
 * The stairs: how many of a visitor's questions a first page answers, and how often launches that stood there
 * grew.
 *
 * Small products shown on Hacker News from 2019 to 2022, each one's first page read in an old copy of the web
 * from about a year later (Common Crawl), with the same reader that reads a first page today
 * (apps/server/src/rewind/front.ts). "Grew": two years after that copy, half as many websites or fewer were
 * better linked than it. "Sank": twice as many were, or it was gone. How it was done, and how we tried to
 * break it: site/research/launches.
 *
 * It says what came before, not what caused it.
 */
export const LAUNCHES = {
  read: 7540,
  /** who read them: READER in apps/server/src/rewind/front.ts, the same that reads a first page today */
  reader: 4,
  from: 2019,
  to: 2022,
  /**
   * By questions answered, 0 to 7 and more: of 100 launches how many stood here, and of 100 that did, how
   * many grew; and how many sank, of 100 that stood anywhere to begin with.
   */
  steps: [
    { stood: 12, grew: 8, sank: 45 },
    { stood: 19, grew: 9, sank: 39 },
    { stood: 18, grew: 12, sank: 31 },
    { stood: 15, grew: 16, sank: 30 },
    { stood: 11, grew: 17, sank: 30 },
    { stood: 8, grew: 21, sank: 22 },
    { stood: 7, grew: 26, sank: 21 },
    { stood: 10, grew: 33, sank: 16 },
  ],
  /**
   * For each question: of 100 launches how many answered it. And where it holds up, how many of 100 that did
   * grew, against those alike that didn't: as well known at the start, as much applause, as many pages and
   * words, in the same year.
   */
  asks: {
    prices: { had: 38, grew: 20, alike: 16 },
    compare: { had: 5 },
    tools: { had: 5 },
    how: { had: 11 },
    uses: { had: 8, grew: 29, alike: 23 },
    templates: { had: 7 },
    connects: { had: 6 },
    stories: { had: 13, grew: 27, alike: 21 },
    blog: { had: 44, grew: 22, alike: 18 },
    learn: { had: 15 },
    data: { had: 2 },
    docs: { had: 44, grew: 20, alike: 17 },
    new: { had: 7 },
    wishes: { had: 4 },
    api: { had: 23, grew: 23, alike: 18 },
    community: { had: 22, grew: 27, alike: 20 },
    partners: { had: 6, grew: 29, alike: 22 },
    about: { had: 48 },
  } as Record<string, { had: number; grew?: number; alike?: number }>,
} as const;

/** About a year old: copies from these months of its life are laid beside the launches. */
export const A_YEAR_IN: [from: number, to: number] = [9, 16];

/** The last step holds everybody who answers this many or more. */
export const TOP_STEP = LAUNCHES.steps.length - 1;
export const stepFor = (answered: number): number => Math.min(TOP_STEP, answered);
/** Of 100 launches, how many answered fewer questions than this. */
export const moreThan = (answered: number): number =>
  LAUNCHES.steps.slice(0, stepFor(answered)).reduce((n, s) => n + s.stood, 0);

export const answered = (front: FirstPage): number => front.asks.filter((a) => a.yours === 'said').length;

/**
 * What it takes to answer one: 3 is five minutes, a line or two; 2 is an afternoon, a part of the first page.
 * The rest is days.
 */
const QUICK: Record<string, number> = {
  prices: 3,
  about: 3,
  how: 2,
  docs: 2,
  uses: 2,
  stories: 2,
  connects: 2,
  compare: 2,
  community: 2,
};

/**
 * The questions it leaves open, the one to answer first at the top: a page that is there and only needs a
 * link, then what most launches had, which is what a small site can do. What came before growth counts
 * double, and what is quick comes sooner: a price is five minutes, an article is a day. Which of them fits is
 * for its maker to say.
 */
export function openAsks(front: FirstPage): Asked[] {
  const rank = (a: Asked) => {
    const n = LAUNCHES.asks[a.kind] ?? { had: 0 };
    return (a.yours === 'page' ? 1000 : 0) + n.had * (n.grew ? 2 : 1) * (QUICK[a.kind] ?? 1);
  };
  return front.asks.filter((a) => a.yours !== 'said').sort((a, b) => rank(b) - rank(a));
}

/** What to hand the owner's AI: answer one question of a stranger, in the smallest way that does. */
export function answerAsk(domain: string, a: Asked): string {
  return [
    `Somebody who has never heard of ${domain} opens its first page and asks: "${a.asks}"`,
    a.yours === 'page'
      ? `I have a page that answers it (${a.at}), but my first page doesn’t lead there. Put one link to it where a visitor looks for it: the menu, the foot of the page, or the part where the question comes up.`
      : 'My first page doesn’t answer it, and leads to no page that does. First tell me if a visitor of mine would really ask this. If not, stop there and say why. If so, answer it in the smallest way that does: a short part of the first page with its own heading, or one page with a link to it from there.',
    'Ask me for every fact you need. Never make up a price, a number, a customer or a promise. Keep my design exactly as it is. Work on a local branch and show me before it goes live.',
  ].join('\n\n');
}
