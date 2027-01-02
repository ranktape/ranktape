import type { Book } from './book';
import { chance, TOO_MANY, type Answer, type Ask, type Place, type Reading } from './read';

/**
 * Who links to a rival and not to you, from the book. Each site's rivals are looked up on their own pages, so
 * the work grows with the rivals asked about and not with the size of the web.
 */

/** Further down than this and hardly anybody visits it: not a place worth asking for a link. */
export const KNOWN = 5_000_000;
/**
 * Sites answered together: their lists are held in memory at once, and the places behind them read in one
 * walk.
 */
const TOGETHER = 100;

interface Page {
  count: number;
  from: number[];
}

/**
 * A place not to send anybody to for a link: it gives next to none beside what it gets. Medium is linked from
 * 441,606 websites and links to 43 on the map, Reddit from 700,948 to 416, Quora to none; a real directory
 * gives as much as it gets, or more. Companies like Stripe (0.8%) are left out with them: they link to hardly
 * anybody who asks.
 */
export const isQuiet = (links: number, gives: number): boolean => links >= 200 && gives < links * 0.02;

/**
 * Where people post, and the map sees next to none of what they link to. Some tell its reader to stay out,
 * others draw their pages in the browser. The few links it has from there are the company's own.
 */
const POSTS = new Set(
  `medium.com reddit.com quora.com x.com twitter.com linkedin.com facebook.com instagram.com threads.net threads.com tiktok.com youtube.com
  pinterest.com tumblr.com wordpress.com patreon.com ko-fi.com discord.com twitch.tv vk.com weibo.com snapchat.com producthunt.com indiehackers.com
  alternativeto.net capterra.com softwareadvice.com getapp.com yelp.com stackoverflow.com stackexchange.com disqus.com slideshare.net scribd.com
  dribbble.com behance.net bsky.app mastodon.social beacons.ai flipboard.com lobste.rs kickstarter.com gumroad.com etsy.com vimeo.com
  soundcloud.com spotify.com angel.co glassdoor.com npmjs.com note.com hackernoon.com`.split(/\s+/),
);
/**
 * Would the map miss a new link from there? Then nobody can say what it is worth. A company with few links
 * (Tailwind, Stripe) shows them all.
 */
export const hidesLinks = (host: string, links: number, gives: number): boolean =>
  POSTS.has(host) || (links >= 200 && gives < 20);

/**
 * Which of these are. Hardly any place far down has the thousands of links it takes: only those near the top
 * are read.
 */
async function quietOnes(book: Book, places: Array<{ id: number; rank: number; gives: number }>): Promise<Set<number>> {
  const out = new Set<number>();
  const seen = new Set<number>();
  for (const p of places) {
    if (seen.has(p.id) || p.rank > 300_000 || p.gives > 20_000) continue;
    seen.add(p.id);
    if (isQuiet((await book.links(p.id)).count, p.gives)) out.add(p.id);
  }
  return out;
}

export async function answerFromBook(
  book: Book,
  asks: Ask[],
  o: { most?: number; known?: number; together?: number; progress?: (done: number) => void } = {},
): Promise<Reading> {
  const most = o.most ?? 200;
  const known = o.known ?? KNOWN;
  const together = o.together ?? TOGETHER;
  const answers: Answer[] = [];
  for (let start = 0; start < asks.length; start += together) {
    const some = asks.slice(start, start + together);
    const ids = new Map<string, number | null>();
    const pages = new Map<number, Page>();
    for (const h of new Set(some.flatMap((a) => [a.own, ...a.rivals]))) {
      const id = await book.find(h);
      ids.set(h, id);
      if (id === null) continue;
      const { count, kept } = await book.links(id);
      pages.set(id, { count, from: kept.map((l) => l.id) });
    }
    interface Met {
      own: boolean;
      to: string[];
    }
    const met = some.map((a) => {
      const seen = new Map<number, Met>();
      const self = new Set(
        [a.own, ...a.rivals].map((h) => ids.get(h)).filter((x): x is number => typeof x === 'number'),
      );
      for (const h of new Set([a.own, ...a.rivals])) {
        const id = ids.get(h);
        if (typeof id !== 'number') continue;
        for (const from of pages.get(id)!.from) {
          // You and your rivals aren't places. For somebody else they may well be.
          if (self.has(from)) continue;
          const m = seen.get(from) ?? { own: false, to: [] };
          if (h === a.own) m.own = true;
          else m.to.push(h);
          seen.set(from, m);
        }
      }
      return seen;
    });
    const wanted = new Set<number>();
    for (const seen of met) for (const [id, m] of seen) if (!m.own) wanted.add(id);
    const [places, gives] = [await book.places([...wanted]), await book.gives([...wanted])];
    const chosen = met.map((seen) => {
      const list: Array<{ id: number; rank: number; gives: number; to: string[]; w: number }> = [];
      for (const [id, m] of seen) {
        if (m.own) continue;
        const rank = places.get(id)!;
        const g = gives.get(id)!;
        if (rank > known || g > TOO_MANY) continue;
        list.push({
          id,
          rank,
          gives: g,
          to: m.to,
          w: chance(
            { rank, gives: g },
            m.to.map((h) => pages.get(ids.get(h)!)!.count),
          ),
        });
      }
      return list.sort((x, y) => y.w - x.w || x.rank - y.rank).slice(0, most);
    });
    const names = await book.names([...new Set(chosen.flat().map((p) => p.id))]);
    const quiet = await quietOnes(book, chosen.flat());
    some.forEach((a, i) => {
      const seen = [...met[i]!.values()];
      answers.push({
        id: a.id,
        links: Object.fromEntries(
          [a.own, ...a.rivals].map((h) => [h, typeof ids.get(h) === 'number' ? pages.get(ids.get(h)!)!.count : null]),
        ),
        theirs: seen.filter((m) => !m.own).length,
        both: seen.filter((m) => m.own && m.to.length).length,
        yours: seen.filter((m) => m.own && !m.to.length).length,
        places: chosen[i]!.map(
          (p): Place => ({
            host: names.get(p.id)!,
            rank: p.rank,
            gives: p.gives,
            rivals: p.to,
            ...(quiet.has(p.id) ? { quiet: true } : {}),
          }),
        ),
      });
    });
    o.progress?.(Math.min(asks.length, start + together));
  }
  return { map: book.meta.map, sites: book.meta.sites, given: book.meta.links, answers };
}
