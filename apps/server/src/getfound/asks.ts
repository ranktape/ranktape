import { inspectLink, library } from '../grow/traffic';
import type { Site } from '../db/app';
import type { MapPage, Stage } from './pages';

/**
 * "Request indexing", the one thing Google leaves to a person. There is no way for an app to ask it for an
 * ordinary page: Google's Indexing API is for job adverts and livestreams only. And Google takes only so many
 * requests a day for one website. So RankTape picks the few pages worth one, opens Google on that very page,
 * and then says what came of it.
 *
 * A page is worth asking for when nothing stands in its way and Google hasn't seen it as it is now. One that
 * Google read and put aside is not: asked again, it gets the same answer. It comes back here once its words
 * have changed.
 */
export const A_DAY = 10;
const DAY = 86_400_000;
/** Asked twice in this time says nothing new to Google. */
const NOT_AGAIN = 14 * DAY;
/** How long what came of it is told. */
const TOLD = 30 * DAY;

/** path → when the owner opened Google on it */
export type Asked = Record<string, number>;

export interface AskView {
  /** the pages to ask for now, best first */
  now: Array<{ path: string; href: string; people: number; stage: Stage | null }>;
  /**
   * those asked for in the last 30 days, newest first: how long until Google came, and whether it kept the
   * page
   */
  asked: Array<{ path: string; at: number; came: number | null; stage: Stage | null }>;
}

export function worthAsking(pages: MapPage[], asked: Asked, now: number): MapPage[] {
  const today = Object.values(asked).filter((at) => now - at < DAY).length;
  return pages
    .filter((p) => {
      const g = p.google;
      if (p.is !== 'ok' || !g || now - (asked[p.path] ?? 0) < NOT_AGAIN) return false;
      return (
        g.stage === 'unknown' ||
        g.stage === 'known' ||
        (g.stage === 'read' && Boolean(p.changed && g.read && p.changed > g.read))
      );
    })
    .sort(
      (a, b) =>
        Number(b.path === '/') - Number(a.path === '/') ||
        b.people - a.people ||
        b.since - a.since ||
        a.path.localeCompare(b.path),
    )
    .slice(0, Math.max(0, A_DAY - today));
}

export function whatCame(pages: MapPage[], asked: Asked, now: number): AskView['asked'] {
  const at = new Map(pages.map((p) => [p.path, p]));
  return Object.entries(asked)
    .filter(([path, when]) => now - when < TOLD && at.has(path))
    .sort((a, b) => b[1] - a[1])
    .map(([path, when]) => {
      const g = at.get(path)!.google;
      return { path, at: when, came: g?.read && g.read > when ? g.read - when : null, stage: g?.stage ?? null };
    });
}

export async function askView(
  site: Site,
  pages: MapPage[],
  property: string,
  origin: string,
  now = Date.now(),
): Promise<AskView> {
  const asked = await library.read<Asked>(site.id, 'asked', {});
  return {
    now: worthAsking(pages, asked, now).map((p) => ({
      path: p.path,
      href: inspectLink(property, origin + p.path),
      people: p.people,
      stage: p.google?.stage ?? null,
    })),
    asked: whatCame(pages, asked, now),
  };
}

/** The owner opened Google on this page. Old ones are let go, so the list never grows. */
export const noteAsked = (site: Site, path: string, now = Date.now()): Promise<void> =>
  library.inTurn(site.id, async () => {
    const had = await library.read<Asked>(site.id, 'asked', {});
    await library.write(site.id, 'asked', {
      ...Object.fromEntries(Object.entries(had).filter(([, at]) => now - at < 2 * TOLD)),
      [path]: now,
    });
  });
