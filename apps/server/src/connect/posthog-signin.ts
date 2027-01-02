import type { Site } from '../db/app';
import { orElse } from '../lib/fellback';
import { publish } from '../live/live';
import { integrationFor, saveIntegration, setIntegrationStatus, type Integration } from '../revenue/integrations';
import { MOST_EVENTS, POSTHOG_APP, eventNames, makeDestination, posthog, posthogHost, type Region } from './posthog';
import { accessFor, hostOf, sealGrant, signinNet, type Grant } from './signin';

/**
 * PostHog in one press: sign in there, and we find the project that is this website by the addresses it
 * lists, and the names of the events it knows. The owner taps the ones worth knowing (a sign-up, a payment),
 * and our signed webhook is made for exactly those (posthog.ts). No project number, no key, no names to type.
 */

const say = (siteId: string) => publish(siteId, 'grow', { type: 'connect', id: 'posthog' });

interface Whoami {
  active?: unknown;
  scoped_teams?: unknown;
  current_team_id?: unknown;
}

/** Which of PostHog's two clouds the owner is on, and the projects they allowed (empty: all of theirs). */
async function whereIs(access: string): Promise<{ region: Region; only: string[]; now: string | null }> {
  for (const region of ['us', 'eu'] as const) {
    const res = await signinNet.fetch(`${posthogHost(region)}/oauth/introspect/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: access }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const said = (await res.json().catch(() => ({}))) as Whoami;
    if (!res.ok || said.active !== true) continue;
    return {
      region,
      only: Array.isArray(said.scoped_teams) ? said.scoped_teams.map(String) : [],
      now: said.current_team_id ? String(said.current_team_id) : null,
    };
  }
  throw new Error('PostHog signed you in but neither of its clouds knows the sign-in. Try again in a minute.');
}

interface Project {
  id: string;
  name: string;
  hosts: string[];
}

const LOOK_AT = 20;

async function projectsOf(region: Region, access: string, only: string[], now: string | null): Promise<Project[]> {
  // A sign-in limited to some projects may not list them all, and doesn't need to: it says which.
  const ids = only.length
    ? only
    : (
        (
          await posthog<{ results?: Array<{ id?: unknown }> }>(region, access, 'GET', '/api/projects/?limit=100').catch(
            orElse({ results: now ? [{ id: now }] : [] }, '[posthog] the list of projects', region),
          )
        ).results ?? []
      ).map((p) => String(p.id));
  const good = ids.filter((id) => /^\d{1,12}$/.test(id)).slice(0, LOOK_AT);
  const read = await Promise.all(
    good.map((id) =>
      posthog<{ id?: unknown; name?: unknown; app_urls?: unknown }>(
        region,
        access,
        'GET',
        `/api/projects/${id}/`,
      ).catch(orElse(null, '[posthog] one project', id)),
    ),
  );
  return read.flatMap((p, n) =>
    p
      ? [
          {
            id: good[n]!,
            name: String(p.name ?? `Project ${good[n]}`).slice(0, 100),
            hosts: (Array.isArray(p.app_urls) ? p.app_urls : []).map(hostOf).filter(Boolean),
          },
        ]
      : [],
  );
}

/**
 * The project whose own addresses include this site (or a wildcard over it). One clear match, or the owner
 * picks.
 */
export function matchProject(domain: string, projects: Project[]): Project | null {
  const want = hostOf(domain);
  const fits = projects.filter((p) =>
    p.hosts.some(
      (h) =>
        h === want ||
        h.endsWith(`.${want}`) ||
        (h.startsWith('*.') && (want === h.slice(2) || want.endsWith(h.slice(1)))),
    ),
  );
  if (fits.length === 1) return fits[0]!;
  return projects.length === 1 ? projects[0]! : null;
}

/** Words that say somebody did something worth money or a name: shown first, already ticked. */
const WORTH =
  /sign[ _-]?up|signed[ _-]?up|register|account[ _-]?created|created[ _-]?account|subscri|purchase|paid|payment|checkout|order|trial|upgrade|book(ed|ing)|lead|contact/i;

export interface Offer {
  id: string;
  name: string;
  /** ticked before the owner looks */
  on: boolean;
}

/** The site's own events, the newest used first, without the ones PostHog makes by itself (they start with $). */
export function offersFrom(names: string[]): Offer[] {
  const own = [...new Set(names)].filter((n) => n && !n.startsWith('$') && n.length <= 100);
  const worth = own.filter((n) => WORTH.test(n));
  return [...worth, ...own.filter((n) => !worth.includes(n))]
    .slice(0, 60)
    .map((n) => ({ id: n, name: n, on: worth.indexOf(n) >= 0 && worth.indexOf(n) < MOST_EVENTS }));
}

async function offersOf(region: Region, access: string, project: string): Promise<Offer[]> {
  const r = await posthog<{ results?: Array<{ name?: unknown }> }>(
    region,
    access,
    'GET',
    `/api/projects/${project}/event_definitions/?limit=200&ordering=-last_seen_at`,
  );
  return offersFrom((r.results ?? []).map((e) => String(e.name ?? '')));
}

/** Back from PostHog's page with a sign-in: keep it sealed, find the project, and offer its events. */
export async function savePosthogSignIn(site: Site, grant: Grant, by: string): Promise<void> {
  const before = await integrationFor(site.id, 'posthog');
  // Already sending: the owner only signed in again. The new sign-in replaces the old one and nothing else
  // changes.
  if (before?.config.destination) {
    if (before.config.via === 'signin') await saveIntegration(site.id, 'posthog', { hidden: sealGrant(grant) });
    await setIntegrationStatus(before.id, 'ok');
    return say(site.id);
  }
  const { region, only, now } = await whereIs(grant.access);
  const projects = await projectsOf(region, grant.access, only, now);
  const one = matchProject(site.domain, projects);
  const offers = one ? await offersOf(region, grant.access, one.id) : [];
  const i = await saveIntegration(site.id, 'posthog', {
    config: {
      via: 'signin',
      region,
      project: one?.id ?? null,
      propertyName: one?.name ?? null,
      choices: projects.map(({ id, name }) => ({ id, name })),
      offers,
      connectedBy: by,
    },
    hidden: { ...sealGrant(grant), keyEnc: null },
  });
  await setIntegrationStatus(i.id, 'ok');
  say(site.id);
}

/** What the tile asks next: which project, then which events. Null once it is set up. */
export function posthogAsks(
  i: Integration,
): { pick: 'one' | 'some'; choices: Array<{ id: string; name: string; on?: boolean }> } | null {
  if (i.config.destination) return null;
  if (!i.config.project)
    return { pick: 'one', choices: (i.config.choices as Array<{ id: string; name: string }> | undefined) ?? [] };
  return { pick: 'some', choices: (i.config.offers as Offer[] | undefined) ?? [] };
}

/** The owner tapped a project, or the events to send. */
export async function choosePosthog(site: Site, picked: string[]): Promise<void> {
  const i = await integrationFor(site.id, 'posthog');
  if (!i || i.config.via !== 'signin' || i.config.destination) throw new Error('Connect PostHog again.');
  const region = i.config.region as Region;
  const access = await accessFor(POSTHOG_APP, site.id);
  if (!i.config.project) {
    const one = ((i.config.choices as Array<{ id: string; name: string }> | undefined) ?? []).find(
      (c) => c.id === picked[0],
    );
    if (!one) throw new Error('Pick one from the list.');
    await saveIntegration(site.id, 'posthog', {
      config: { project: one.id, propertyName: one.name, offers: await offersOf(region, access, one.id) },
    });
  } else {
    const offered = new Set(((i.config.offers as Offer[] | undefined) ?? []).map((o) => o.id));
    const events = eventNames(picked);
    if (!events.every((e) => offered.has(e))) throw new Error('Pick from the list.');
    await makeDestination(site, i, region, String(i.config.project), access, events);
    await setIntegrationStatus(i.id, 'ok');
  }
  say(site.id);
}
