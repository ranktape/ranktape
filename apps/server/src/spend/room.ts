import { db, sitesForTeams, type Site } from '../db/app';
import { LIMITS, type Limits } from './limits';
import { used } from './usage';

export type Plan = Limits;

export const roomOf = async (_teamId: string | null | undefined, _now = Date.now()): Promise<{ plan: Plan }> => ({
  plan: LIMITS,
});

export const carriedBy = async (_teamId: string | null | undefined, _now = Date.now()): Promise<Plan> => LIMITS;

/** The workspace's websites, the oldest first: when there isn't enough for all, the first ones come first. */
const together = (site: Site): Site[] =>
  (site.team_id ? sitesForTeams([site.team_id]) : [site]).sort(
    (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1),
  );

/** Everybody gets the same, and what one doesn't need goes to the others. */
export function shareOut(room: number, wants: number[]): number[] {
  const got = wants.map(() => 0);
  let left = Math.max(0, Math.floor(room));
  let open = wants.map((_, i) => i).filter((i) => wants[i]! > 0);
  while (left > 0 && open.length) {
    const each = Math.max(1, Math.floor(left / open.length));
    for (const i of open) {
      const n = Math.min(each, wants[i]! - got[i]!, left);
      got[i]! += n;
      left -= n;
    }
    open = open.filter((i) => got[i]! < wants[i]!);
  }
  return got;
}

/**
 * How long a list in the growth library is, for each of these websites: the whole document, or one part of
 * it.
 */
async function lengths(doc: string, part: string | null, sites: Site[]): Promise<number[]> {
  const rows = await db.all<{ site_id: string; n: number }>(
    `SELECT site_id, CASE WHEN jsonb_typeof(list) = 'array' THEN jsonb_array_length(list) ELSE 0 END AS n
       FROM (SELECT site_id, value::jsonb #> ?::text[] AS list FROM grow_library WHERE doc = ? AND site_id = ANY(?::text[])) x`,
    part ? [part] : [],
    doc,
    sites.map((s) => s.id),
  );
  const by = new Map(rows.map((r) => [r.site_id, Number(r.n)]));
  return sites.map((s) => by.get(s.id) ?? 0);
}

/** How many of this website's followed searches are looked up on Google every week. */
export async function searchesOf(site: Site, plan: Plan): Promise<number> {
  const sites = together(site);
  return shareOut(plan.searches, await lengths('tracked', null, sites))[sites.findIndex((s) => s.id === site.id)] ?? 0;
}

const RIVALS_A_SITE = 5;
/** How many of this website's rivals are read. */
export async function rivalsRoom(site: Site, plan: Plan): Promise<number> {
  const sites = together(site);
  const named = (await lengths('gaps', 'given', sites)).map((n) => Math.min(n, RIVALS_A_SITE));
  const first = shareOut(plan.rivals, named);
  const rest = shareOut(
    plan.rivals - first.reduce((a, b) => a + b, 0),
    named.map((n) => (n ? 0 : RIVALS_A_SITE)),
  );
  const i = sites.findIndex((s) => s.id === site.id);
  return (first[i] ?? 0) + (rest[i] ?? 0);
}

export async function isRead(site: Site, plan: Pick<Plan, 'readSites'>): Promise<boolean> {
  const sites = together(site);
  if (sites.length <= plan.readSites) return true;
  const named = await lengths('gaps', 'given', sites);
  const order = sites
    .map((s, i) => ({ id: s.id, races: named[i]! > 0, i }))
    .sort((a, b) => Number(b.races) - Number(a.races) || a.i - b.i);
  return order.findIndex((o) => o.id === site.id) < plan.readSites;
}

/** Keywords whose numbers may still be bought this month. */
export async function keywordsLeft(teamId: string | null, plan: Plan, now = Date.now()): Promise<number> {
  return teamId ? Math.max(0, plan.keywords - (await used(teamId, 'keywords', now))) : plan.keywords;
}

/** Looks at Google and ChatGPT (grow/look.ts) left this month. */
export async function looksLeft(teamId: string | null, plan: Plan, now = Date.now()): Promise<number> {
  return teamId ? Math.max(0, plan.looks - (await used(teamId, 'looks', now))) : plan.looks;
}

/**
 * The different questions a workspace watches, in the order it wrote them, in small letters. One question on
 * two of its websites is asked once and counts once.
 */
export async function questionsOf(owner: { team: string } | { site: string }): Promise<string[]> {
  const rows = await db.all<{ q: string }>(
    `SELECT lower(q.question) AS q FROM ai_watch w JOIN ai_questions q ON q.id = w.question_id JOIN sites s ON s.id = w.site_id
      WHERE (s.team_id = ?::text OR s.id = ?::text) AND s.deleted_at IS NULL GROUP BY lower(q.question) ORDER BY min(w.added_at), lower(q.question)`,
    'team' in owner ? owner.team : null,
    'site' in owner ? owner.site : null,
  );
  return rows.map((r) => r.q);
}
export const ownerOf = (site: Pick<Site, 'id' | 'team_id'>): { team: string } | { site: string } =>
  site.team_id ? { team: site.team_id } : { site: site.id };

export const firstOfNext = (now: number): string => {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
};
