import { db, getSite, type Site } from '../db/app';
import { OUTSIDE, insertRows, type OutsideRow } from '../db/clickhouse';
import { orElse } from '../lib/fellback';
import { publish } from '../live/live';
import { serverKey } from '../ops/keys';
import { integrationFor, saveIntegration, setIntegrationStatus } from '../revenue/integrations';
import { SignedOut, accessFor, hostOf, sealGrant, signinNet, type App, type Grant } from './signin';

/**
 * Supabase in one press: how many new accounts the website really got, each day, next to its visits. The
 * accounts table is the truth a sign-up event can miss (a blocked script, a closed tab).
 *
 * Only a count ever leaves their database. The one query below runs on Supabase's read-only address, as its
 * read-only user, and answers with days and numbers: no name, no email, no id.
 */
export const SUPABASE_APP: App = {
  id: 'supabase',
  name: 'Supabase',
  authorize: 'https://api.supabase.com/v1/oauth/authorize',
  token: 'https://api.supabase.com/v1/oauth/token',
  // Chosen on our app at Supabase: Projects read, Auth read, Database read.
  scopes: [],
  says: 'basic',
  client: () => {
    const id = serverKey('supabase_id');
    const secret = serverKey('supabase_secret');
    return id && secret ? { id, secret } : null;
  },
  giveBack: (g, client) => ({
    url: 'https://api.supabase.com/v1/oauth/revoke',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: client.id, client_secret: client.secret, refresh_token: g.refresh }),
    },
  }),
};

export const NEW_ACCOUNTS = `select to_char(u.created_at at time zone $1, 'YYYY-MM-DD') as day, count(*)::int as n
from auth.users u
where u.created_at >= now() - make_interval(days => $2::int) and u.is_anonymous is not true
group by 1 order by 1`;

const API = 'https://api.supabase.com';
const FIRST_DAYS = 90;
/** a late import or a deleted account changes the last days, so they are counted again each time */
const FRESH_DAYS = 3;
const say = (siteId: string) => publish(siteId, 'grow', { type: 'connect', id: 'supabase' });

async function ask<T>(access: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await signinNet.fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${access}`,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (res.ok) return (await res.json()) as T;
  if (res.status === 401) throw new SignedOut('Supabase signed us out. Connect it again.');
  if (res.status === 403)
    throw new Error("Supabase didn't allow that. Connect it again with someone who may open this project.");
  if (res.status === 429) throw new Error('Supabase asked us to slow down. It is read again within the hour.');
  throw new Error(
    `Supabase answered ${res.status}. If the project is paused, open it in Supabase; it is read again within the hour.`,
  );
}

interface Project {
  id: string;
  name: string;
}

/**
 * Back from Supabase's page with a sign-in: keep it sealed, find the project that signs people in to this
 * website.
 */
export async function saveSupabaseSignIn(site: Site, grant: Grant, by: string): Promise<{ project: string | null }> {
  const all = await ask<Array<{ ref?: unknown; id?: unknown; name?: unknown; status?: unknown }>>(
    grant.access,
    'GET',
    '/v1/projects',
  );
  const awake = all.filter((p) => String(p.status ?? '').startsWith('ACTIVE'));
  const projects: Project[] = awake
    .map((p) => ({ id: String(p.ref ?? p.id ?? ''), name: String(p.name ?? '').slice(0, 100) || 'Project' }))
    .filter((p) => /^[a-z0-9]{10,40}$/.test(p.id))
    .slice(0, 100);
  // Each project's own sign-in settings name the website it sends people back to.
  const want = hostOf(site.domain);
  const theirs = await Promise.all(
    projects
      .slice(0, 12)
      .map(async (p) =>
        hostOf(
          (
            await ask<{ site_url?: unknown }>(grant.access, 'GET', `/v1/projects/${p.id}/config/auth`).catch(
              orElse({ site_url: '' }, '[supabase] the address a project signs people in to', site.domain),
            )
          ).site_url,
        ),
      ),
  );
  const fits = projects.filter((_, n) => theirs[n] && (theirs[n] === want || theirs[n]!.endsWith(`.${want}`)));
  const one = fits.length === 1 ? fits[0]! : projects.length === 1 ? projects[0]! : null;
  const before = await integrationFor(site.id, 'supabase');
  // Signing in again keeps the project already chosen, when this sign-in may still open it.
  const kept = projects.find((p) => p.id === before?.config.property) ?? one;
  const i = await saveIntegration(site.id, 'supabase', {
    config: {
      via: 'signin',
      property: kept?.id ?? null,
      propertyName: kept?.name ?? null,
      choices: projects,
      connectedBy: by,
      ...(kept && kept.id === before?.config.property ? {} : { initialSyncDone: false, lastSyncAt: 0 }),
    },
    hidden: sealGrant(grant),
  });
  await setIntegrationStatus(i.id, 'ok');
  say(site.id);
  return { project: kept?.id ?? null };
}

export async function chooseSupabase(site: Site, project: string): Promise<void> {
  const i = await integrationFor(site.id, 'supabase');
  const one = ((i?.config.choices as Project[] | undefined) ?? []).find((c) => c.id === project);
  if (!i || !one) throw new Error('Pick one from the list.');
  await saveIntegration(site.id, 'supabase', {
    config: { property: one.id, propertyName: one.name, initialSyncDone: false, lastSyncAt: 0 },
  });
  say(site.id);
}

const dayIn = (zone: string, at: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** The last `n` days of a site's own calendar, today first. */
export function lastDays(zone: string, n: number, now: number): string[] {
  const today = Date.parse(`${dayIn(zone, now)}T00:00:00Z`);
  return Array.from({ length: n }, (_, k) => new Date(today - k * 86_400_000).toISOString().slice(0, 10));
}

/**
 * Count the new accounts of each day: 90 days the first time, then the last three. Returns how many it
 * counted.
 */
export async function readSupabase(
  site: Site,
  now = Date.now(),
  save: typeof insertRows = insertRows,
): Promise<number> {
  const i = await integrationFor(site.id, 'supabase');
  const project = i?.config.property as string | null | undefined;
  if (!i || !project) return 0;
  // Days are the site's own; a changed time zone moves every midnight, so all of them are counted again.
  const whole = !i.config.initialSyncDone || i.config.zone !== site.timezone;
  const days = lastDays(site.timezone, whole ? FIRST_DAYS : FRESH_DAYS, now);
  let rows: OutsideRow[];
  try {
    const said = await ask<unknown>(
      await accessFor(SUPABASE_APP, site.id, now),
      'POST',
      `/v1/projects/${encodeURIComponent(project)}/database/query/read-only`,
      { query: NEW_ACCOUNTS, parameters: [site.timezone, days.length + 1], disable_statement_timeout: false },
    );
    if (!Array.isArray(said)) throw new Error("Supabase's answer wasn't a list of days.");
    const counted = new Map((said as Array<{ day?: unknown; n?: unknown }>).map((r) => [String(r.day), Number(r.n)]));
    // Every day is written, a 0 too: an account deleted since then must be able to bring its day back down.
    rows = days.map((date) => {
      const n = counted.get(date) ?? 0;
      if (!Number.isInteger(n) || n < 0) throw new Error("Supabase's answer had a day without a number.");
      return { site_id: site.id, provider: 'supabase', date, dim: '', key: '', visits: n };
    });
  } catch (e) {
    await setIntegrationStatus(i.id, 'error', (e as Error).message.slice(0, 300));
    say(site.id);
    throw e;
  }
  await save(OUTSIDE, rows);
  await saveIntegration(site.id, 'supabase', {
    config: { initialSyncDone: true, lastSyncAt: now, zone: site.timezone },
  });
  await setIntegrationStatus(i.id, 'ok');
  say(site.id);
  return rows.reduce((sum, r) => sum + (r.visits ?? 0), 0);
}

const HOUR = 3_600_000;
const AT_ONCE = 8;

/** Every connected site, about once an hour. One that failed is tried again the next hour. */
export async function readSupabaseDue(now = Date.now()): Promise<number> {
  if (!SUPABASE_APP.client()) return 0;
  const waiting: Site[] = [];
  for (const { site_id } of await db.all<{ site_id: string }>(
    "SELECT site_id FROM integrations WHERE provider = 'supabase'",
  )) {
    const site = getSite(site_id);
    const i = site && (await integrationFor(site_id, 'supabase'));
    if (!site || !i?.config.property || now - Number(i.config.lastSyncAt ?? 0) < HOUR - 5 * 60_000) continue;
    // Signed out for good: only the owner can bring it back, so it isn't asked every hour forever.
    if (i.status === 'error' && /signed us out/.test(i.last_error ?? '')) continue;
    waiting.push(site);
  }
  let n = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let site = waiting.pop(); site; site = waiting.pop()) {
        try {
          await readSupabase(site);
          n++;
        } catch (e) {
          console.error('[supabase] counting new accounts', site.domain, (e as Error).message);
        }
      }
    }),
  );
  return n;
}
