import { resolvePeriod } from '../api/period';
import { breakdown, type BreakdownRow } from '../api/stats';
import type { Site } from '../db/app';
import { listDeploys } from './deploys';
import { getProfile, PROFILE_STALE_MS, profileRivals } from './profile';
import { listTests } from './store';
import { runnable } from './traffic';
import { orElse } from '../lib/fellback';

const WEEK = 7 * 86_400_000;

/**
 * What Grow's loop (map, check, fix, ship, measure) shows that Grow's main answer doesn't already carry: the
 * market map, and the people search engines and AI apps sent in the last 7 days against the 7 before.
 */
export async function loopOf(site: Site, now = Date.now()) {
  const p = resolvePeriod('7d', site.timezone, new Date(now));
  const [profile, week, before] = await Promise.all([
    getProfile(site.id).catch(orElse(null, '[loop] the product map', site.domain)),
    breakdown(site, p, {}, 'channel', 20).catch(orElse(null, "[loop] this week's channels", site.domain)),
    breakdown(site, { ...p, from: p.prevFrom, to: p.prevTo }, {}, 'channel', 20).catch(
      orElse(null, "[loop] last week's channels", site.domain),
    ),
  ]);
  const from = (rows: BreakdownRow[] | null, channel: string): number | null =>
    rows ? Number(rows.find((r) => r.name === channel)?.visitors ?? 0) : null;
  return {
    map: profile
      ? {
          at: profile.at,
          areas: profile.areas.length,
          rivals: profileRivals(profile).length,
          stale: now - profile.at > PROFILE_STALE_MS,
          by: profile.agent ?? null,
        }
      : null,
    found: {
      search: from(week, 'organic_search'),
      ai: from(week, 'ai_search'),
      searchBefore: from(before, 'organic_search'),
      aiBefore: from(before, 'ai_search'),
    },
  };
}

export type Station = 'map' | 'check' | 'fix' | 'measure';

/**
 * Where the site is in the loop, and the next move, for the owner's AI: the same rules as the loop on the
 * dashboard. Map first (without a map, rivals and searches are guesses); a test over a week old, or a deploy
 * after the last test, means check; fixes waiting means fix; otherwise measure.
 */
export async function loopState(
  site: Site,
  via: 'mcp' | 'cli' = 'mcp',
  now = Date.now(),
): Promise<{ at: Station; next: string }> {
  const [profile, tests, deploys] = await Promise.all([
    getProfile(site.id).catch(orElse(null, '[loop] the product map', site.domain)),
    listTests(site.id, 1).catch(orElse([], '[loop] the last test', site.domain)),
    listDeploys(site.id, 1).catch(orElse([], '[loop] the last release', site.domain)),
  ]);
  const test = tests[0] ?? null;
  const shipped = deploys[0]?.at ?? null;
  const shippedSince = Boolean(shipped && test && shipped > test.at);
  const at: Station =
    !profile || now - profile.at > PROFILE_STALE_MS
      ? 'map'
      : !test || now - test.at >= WEEK || shippedSince
        ? 'check'
        : test.fixes
          ? 'fix'
          : 'measure';
  // The same moves, named the way this AI calls RankTape: its tools, or the command line.
  const say =
    via === 'mcp'
      ? {
          map: 'product_map says how, then call save_product_profile',
          check: 'call run_checks',
          fixes: 'get_site_test',
          live: 'call mark_deploy',
          pages: 'get_page_plan',
          who: 'get_overview',
        }
      : {
          map: '`ranktape grow map` says how, then `ranktape grow map save --file map.json`',
          check: 'run `ranktape run`',
          fixes: '`ranktape fixes`',
          live: 'run `ranktape deploy`',
          pages: '`ranktape grow pages`',
          who: '`ranktape grow plan`',
        };
  const next: Record<Station, string> = {
    map: `Map what the site offers first: ${say.map}.`,
    check: shippedSince
      ? `A new version went live after the last test: ${say.check} to read the live site again, then compare.`
      : `The last test is ${test ? 'over a week old' : 'missing'}: ${say.check} to read the live site.`,
    fix: `${test?.fixes ?? 0} fixes are waiting: ${say.fixes} has each one with the exact change, most important first. Change only words, titles, descriptions, structured data and links. Keep the design, the layout and the look of every page exactly as they are; describe any visible change to the owner instead of making it. After it is live, ${say.live}.`,
    measure: `Nothing is waiting. ${say.pages} names the next page to grow; ${say.who} says who came from search and AI.`,
  };
  return { at, next: via === 'cli' ? runnable(next[at]) : next[at] };
}
