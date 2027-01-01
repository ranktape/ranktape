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

const WEEK = 7 * 86_400_000;
interface Line {
  ids: string[];
  working: boolean;
  patient: boolean;
}
const watched: Line = { ids: [], working: false, patient: false };
const weekly: Line = { ids: [], working: false, patient: true };
const waiting = new Set<string>();
const started = new Set<string>();

export function lookAt(site: Pick<Site, 'id' | 'domain'>, opts: { now?: boolean } = {}): void {
  if (site.domain.endsWith('.local') || (process.env.NODE_ENV === 'test' && !pretend)) return;
  if (waiting.has(site.id)) {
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
  if (!started.has(site.id))
    await steps.test(site).catch((e: Error) => console.error('[first look] test', site.domain, e.message));
  for (let waited = 0; (await steps.job(site.id)) && waited < 240; waited++) await Bun.sleep(1000);
  await steps.sitemap(site).catch(orElse(null, '[first look] the sitemap', site.domain));
  await steps.doors(site).catch(orElse(null, '[first look] the doors', site.domain));
  await steps.guard(site).catch(orElse(null, '[first look] the page guard', site.domain));
}

export interface Finding extends Omit<Note, 'id'> {
  id: Note['id'] | 'place';
  fix?: Pick<Fix, 'what' | 'how' | 'code' | 'who' | 'effort'>;
  place?: PlaceSeen;
}

const n = (x: number) => x.toLocaleString('en-US');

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
  state: 'reading' | 'ready' | 'none';
  live: { step: string; detail: string; done?: number; of?: number } | null;
  notes: Finding[];
  kind: Kind | null;
  score: number | null;
  at: number | null;
  fixes: number;
  first: { what: string; who: string; effort: string } | null;
  pages: number | null;
  sitemap: boolean | null;
  doors: { open: number; of: number } | null;
  unreachable: boolean;
  unread: boolean;
  risks: SearchRisks | null;
}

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

const rivalsIn = (r: Report | null): Array<{ host: string; name: string }> =>
  (r?.rivals?.rivals ?? [])
    .filter((x) => x.reached && x.from !== 'suggest' && URL.canParse(x.url))
    .map((x) => ({ name: x.name, host: new URL(x.url).hostname }));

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
  if (!r && !reading && now - (begun.get(site.id) ?? 0) > 600_000) {
    if (begun.size > 5000) begun.clear();
    begun.set(site.id, now);
    lookAt(site, { now: true });
  }
  const reachable = r?.checks.find((c) => c.id === 'reachable');
  const place = await placeSeen(site.domain, rivalsIn(r)).catch(
    orElse(null, '[first look] its place on the web', site.domain),
  );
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
    sitemap: sitemap?.state === 'done' && !(sitemap.shut && !sitemap.found) ? sitemap.found : null,
    doors: openDoors(doors),
    unreachable: Boolean(reachable && reachable.status === 'fail'),
    unread: Boolean(r?.unread),
    risks: risks.total ? risks : null,
  };
}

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
