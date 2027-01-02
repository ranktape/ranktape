import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { Mmdb } from './mmdb';

/**
 * One of DB-IP's free monthly lists (Creative Commons Attribution 4.0: the screens that show places link back
 * to DB-IP). It is fetched once a month by the live app, tried before it is trusted, and kept beside our
 * other files. A visitor's address is looked up in it here and goes nowhere. Without a list nothing is
 * guessed: whoever asks gets null.
 */
export interface Monthly {
  /** the open list, or null when there is none (yet) */
  list: () => Mmdb | null;
  /** which month's list is open, or null */
  from: () => string | null;
  /**
   * opens the newest list we have and fetches this month's when it is out; older ones are let go once a newer
   * one works
   */
  freshen: (now?: number) => Promise<string | null>;
  /** at the start, then every six hours: most of those find the month's list already there and ask nobody */
  start: () => () => void;
  /** opens a file, and throws when it doesn't know what everybody knows */
  open: (path: string) => Mmdb;
  /** tests bring their own list, or none */
  forTests: (made: Mmdb | null, m?: string) => void;
}

const FROM = process.env.PLACES_FROM || 'https://download.db-ip.com/free';
const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

export function monthly(o: { file: string; name: string; tag: string; check: (list: Mmdb) => void }): Monthly {
  const NAME = new RegExp(`^${o.file}-(\\d{4}-\\d{2})\\.mmdb$`);
  const fileOf = (month: string) => `${o.file}-${month}.mmdb`;
  const folder = () => join(config.dataDir, 'places');
  let list: Mmdb | null = null;
  let month = '';

  const open = (path: string): Mmdb => {
    const made = new Mmdb(Bun.mmap(path));
    o.check(made);
    return made;
  };
  const kept = (): string[] => {
    mkdirSync(folder(), { recursive: true });
    return readdirSync(folder())
      .map((f) => NAME.exec(f)?.[1])
      .filter((m): m is string => Boolean(m))
      .sort()
      .reverse();
  };
  const use = (m: string): void => {
    list = open(join(folder(), fileOf(m)));
    month = m;
  };

  /** Fetches one month's list. False when DB-IP has none for it yet. */
  const fetchList = async (m: string): Promise<boolean> => {
    const r = await fetch(`${FROM}/${fileOf(m)}.gz`, { signal: AbortSignal.timeout(300_000) });
    if (r.status === 404) return false;
    if (!r.ok || !r.body) throw new Error(`${o.name} answered ${r.status}`);
    const part = join(folder(), `${fileOf(m)}.part`);
    // Unpacked on its way to the disk, a piece at a time: 125 MB never sits in memory.
    const out = Bun.file(part).writer();
    try {
      const pieces = r.body.pipeThrough(new DecompressionStream('gzip')).getReader();
      for (let p = await pieces.read(); !p.done; p = await pieces.read()) {
        out.write(p.value);
        await out.flush();
      }
      await out.end();
      open(part);
      renameSync(part, join(folder(), fileOf(m)));
    } catch (e) {
      rmSync(part, { force: true });
      throw e;
    }
    return true;
  };

  const from = () => (list ? month : null);
  const freshen = async (now = Date.now()): Promise<string | null> => {
    for (const m of kept()) {
      if (list && month >= m) break;
      try {
        use(m);
        break;
      } catch (e) {
        console.error(`[${o.tag}] a kept list could not be opened, so it is fetched again`, m, (e as Error).message);
        rmSync(join(folder(), fileOf(m)), { force: true });
      }
    }
    const wanted = [monthOf(now), monthOf(new Date(now).setUTCDate(0))];
    for (const m of wanted) {
      if (list && month >= m) break;
      if (!(await fetchList(m))) continue;
      use(m);
      console.log(
        `[${o.tag}] the list of ${m} is open (${Math.round(statSync(join(folder(), fileOf(m))).size / 1e6)} MB)`,
      );
      break;
    }
    if (list) for (const old of kept()) if (old < month) rmSync(join(folder(), fileOf(old)), { force: true });
    return from();
  };

  return {
    list: () => list,
    from,
    freshen,
    open,
    start: () => {
      const look = () =>
        void freshen().catch((e) =>
          console.error(`[${o.tag}] the list could not be fetched; the one we have stays`, (e as Error).message),
        );
      look();
      const t = setInterval(look, 6 * 3_600_000);
      return () => clearInterval(t);
    },
    forTests: (made, m = '') => {
      list = made;
      month = m;
    },
  };
}
