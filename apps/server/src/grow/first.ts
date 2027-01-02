import type { PlaceSeen } from '@ranktape/shared/src/domain';
import type { Fix, Kind, Note, Report } from '@ranktape/engine';
import { db, getSite, listSites, type Site } from '../db/app';
import { busy } from '../lib/load';
import { openDoors } from '@ranktape/shared/src/doors';
import { placeSeen } from '../linkmap/any';
import { checkDoors, doorStatus } from './doors';
import { startWebTest, testJob } from './jobs';
import { sitemapStatus, startSitemapCheck } from './sitemap';
import { latestTest } from './store';
import { searchRisks, watchPages, type SearchRisks } from './guard';
import { orElse } from '../lib/fellback';

/**
 * The first look, and every look after it, without anyone pressing anything.
 *
 * The moment a website is added we read it: its sitemap, whether Google and the AI readers are let in, and
 * the full test. So the first screen an owner sees already says something true about their site, before their
 * tag is even on. After that every site we serve is read again once a week, so a change that hides pages from
 * search shows up in days, not when the traffic is already gone.
 *
 * Two lines, because two different people wait. Someone who just added their site is looking at the screen:
 * its test starts at once, and tells what it finds as it goes (Note). The weekly round has nobody watching:
 * one site at a time, and never while the server is busy, as reading a site is about 40 small requests.
 */

const WEEK = 7 * 86_400_000;
interface Line {
  ids: string[];
  working: boolean;
  /** waits for a quiet moment before each site */
  patient: boolean;
}
const watched: Line = { ids: [], working: false, patient: false };
const weekly: Line = { ids: [], working: false, patient: true };
const waiting = new Set<string>();
/** Sites whose test was started the moment they came in, so the line doesn't start another. */
const started = new Set<string>();

/**
 * Read a site. `now`: somebody is waiting to see it, so its test starts before anything else. Safe to call
 * many times.
 */
export function lookAt(site: Pick<Site, 'id' | 'domain'>, opts: { now?: boolean } = {}): void {
  // Under test nothing reads the internet unless a test hands in its own readers (useSteps).
  if (site.domain.endsWith('.local') || (process.env.NODE_ENV === 'test' && !pretend)) return;
  if (waiting.has(site.id)) {
    // Already in the weekly line, and now somebody is looking: it moves to the front.
    const at = opts.now ? weekly.ids.indexOf(site.id) : -1;
    if (at < 0) return;
    weekly.ids.splice(at, 1);
  }
  waiting.add(site.id);
  if (!opts.now) {
    weekly.ids.push(site.id);
    void work(weekly);
    return;
  }
  started.add(site.id);
  void (async () => {
    const s = getSite(site.id);
    if (s)
      await steps
        .test(s, { soon: true })
        .catch((e: Error) => console.error('[first look] test', site.domain, e.message));
    watched.ids.push(site.id);
    await work(watched);
  })();
}

export const lookingAt = (siteId: string): boolean => waiting.has(siteId);

type Steps = {
  quiet: () => Promise<void>;
  sitemap: typeof startSitemapCheck;
  doors: typeof checkDoors;
  test: typeof startWebTest;
  job: typeof testJob;
  guard: (site: Site) => Promise<unknown>;
};
/** The weekly round's wait: visits are saved first, so it goes on once the server has time. */
const quiet = async (): Promise<void> => {
  while (busy()) await Bun.sleep(15_000);
};
let steps: Steps = {
  quiet,
  sitemap: startSitemapCheck,
  doors: checkDoors,
  test: startWebTest,
  job: testJob,
  guard: (site) => watchPages(site),
};
let pretend = false;
/** Tests swap the real readers for pretend ones. */
export function useSteps(next: Partial<Steps>): void {
  steps = { ...steps, ...next };
  pretend = true;
}

async function work(line: Line): Promise<void> {
  if (line.working) return;
  line.working = true;
  try {
    while (line.ids.length) {
      if (line.patient) await steps.quiet();
      const id = line.ids.shift();
      if (!id) break;
      const site = getSite(id);
      try {
        if (site) await read(site);
      } catch (e) {
        console.error('[first look]', site?.domain, (e as Error).message);
      } finally {
        waiting.delete(id);
        started.delete(id);
      }
    }
  } finally {
    line.working = false;
  }
}

async function read(site: Site): Promise<void> {
  // The test comes first, and nothing else asks the site while it runs: it is what the owner is watching, and
  // a site asked by two of us at once may turn one away, which would read as "AI readers are kept out". It
  // waits its turn in the job queue; this site keeps its place in line until it is done.
  if (!started.has(site.id))
    await steps.test(site).catch((e: Error) => console.error('[first look] test', site.domain, e.message));
  for (let waited = 0; (await steps.job(site.id)) && waited < 240; waited++) await Bun.sleep(1000);
  // Each part saves its own answer, so one that fails (a site that is down) doesn't lose the others.
  await steps.sitemap(site).catch(orElse(null, '[first look] the sitemap', site.domain));
  await steps.doors(site).catch(orElse(null, '[first look] the doors', site.domain));
  // Last, the pages people really visit: is each one still a page?
  await steps.guard(site).catch(orElse(null, '[first look] the page guard', site.domain));
}

/**
 * A finding with, once the test is over, what to do about it. `place` comes from the map of the web and not
 * from the test.
 */
export interface Finding extends Omit<Note, 'id'> {
  id: Note['id'] | 'place';
  fix?: Pick<Fix, 'what' | 'how' | 'code' | 'who' | 'effort'>;
  place?: PlaceSeen;
}

const n = (x: number) => x.toLocaleString('en-US');

/**
 * Its place among all websites: known before a single page of it has been opened, so it is the first thing
 * said.
 */
export function placeNote(p: PlaceSeen): Finding {
  const all = `${Math.round(p.of / 1e6)} million websites`;
  if (p.place !== null)
    return {
      id: 'place',
      tone: 'fact',
      says: `You are #${n(p.place)} of ${all}. ${p.links === 1 ? '1 website links' : `${n(p.links)} websites link`} to you.`,
      place: p,
    };
  return {
    id: 'place',
    tone: 'fact',
    says: `Nobody links to you yet.${p.first ? ` One link from ${p.first.host} would make you #${n(p.first.place)} of ${all}.` : ''}`,
    place: p,
  };
}

export interface FirstLook {
  /** reading = we're on it now; ready = there is something to show; none = nothing yet and nothing running */
  state: 'reading' | 'ready' | 'none';
  /** the test is running right now: its findings so far are in `notes`, and more are coming */
  live: { step: string; detail: string; done?: number; of?: number } | null;
  /** what the test found, one sentence each, in the order it found them */
  notes: Finding[];
  /** what kind of thing we took the site for, so the owner can put us right */
  kind: Kind | null;
  /** how findable the site is, 0 to 100, from the full test */
  score: number | null;
  at: number | null;
  /** how many things the test says to fix, and the first one in the owner's words */
  fixes: number;
  first: { what: string; who: string; effort: string } | null;
  /** pages listed in the sitemap, when there is one */
  pages: number | null;
  sitemap: boolean | null;
  /** search and AI readers that are let in, out of those we tried (training-only readers aren't counted) */
  doors: { open: number; of: number } | null;
  /** the home page didn't open for us */
  unreachable: boolean;
  /** the page arrived empty: the score is about the rest of the site */
  unread: boolean;
  /** pages people visit that are dropping out of search, grouped by what went wrong; null when all is well */
  risks: SearchRisks | null;
}

/**
 * The checks each finding speaks for, the one to act on first. A finding never says "fix this" without a way
 * to.
 */
const CHECKS_OF: Record<Note['id'], string[]> = {
  home: ['reachable', 'noindex', 'h1', 'titles'],
  words: ['no-js'],
  pages: ['broken-links', 'sitemap', 'sitemap-health'],
  doors: ['ai-robots', 'ai-firewall'],
  name: ['name-known', 'misspellings', 'name-in-title'],
  kind: ['category-words'],
  searches: ['coverage', 'specialty'],
  rivals: [],
};

function withFixes(r: Report): Finding[] {
  return (r.notes ?? []).map((n) => {
    if (n.tone === 'good') return n;
    const check = CHECKS_OF[n.id]
      .map((id) => r.checks.find((c) => c.id === id && c.fix && (c.status === 'fail' || c.status === 'warn')))
      .find(Boolean);
    if (!check?.fix) return n;
    const { what, how, code, who, effort } = check.fix;
    return { ...n, fix: { what, how, who, effort, ...(code ? { code } : {}) } };
  });
}

/** The rivals the test met on their own pages: those the last finding names. */
const rivalsIn = (r: Report | null): Array<{ host: string; name: string }> =>
  (r?.rivals?.rivals ?? [])
    .filter((x) => x.reached && x.from !== 'suggest' && URL.canParse(x.url))
    .map((x) => ({ name: x.name, host: new URL(x.url).hostname }));

/** When we last began a look by ourselves because an owner opened an empty screen. */
const begun = new Map<string, number>();

export async function firstLook(site: Site, now = Date.now()): Promise<FirstLook> {
  const [test, job, sitemap, doors, risks] = await Promise.all([
    latestTest(site.id),
    steps.job(site.id),
    sitemapStatus(site),
    doorStatus(site.id),
    searchRisks(site),
  ]);
  const r = test?.report ?? null;
  const top = r?.fixes[0] ?? null;
  const reading = waiting.has(site.id) || job !== null || sitemap?.state === 'running';
  // Nothing yet and nobody on it (a restart came in between): somebody is looking at an empty screen, so
  // begin. At most every ten minutes, so a site that can't be tested isn't tried on every glance.
  if (!r && !reading && now - (begun.get(site.id) ?? 0) > 600_000) {
    if (begun.size > 5000) begun.clear();
    begun.set(site.id, now);
    lookAt(site, { now: true });
  }
  const reachable = r?.checks.find((c) => c.id === 'reachable');
  const place = await placeSeen(site.domain, rivalsIn(r)).catch(
    orElse(null, '[first look] its place on the web', site.domain),
  );
  // While a first test runs, what it has found so far. A later test keeps the finished findings on screen
  // until it is done.
  const live = job && !r ? job : null;
  return {
    live: live
      ? {
          step: live.step,
          detail: live.detail,
          ...(live.done !== undefined ? { done: live.done } : {}),
          ...(live.of !== undefined ? { of: live.of } : {}),
        }
      : null,
    notes: [...(place ? [placeNote(place)] : []), ...(r ? withFixes(r) : (live?.notes ?? []))],
    kind: r?.kind ?? null,
    state:
      r || doors || sitemap?.state === 'done' ? (reading && !r ? 'reading' : 'ready') : reading ? 'reading' : 'none',
    score: r ? r.score : null,
    at: test?.at ?? null,
    fixes: r?.fixes.length ?? 0,
    first: top ? { what: top.what, who: top.who, effort: top.effort } : null,
    pages: sitemap?.state === 'done' && sitemap.found ? sitemap.total : null,
    // A site that never let us in is not a site without a sitemap.
    sitemap: sitemap?.state === 'done' && !(sitemap.shut && !sitemap.found) ? sitemap.found : null,
    doors: openDoors(doors),
    unreachable: Boolean(reachable && reachable.status === 'fail'),
    unread: Boolean(r?.unread),
    risks: risks.total ? risks : null,
  };
}

/**
 * Sites we serve whose last look is over a week old (or that never had one): about as many as one line gets
 * through in an hour.
 */
export async function dueSites(now = Date.now(), limit = 60): Promise<Site[]> {
  const rows = await db.all<{ site_id: string; at: number }>(
    'SELECT site_id, max(created_at) AS at FROM grow_tests WHERE local = 0 GROUP BY site_id',
  );
  const last = new Map(rows.map((r) => [r.site_id, Number(r.at)]));
  const due: Site[] = [];
  for (const site of listSites().sort((a, b) => (last.get(a.id) ?? 0) - (last.get(b.id) ?? 0))) {
    if (due.length >= limit) break;
    if (site.domain.endsWith('.local') || now - (last.get(site.id) ?? 0) < WEEK || waiting.has(site.id)) continue;
    due.push(site);
  }
  return due;
}

/** Every hour: line up the sites that are due. Never two rounds at once, never while the server is busy. */
export function startLookLoop(): () => void {
  let going = false;
  const tick = async () => {
    if (going || busy() || weekly.ids.length) return;
    going = true;
    try {
      for (const site of await dueSites()) lookAt(site);
    } catch (e) {
      console.error('[first look] round failed', (e as Error).message);
    } finally {
      going = false;
    }
  };
  const first = setTimeout(tick, 5 * 60_000);
  const timer = setInterval(tick, 3_600_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
