import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * now: what a person opening the dashboard sees first. soon: every other report. later: work nobody waits
 * for.
 */
export type Lane = 'now' | 'soon' | 'later';
const LANES: Lane[] = ['now', 'soon', 'later'];

/** How long a question may wait for its turn before it is turned away. */
const MOST_WAIT_MS: Record<Lane, number> = { now: 8_000, soon: 12_000, later: 60_000 };
/**
 * Past this many waiting, a new question is turned away at once: a line that long can't be served in time
 * anyway.
 */
const MOST_WAITING = 5_000;

export class TooBusy extends Error {
  constructor(lane: Lane) {
    super(`The database is busy (${lane} line full), ask again in a moment`);
    this.name = 'TooBusy';
  }
}

/**
 * The name the visit-saving path asks under. It is never held to a website's share: saving a visit comes
 * first.
 */
export const SAVING_VISITS = 'visits';

interface Asker {
  lane: Lane;
  /** Whose turn this is: a website's id, or one name for everything else. */
  site: string;
}
const askers = new AsyncLocalStorage<Asker>();

/** The line the work running now belongs in. */
export const laneNow = (): Lane => askers.getStore()?.lane ?? 'later';

/**
 * Runs `fn` (and every question it asks the database, however deep) as `who`. Outside of one, work is
 * background.
 */
export function asking<T>(who: Asker, fn: () => T): T {
  return askers.run(who, fn);
}

interface Waiter {
  site: string;
  go: () => void;
  away: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface Line {
  /** Waits for a turn, does the work, then hands the turn on. */
  turn<T>(work: () => Promise<T>): Promise<T>;
  stats(): { working: number; waiting: number; turnedAway: number };
}

export function makeLine(atOnce: number, mostWait = MOST_WAIT_MS, mostWaiting = MOST_WAITING, perSite = atOnce): Line {
  let working = 0;
  // Places each website holds now. A website at `perSite` waits even when places are free, so others can go
  // in.
  const holding = new Map<string, number>();
  const full = (site: string) => site !== SAVING_VISITS && (holding.get(site) ?? 0) >= perSite;
  const hold = (site: string) => {
    working++;
    holding.set(site, (holding.get(site) ?? 0) + 1);
  };
  const free = (site: string) => {
    working--;
    const n = (holding.get(site) ?? 1) - 1;
    if (n) holding.set(site, n);
    else holding.delete(site);
  };
  let waiting = 0;
  let turnedAway = 0;
  // Said in the log at most once a minute, so a rush shows up there without flooding it.
  let said = 0;
  let unsaid = 0;
  const away = () => {
    turnedAway++;
    unsaid++;
    if (Date.now() - said < 60_000) return;
    console.warn(
      `[line] the database was too busy: turned away ${unsaid} question(s) since the last note (working ${working}, waiting ${waiting})`,
    );
    said = Date.now();
    unsaid = 0;
  };
  // Per lane, the websites in the order of their turn, each with its own questions in the order they came.
  // Taking a question moves its website to the back, so websites alternate. A website holding its share is
  // skipped.
  const lines: Record<Lane, Map<string, Waiter[]>> = { now: new Map(), soon: new Map(), later: new Map() };

  const take = (): Waiter | undefined => {
    for (const lane of LANES) {
      const sites = lines[lane];
      for (const [site, list] of sites) {
        if (full(site)) continue;
        const w = list.shift()!;
        sites.delete(site);
        if (list.length) sites.set(site, list);
        return w;
      }
    }
    return undefined;
  };

  const handOn = (site: string) => {
    free(site);
    while (working < atOnce) {
      const w = take();
      if (!w) return;
      waiting--;
      clearTimeout(w.timer);
      hold(w.site);
      w.go();
    }
  };

  const wait = (who: Asker): Promise<void> =>
    new Promise<void>((go, fail) => {
      if (waiting >= mostWaiting) {
        away();
        fail(new TooBusy(who.lane));
        return;
      }
      const sites = lines[who.lane];
      const w: Waiter = {
        site: who.site,
        go,
        away: () => fail(new TooBusy(who.lane)),
        timer: setTimeout(() => {
          const list = sites.get(who.site);
          const i = list ? list.indexOf(w) : -1;
          if (i < 0) return;
          list!.splice(i, 1);
          if (!list!.length) sites.delete(who.site);
          waiting--;
          away();
          w.away();
        }, mostWait[who.lane]),
      };
      const list = sites.get(who.site);
      if (list) list.push(w);
      else sites.set(who.site, [w]);
      waiting++;
    });

  return {
    async turn<T>(work: () => Promise<T>): Promise<T> {
      const who = askers.getStore() ?? { lane: 'later', site: '' };
      // A free place with questions still waiting means every one of them belongs to a website at its share
      // (handOn fills free places with anyone else first), so a question from another website may go in at
      // once.
      if (working < atOnce && !full(who.site)) hold(who.site);
      else await wait(who);
      try {
        return await work();
      } finally {
        handOn(who.site);
      }
    },
    stats: () => ({ working, waiting, turnedAway }),
  };
}
