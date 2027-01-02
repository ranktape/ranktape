import { PLACES_ARE, type KeywordMetric, type TrackedKeyword } from '@ranktape/engine';
import { db, getSite, listSites, type Site } from '../db/app';
import { isRead, keywordsLeft, roomOf, searchesOf } from '../spend/room';
import { count } from '../spend/usage';
import { orElse } from '../lib/fellback';
import { busy } from '../lib/load';
import { defineJob, enqueue } from '../ops/queue';
import { publish } from '../live/live';
import { onItsOwn, SpendCapped } from '../spend/spend';
import {
  adsKeyword,
  balanceLow,
  boughtPaused,
  buyVolumes,
  dataforseoOn,
  getGoogleTask,
  googleResults,
  pooledResults,
  poolNoNumber,
  pooledVolumes,
  postGoogleTask,
  SupplierError,
  VOLUME_SOURCE,
  type SerpItem,
  type VolumeNumber,
} from '../suppliers/dataforseo';
import { buyFacts, FACTS_CHEAPER_UNDER } from '../suppliers/labs';
import { lookForIdeas } from './build';
import { marketOf } from './market';
import { readRace, settleMarket } from './racing';
import {
  believed,
  checkGoogle,
  keepBoughtNumbers,
  keepGoogle,
  library,
  noteBought,
  rankings,
  searchFor,
  trackKeywords,
  type BoughtNote,
  type BoughtNumbers,
} from './traffic';
import { ideasFor } from './look';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** A task holds at most this many keywords (their docs). */
const TASK_SIZE = 1000;
/**
 * A task is bought when this many wait, or when the oldest has waited this long (a week while under $5 is
 * left).
 */
const OLDEST_WAIT_MS = DAY;
const oldestWait = async () => ((await balanceLow()) ? WEEK : OLDEST_WAIT_MS);
/** Tasks one job buys at most: their limit is 12 a minute for the account, and the job waits its turn. */
const TASKS_A_RUN = 20;
/** A round that was stopped goes on where it stopped, for this long. Older than that, it is a new one. */
const GOES_ON_MS = 3 * DAY;
/** Sites sent for their weekly round each pass (an hour): 500 an hour covers 84,000 sites a week. */
const SITES_A_PASS = 500;
/** Their codes for a field or body they refused: the keywords are at fault. */
const REFUSED = new Set([40501, 40503]);

interface SavedLab {
  at: number;
  found: Array<{ text: string; score: number }>;
}

/**
 * The keywords a site has, most useful first, each as Google Ads takes it (others are left out, never
 * changed). `ours`: the ones that may be asked about outside, because the owner typed them or the open web
 * did. A word known only from their Search Console isn't among them.
 */
async function siteKeywords(site: Site): Promise<{ all: string[]; ours: Set<string> }> {
  const [tracked, search, labs] = await Promise.all([
    library.read<TrackedKeyword[]>(site.id, 'tracked', []),
    searchFor(site).catch((e) => {
      console.error(
        '[bought] Search Console searches could not be read, going on without them',
        site.domain,
        (e as Error).message,
      );
      return null;
    }),
    library.read<Record<string, SavedLab>>(site.id, 'lab', {}),
  ]);
  const shown = new Map<string, number>();
  for (const q of search?.queries ?? []) shown.set(q.query, (shown.get(q.query) ?? 0) + q.impressions);
  const fromLabs = Object.values(labs)
    .sort((a, b) => b.at - a.at)
    .flatMap((l) => [...l.found].sort((a, b) => b.score - a.score).map((f) => f.text));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [
    ...tracked.map((t) => t.keyword),
    ...[...shown.entries()].sort((a, b) => b[1] - a[1]).map(([q]) => q),
    ...fromLabs,
  ]) {
    const k = adsKeyword(raw);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  const ours = new Set(
    [...tracked.map((t) => t.keyword), ...fromLabs].map(adsKeyword).filter((k): k is string => k !== null),
  );
  return { all: out, ours };
}

const numbersOf = (keyword: string, n: VolumeNumber & { at: number }): BoughtNumbers => ({
  keyword,
  volume: n.volume,
  cpc: n.cpc,
  competition: n.competition,
  month: n.month,
  difficulty: n.difficulty,
  at: n.at,
});

/** A number that needs no buying: bought or sent in the last 30 days, or the owner's own of unknown age. */
function haveIt(m: KeywordMetric | undefined, now: number): boolean {
  if (!m) return false;
  if (m.at !== undefined) return now - m.at < 30 * DAY;
  return m.source !== VOLUME_SOURCE && (m.volume !== undefined || m.cpc !== undefined);
}

export async function siteRound(
  site: Site,
  now = Date.now(),
): Promise<{ fromPool: number; waiting: number; searches: number; stopped: string | null }> {
  const room = await roomOf(site.team_id, now);
  if (!dataforseoOn()) return { fromPool: 0, waiting: 0, searches: 0, stopped: null };
  // First, so what was bought for a Google the site has left is gone before anything is counted.
  const { location, language } = await settleMarket(site);
  const note = await library.read<BoughtNote>(site.id, 'bought', {});
  const metrics = new Map(
    (await library.read<KeywordMetric[]>(site.id, 'metrics', [])).map((m) => [m.keyword.toLowerCase(), m]),
  );
  const { all, ours } = await siteKeywords(site);
  const wanted = all.filter((k) => !haveIt(metrics.get(k), now));
  const pooled = await pooledVolumes(wanted, location, language, now);
  const fromPool = await keepBoughtNumbers(
    site.id,
    [...pooled].map(([k, n]) => numbersOf(k, n)),
  );
  // Keywords already waiting keep their place; the month's room goes to new ones.
  const waitingNow = new Set(
    (await db.all<{ keyword: string }>('SELECT keyword FROM bought_wants WHERE site_id = ?', site.id)).map(
      (r) => r.keyword,
    ),
  );
  const add = wanted
    .filter((k) => ours.has(k) && !pooled.has(k) && !waitingNow.has(k))
    .slice(0, await keywordsLeft(site.team_id, room.plan, now));
  const waiting = add.length
    ? await db.insertMany(
        'bought_wants',
        ['location', 'language', 'keyword', 'site_id', 'at', 'most'],
        add.map((k) => [location, language, k, site.id, now, TASK_SIZE]),
        '(location, language, keyword, site_id) DO NOTHING',
      )
    : 0;
  if (site.team_id) count(site.team_id, 'keywords', waiting, new Date(now));

  const tracked = await library.read<TrackedKeyword[]>(site.id, 'tracked', []);
  const open = note.open && now - note.open.begun < GOES_ON_MS ? note.open : null;
  const looked = new Set(open?.read ?? []);
  let searches = 0;
  let stopped: string | null = null;
  let until = 0;
  const day = new Date(now).toISOString().slice(0, 10);
  for (const t of tracked.slice(0, await searchesOf(site, room.plan))) {
    if (looked.has(t.keyword)) continue;
    const ask = { keyword: t.keyword, location, language };
    try {
      // Somebody asked the same today: theirs is free, and here now.
      const have = await pooledResults(ask, now);
      if (have) await keepLooked(site, ask, have);
      else {
        const { value } = await postGoogleTask({ ...ask, day }, site.id);
        await enqueue(
          'bought-look',
          {
            id: `look:${site.id}:${value}`,
            siteId: site.id,
            payload: { site: site.id, task: value, ...ask },
            runAt: now + 120_000,
            maxTries: 9,
          },
          now,
        );
      }
      looked.add(t.keyword);
      searches++;
    } catch (e) {
      // spend.ts has logged the balance; a cap is logged here, once.
      if (e instanceof SpendCapped) {
        stopped = e.message;
        until = e.opensAt;
        await noteBought(site.id, { stopped: { at: now, why: e.message, until } });
        if (e.cap !== 'balance') console.warn(`[bought] ${site.domain}: ${e.message}`);
        break;
      }
      console.error('[bought] a followed search could not be checked on Google', site.domain, (e as Error).message);
    }
  }
  if (!stopped && (await isRead(site, room.plan))) {
    try {
      await lookForIdeas(site, now);
    } catch (e) {
      if (e instanceof SpendCapped) {
        ({ message: stopped, opensAt: until } = e);
        await noteBought(site.id, { stopped: { at: now, why: stopped, until } });
      } else
        console.error(
          '[bought] page one for something the site could build could not be read',
          site.domain,
          (e as Error).message,
        );
    }
  }
  // What the site and its rivals are found for, once a month each: the most telling numbers, and the last to
  // be bought.
  if (!stopped) ({ stopped, until } = await readRace(site, now));
  await noteBought(
    site.id,
    stopped ? { open: { begun: open?.begun ?? now, read: [...looked], until } } : { at: now, tab: 'web', open: null },
  );
  return { fromPool, waiting, searches, stopped };
}

/**
 * Searches a workspace may have looked up at once, in a month, the moment they are followed; and how many
 * more go to the slow queue the same minute. One count for all its websites: 30 of them would otherwise cost
 * 30 times as much.
 */
export const FIRST = { now: 10, soon: 25 } as const;
/** What is being looked up this minute, so the page can say so. */
const looking = new Map<string, Set<string>>();

/**
 * Follow searches, and look the new ones up now: nobody waits for the weekly round to see where they stand.
 * The first few a month come live, in seconds; more go to the slow queue at once and come in minutes; past
 * that they wait for the round.
 */
export async function follow(site: Site, keywords: string[], remove = false): Promise<{ tracked: number }> {
  const done = await trackKeywords(site, keywords, remove);
  if (!remove)
    void onItsOwn(() => lookAtOnce(site, keywords)).catch(
      orElse(undefined, '[bought] a search just followed could not be looked up', site.domain),
    );
  return done;
}

export async function lookAtOnce(
  site: Site,
  keywords: string[],
  now = Date.now(),
): Promise<{ now: number; soon: number }> {
  const room = await roomOf(site.team_id, now);
  if (!dataforseoOn()) return { now: 0, soon: 0 };
  const [tracked, serps, note, { location, language }] = await Promise.all([
    library.read<TrackedKeyword[]>(site.id, 'tracked', []),
    library.read<Record<string, unknown>>(site.id, 'serps', {}),
    library.read<BoughtNote>(site.id, 'bought', {}),
    marketOf(site),
  ]);
  const asked = new Set(keywords.map((k) => k.trim().toLowerCase().slice(0, 120)));
  const busyNow = looking.get(site.id) ?? new Set<string>();
  const fresh = tracked
    .slice(0, await searchesOf(site, room.plan))
    .map((t) => t.keyword)
    .filter((k) => asked.has(k) && !serps[k] && !busyNow.has(k));
  const month = new Date(now).toISOString().slice(0, 7);
  const had = note.first?.month === month ? note.first : { month, now: 0, soon: 0 };
  if (!fresh.length) return { now: 0, soon: 0 };
  const most = FIRST;
  const others = await Promise.all(
    listSites()
      .filter((s) => s.team_id === site.team_id && s.id !== site.id)
      .map((s) => library.read<BoughtNote>(s.id, 'bought', {})),
  );
  const used = [had, ...others.map((o) => o.first).filter((f) => f?.month === month)].reduce(
    (sum, f) => ({ now: sum.now + f!.now, soon: sum.soon + f!.soon }),
    { now: 0, soon: 0 },
  );
  const live = fresh.slice(0, Math.max(0, most.now - used.now));
  const slow = fresh.slice(live.length).slice(0, Math.max(0, most.soon - used.soon));
  if (!live.length && !slow.length) return { now: 0, soon: 0 };
  await noteBought(site.id, { first: { month, now: had.now + live.length, soon: had.soon + slow.length } });
  looking.set(site.id, new Set([...busyNow, ...live]));
  try {
    for (let i = 0; i < live.length; i += 3)
      await Promise.all(
        live.slice(i, i + 3).map((k) =>
          checkGoogle(site, k)
            .catch((e) =>
              console.error(
                '[bought] a search just followed could not be looked up',
                site.domain,
                (e as Error).message,
              ),
            )
            .finally(() => {
              looking.get(site.id)?.delete(k);
              // Found or not, the page on screen hears that this one is over.
              publish(site.id, 'grow', { type: 'traffic' });
            }),
        ),
      );
  } finally {
    if (!looking.get(site.id)?.size) looking.delete(site.id);
  }
  const day = new Date(now).toISOString().slice(0, 10);
  for (const keyword of slow) {
    try {
      const ask = { keyword, location, language };
      const { value } = await postGoogleTask({ ...ask, day }, site.id);
      await enqueue('bought-look', {
        id: `look:${site.id}:${value}`,
        siteId: site.id,
        payload: { site: site.id, task: value, ...ask },
        runAt: Date.now() + 120_000,
        maxTries: 9,
      });
    } catch (e) {
      // A cap or the balance: the weekly round looks these up when it opens again.
      console.error('[bought] a search just followed waits for the round', site.domain, (e as Error).message);
      break;
    }
  }
  return { now: live.length, soon: slow.length };
}

/**
 * The Rankings page: each followed search with its place, and until the first look is in, Google's own
 * average for it.
 */
export async function rankingsPage(site: Site) {
  const [r, , search, ideas] = await Promise.all([
    rankings(site),
    roomOf(site.team_id),
    searchFor(site).catch(orElse(null, '[rankings] Search Console numbers', site.domain)),
    ideasFor(site).catch(orElse([] as string[], '[rankings] what to follow next', site.domain)),
  ]);
  const waits = new Set(r.waiting.map((w) => w.toLowerCase()));
  const known = new Map<string, { position: number; impressions: number }>();
  for (const q of search?.queries ?? []) {
    const key = q.query.toLowerCase();
    const had = known.get(key);
    if (waits.has(key))
      known.set(key, {
        position: Math.round(Math.min(had?.position ?? 999, q.position) * 10) / 10,
        impressions: (had?.impressions ?? 0) + q.impressions,
      });
  }
  const followed = new Set([...waits, ...r.rows.filter((x) => x.followed).map((x) => x.query.toLowerCase())]);
  return {
    ...r,
    placesAre: dataforseoOn()
      ? `A place is where your page stood among the first ten links on Google in ${(await marketOf(site)).name}, on the day we looked. What one person sees can differ by a few.`
      : PLACES_ARE,
    itself: dataforseoOn() && true,
    looking: [...(looking.get(site.id) ?? [])],
    waitingGoogle: Object.fromEntries(known),
    ideas: ideas.filter((i) => !followed.has(i.toLowerCase())),
  };
}

type Ask = { keyword: string; location: number; language: string };

/**
 * Keep a look that is here, once it is believed: a page that is hard to believe is asked for again, live,
 * this once.
 */
async function keepLooked(site: Site, ask: Ask, look: { value: SerpItem[]; at: number }): Promise<void> {
  const got = await believed(site, ask.keyword, { ...look, from: 'pool', cost: 0 }, () =>
    googleResults({ ...ask, exact: true, again: true }, site.id),
  );
  if (got) await keepGoogle(site, ask.keyword, got.value, got.at, true);
}

/** A look that was bought the slow way is ready, or not yet (then the queue asks again later). */
async function keepLook(p: Ask & { site: string; task: string }): Promise<void> {
  const site = getSite(p.site);
  if (!site) return;
  const got = (await pooledResults(p)) ?? (await getGoogleTask(p.task, p));
  // The site moved to another country's Google meanwhile: this place isn't one there.
  const m = await marketOf(site);
  if (m.location !== p.location || m.language !== p.language) return;
  await keepLooked(site, { keyword: p.keyword, location: p.location, language: p.language }, got).catch(
    orElse(null, '[bought] a followed search could not be kept', site.domain),
  );
}

/** Phrases one look in the keyword lab may ask numbers for at once: about 5 cents from the site's own share. */
const NOW_AT_ONCE = 300;

/**
 * Numbers for the phrases somebody is looking at, now: from the pool, and what is missing bought from the
 * site's own share. A failure is logged and answers false: the phrases are shown without numbers, and the
 * weekly round asks again.
 */
export async function numbersNow(site: Site, phrases: string[], now = Date.now()): Promise<boolean> {
  const room = await roomOf(site.team_id, now);
  if (!dataforseoOn()) return false;
  try {
    const { location, language } = await settleMarket(site);
    const metrics = new Map(
      (await library.read<KeywordMetric[]>(site.id, 'metrics', [])).map((m) => [m.keyword.toLowerCase(), m]),
    );
    const wanted = [...new Set(phrases.map(adsKeyword).filter((k): k is string => k !== null))]
      .filter((k) => !haveIt(metrics.get(k), now))
      .slice(0, NOW_AT_ONCE);
    if (!wanted.length) return false;
    const numbers = await pooledVolumes(wanted, location, language, now);
    const missing = wanted.filter((k) => !numbers.has(k)).slice(0, await keywordsLeft(site.team_id, room.plan, now));
    if (missing.length) {
      for (const [k, n] of (await buyFacts(missing, location, language, site.id)).numbers) numbers.set(k, n);
      if (site.team_id) count(site.team_id, 'keywords', missing.length, new Date(now));
    }
    return (
      (await keepBoughtNumbers(
        site.id,
        [...numbers].map(([k, n]) => numbersOf(k, n)),
      )) > 0
    );
  } catch (e) {
    if (e instanceof SpendCapped) await noteBought(site.id, { stopped: { at: now, why: e.message, until: e.opensAt } });
    else if (!(e instanceof SupplierError)) throw e;
    console.warn(`[bought] ${site.domain}: numbers for the keyword lab: ${e.message}`);
    return false;
  }
}

/**
 * Buy the keywords that wait, a task at a time, while a task is due: 1,000 wait, or the oldest has waited a
 * day. A task DataForSEO refuses for its keywords is split in two for the next tries, down to one keyword, so
 * one bad keyword can't hold back the other 999; a keyword refused by itself gets no number this month and
 * isn't paid for again. Each site that wanted a keyword gets its numbers. Returns the tasks bought.
 */
export async function buyWaiting(
  now = Date.now(),
): Promise<{ tasks: number; keywords: number; stopped: string | null }> {
  let tasks = 0;
  let keywords = 0;
  const wait = await oldestWait();
  for (let round = 0; round < TASKS_A_RUN; round++) {
    // One country and language to a task: that is what a number belongs to.
    const levels = await db.all<{ location: number; language: string; most: number; n: number; oldest: number }>(
      'SELECT location, language, most, count(DISTINCT keyword)::int AS n, min(at) AS oldest FROM bought_wants GROUP BY location, language, most ORDER BY min(at), most DESC',
    );
    // A split task is bought at once: its keywords have waited already.
    const due = levels.find(
      (l) => Number(l.most) < TASK_SIZE || Number(l.n) >= TASK_SIZE || now - Number(l.oldest) >= wait,
    );
    if (!due) break;
    const most = Number(due.most);
    const location = Number(due.location);
    const { language } = due;
    const words = (
      await db.all<{ keyword: string }>(
        'SELECT keyword FROM bought_wants WHERE location = ? AND language = ? AND most = ? GROUP BY keyword ORDER BY min(at), keyword LIMIT ?',
        location,
        language,
        most,
        Math.max(1, Math.min(most, TASK_SIZE)),
      )
    ).map((r) => r.keyword);
    if (!words.length) break;
    // Someone may have bought some of them meanwhile: those are free.
    const numbers = await pooledVolumes(words, location, language, now);
    const toBuy = words.filter((k) => !numbers.has(k));
    if (toBuy.length) {
      try {
        const pays = await someonePays(toBuy, location, language, now);
        const got =
          toBuy.length < FACTS_CHEAPER_UNDER
            ? await buyFacts(toBuy, location, language, null, pays)
            : await buyVolumes(toBuy, location, language, pays);
        for (const [k, n] of got.numbers) numbers.set(k, n);
        if (got.from === 'bought') tasks++;
      } catch (e) {
        if (e instanceof SpendCapped) {
          // The balance was logged by spend.ts; a cap is logged here. They wait, nothing was bought.
          if (e.cap !== 'balance') console.warn(`[bought] keyword numbers wait: ${e.message}`);
          return { tasks, keywords, stopped: e.message };
        }
        if (!(e instanceof SupplierError) || e.code === null || !REFUSED.has(e.code)) throw e;
        if (toBuy.length > 1) {
          const half = Math.ceil(toBuy.length / 2);
          console.warn(
            `[bought] DataForSEO refused a task of ${toBuy.length} keywords (${e.message}); they are tried again ${half} at a time`,
          );
          await db.run(
            'UPDATE bought_wants SET most = ? WHERE location = ? AND language = ? AND keyword = ANY(?::text[])',
            half,
            location,
            language,
            toBuy,
          );
          continue;
        }
        // One keyword, refused by itself: nobody gets a number for it this month, and it is not paid for
        // again.
        console.warn(
          `[bought] DataForSEO refused the keyword "${toBuy[0]}" by itself (${e.message}); it gets no number this month`,
        );
        await poolNoNumber(toBuy[0]!, location, language, now);
        numbers.set(toBuy[0]!, { volume: null, cpc: null, competition: null, month: null, at: now });
      }
    }
    keywords += await handOut(numbers, location, language);
  }
  return { tasks, keywords, stopped: null };
}

/** Does a workspace that pays wait for one of these? */
async function someonePays(words: string[], location: number, language: string, now: number): Promise<boolean> {
  const sites = await db.all<{ site_id: string }>(
    'SELECT DISTINCT site_id FROM bought_wants WHERE location = ? AND language = ? AND keyword = ANY(?::text[])',
    location,
    language,
    words,
  );
  const teams = new Set(sites.map((s) => getSite(s.site_id)?.team_id).filter((x): x is string => Boolean(x)));
  for (const {} of teams) return true;
  return false;
}

/** Every site that waits for one of these keywords gets its numbers, and the keywords stop waiting. */
async function handOut(
  numbers: Map<string, VolumeNumber & { at: number }>,
  location: number,
  language: string,
): Promise<number> {
  const words = [...numbers.keys()];
  if (!words.length) return 0;
  const wants = await db.all<{ site_id: string; keyword: string }>(
    'SELECT site_id, keyword FROM bought_wants WHERE location = ? AND language = ? AND keyword = ANY(?::text[])',
    location,
    language,
    words,
  );
  const bySite = new Map<string, BoughtNumbers[]>();
  for (const w of wants) {
    const n = numbers.get(w.keyword);
    if (!n) continue;
    bySite.set(w.site_id, [...(bySite.get(w.site_id) ?? []), numbersOf(w.keyword, n)]);
  }
  for (const [siteId, rows] of bySite)
    await keepBoughtNumbers(siteId, rows).catch((e) =>
      console.error('[bought] could not keep numbers for a site', siteId, (e as Error).message),
    );
  await db.run(
    'DELETE FROM bought_wants WHERE location = ? AND language = ? AND keyword = ANY(?::text[])',
    location,
    language,
    words,
  );
  return words.length;
}

// the queue

defineJob<{ site: string }>('bought-site', {
  run: async (job) => {
    const site = getSite(job.payload.site);
    if (site) await onItsOwn(() => siteRound(site));
  },
  concurrency: 2,
  leaseMs: 60_000,
  maxTries: 2,
  timeoutMs: 5 * 60_000,
});
defineJob<Parameters<typeof keepLook>[0]>('bought-look', {
  run: (job) => onItsOwn(() => keepLook(job.payload)),
  concurrency: 4,
  leaseMs: 60_000,
  maxTries: 9,
  timeoutMs: 90_000,
});
defineJob('bought-volumes', {
  run: async () => void (await onItsOwn(() => buyWaiting())),
  concurrency: 1,
  leaseMs: 60_000,
  maxTries: 3,
  timeoutMs: 10 * 60_000,
});

/**
 * One pass: send the sites due their weekly round (oldest first, at most SITES_A_PASS), and a task of
 * keywords when one is due. Nothing while bought data is off, or while the balance can't buy anything (said
 * once in the log per pass). Returns what was sent.
 */
export async function planBought(now = Date.now()): Promise<{ sites: number; volumes: boolean }> {
  if (!dataforseoOn()) return { sites: 0, volumes: false };
  const paused = await boughtPaused({ fresh: true });
  if (paused) {
    console.warn(`[bought] ${paused} The weekly rounds wait.`);
    return { sites: 0, volumes: false };
  }
  const next = new Map(
    (
      await db.all<{ site_id: string; value: string }>("SELECT site_id, value FROM grow_library WHERE doc = 'bought'")
    ).map((r) => [r.site_id, nextRound(r.value)]),
  );
  const due = listSites()
    .filter((s) => !s.domain.endsWith('.local') && now >= (next.get(s.id) ?? 0))
    .sort((a, b) => (next.get(a.id) ?? 0) - (next.get(b.id) ?? 0));
  const week = Math.floor(now / WEEK);
  let sites = 0;
  for (const s of due) {
    if (sites >= SITES_A_PASS) break;
    if (
      (await enqueue('bought-site', { id: `bought:${s.id}:${week}`, siteId: s.id, payload: { site: s.id } }, now)).added
    )
      sites++;
  }
  const wait = await db.get<{ n: number; oldest: number | null }>(
    'SELECT count(DISTINCT keyword)::int AS n, min(at) AS oldest FROM bought_wants',
  );
  const volumes =
    Number(wait?.n ?? 0) >= TASK_SIZE ||
    (wait?.oldest !== null && wait?.oldest !== undefined && now - Number(wait.oldest) >= (await oldestWait()));
  if (volumes) await enqueue('bought-volumes', { id: `bought-volumes:${Math.floor(now / 3_600_000)}` }, now);
  return { sites, volumes };
}

/**
 * From when a site's next round is due: a week after the last one, or as soon as the cap that stopped it
 * opens. One that read Google's main page read false pages (suppliers/dataforseo.ts): it is due again now.
 */
function nextRound(value: string): number {
  try {
    const note = JSON.parse(value) as BoughtNote;
    if (note.open) return Number(note.open.until) || 0;
    return note.tab === 'web' ? Number(note.at ?? 0) + WEEK : 0;
  } catch (e) {
    console.error('[bought] a round could not be read, it runs again:', (e as Error).message);
    return 0;
  }
}

export function startBoughtData(): () => void {
  let going = false;
  const run = () => {
    if (going || busy()) return;
    going = true;
    void planBought()
      .catch((e) => console.error('[bought] plan', (e as Error).message))
      .finally(() => {
        going = false;
      });
  };
  const first = setTimeout(run, 90_000);
  const timer = setInterval(run, 3_600_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
