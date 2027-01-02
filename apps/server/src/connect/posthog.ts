import { createHmac, randomBytes } from 'node:crypto';
import { POSTHOG_ID } from '@ranktape/shared';
import { Hono } from 'hono';
import { rowsSaved } from '../api/fresh';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { config } from '../config';
import { getSite, updateSite, type Site } from '../db/app';
import { chTime, EVENTS, eventBuffer, query, type EventRow } from '../db/clickhouse';
import { savedBefore } from '../ingest/dedup';
import { randomToken, safeEqual, sha256Hex } from '../lib/crypto';
import { orElse } from '../lib/fellback';
import { HttpError, readJson } from '../lib/http';
import { visitForPosthog, type Touch } from '../revenue/attribution';
import { serverKey } from '../ops/keys';
import { accessFor, giveBack, type App } from './signin';
import {
  deleteIntegration,
  getIntegration,
  integrationFor,
  integrationHidden,
  integrationSecret,
  saveIntegration,
  type Integration,
} from '../revenue/integrations';

const POSTHOG_HOSTS: Record<'us' | 'eu', string> = { us: 'https://us.posthog.com', eu: 'https://eu.posthog.com' };
export type Region = keyof typeof POSTHOG_HOSTS;
let hosts: Record<Region, string> = { ...POSTHOG_HOSTS };
/** Tests point the two regions at a stand-in PostHog. */
export function setPosthogHosts(next: Partial<Record<Region, string>> | null): void {
  hosts = next ? { ...hosts, ...next } : { ...POSTHOG_HOSTS };
}

/**
 * Signing in at PostHog instead of pasting a key. PostHog reads who we are from a page of ours (clientPage),
 * so there is nothing to register and no secret. We ask for three things: which projects there are, the names
 * of their events, and to make our one webhook. Never a person's profile, a recording or a query.
 */
export const POSTHOG_SCOPES = ['project:read', 'event_definition:read', 'hog_function:write'];
export const clientPageUrl = (): string => `${config.appUrl}/oauth/ranktape.json`;
export const POSTHOG_APP: App = {
  id: 'posthog',
  name: 'PostHog',
  authorize: 'https://oauth.posthog.com/oauth/authorize/',
  token: 'https://oauth.posthog.com/oauth/token/',
  scopes: POSTHOG_SCOPES,
  says: 'nothing',
  // PostHog fetches that page itself, so it has to be a real address on the internet.
  client: () => (config.appUrl.startsWith('https://') ? { id: clientPageUrl() } : null),
  giveBack: (g, client) => ({
    url: 'https://oauth.posthog.com/oauth/revoke/',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: g.refresh ?? g.access, client_id: client.id }).toString(),
    },
  }),
};

export const posthogHost = (region: Region): string => hosts[region];

const EVENT_NAME = /^[^\u0000-\u001f]{1,100}$/;
export const MOST_EVENTS = 10;

function signingSecret(): string {
  return `whsec_${randomBytes(32).toString('base64')}`;
}

/** Whether a delivery carries a good Standard Webhooks signature from the secret we gave PostHog. */
export function signedByPosthog(
  secret: string,
  h: { id?: string | null; ts?: string | null; sig?: string | null },
  body: string,
  now = Date.now(),
): 'ok' | 'unsigned' | 'bad' {
  if (!h.id && !h.ts && !h.sig) return 'unsigned';
  if (!h.id || !h.ts || !h.sig) return 'bad';
  const at = Number(h.ts);
  // Five minutes either way, as the Standard Webhooks spec suggests, so an old delivery can't be played
  // again.
  if (!Number.isFinite(at) || Math.abs(now / 1000 - at) > 300) return 'bad';
  const want = createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64'))
    .update(`${h.id}.${h.ts}.${body}`)
    .digest('base64');
  return h.sig.split(' ').some((part) => {
    const [v, s] = part.split(',');
    return v === 'v1' && s !== undefined && safeEqual(s, want);
  })
    ? 'ok'
    : 'bad';
}

/**
 * One call to PostHog. With `goneIsDone`, a 404 means the thing is already gone, which is what a removal
 * wants.
 */
export async function posthog<T>(
  region: Region,
  key: string,
  method: string,
  path: string,
  body?: unknown,
  goneIsDone = false,
): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${hosts[region]}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new HttpError(502, `PostHog didn't answer (${(e as Error).message}). Try again in a minute.`);
  }
  const text = await r.text();
  if (r.status === 404 && goneIsDone) return {} as T;
  // PostHog's sign-in keys start with pha_ (posthog/auth.py); a key somebody pasted starts with phx_.
  if (key.startsWith('pha_') && (r.status === 401 || r.status === 403))
    throw new HttpError(
      400,
      "PostHog didn't allow that. Connect PostHog again, and say yes to everything it asks for this project.",
    );
  if (r.status === 401)
    throw new HttpError(
      400,
      "PostHog didn't accept this key. Copy it again from PostHog → Settings → Personal API keys.",
    );
  if (r.status === 403)
    throw new HttpError(
      400,
      'This key may not make destinations. Make a new key with "Hog function: Write" for this project.',
    );
  if (r.status === 404)
    throw new HttpError(
      400,
      `PostHog has no project ${path.split('/')[3]} in the ${region.toUpperCase()} region. Check the project ID and the region.`,
    );
  if (!r.ok) throw new HttpError(502, `PostHog said ${r.status}: ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** The destination we make: PostHog's own webhook template, signed, sending only the chosen events. */
function destinationBody(url: string, secret: string, events: string[]) {
  return {
    type: 'destination',
    name: 'RankTape',
    description: 'Sends these events to RankTape, which ties each one to the visit and source that brought the person.',
    template_id: 'template-webhook',
    enabled: true,
    inputs: {
      url: { value: url },
      method: { value: 'POST' },
      body: { value: { event: '{event}', person: '{person}' } },
      signing_secret: { value: secret },
      signing_format: { value: 'standard_webhooks' },
    },
    filters: {
      events: events.map((name, order) => ({ id: name, name, type: 'events', order })),
      filter_test_accounts: false,
    },
  };
}

export interface PosthogLink {
  region: Region;
  project: string;
  events: string[];
  connected_at: number;
  last_at: number | null;
  /** PostHog events kept in the last 30 days, and how many found the visit that brought the person */
  received: number;
  tied: number;
}

async function posthogView(site: Site, i: Integration | null): Promise<PosthogLink | null> {
  // Signed in, but the events aren't picked yet (posthog-signin.ts): nothing is being sent, so there is
  // nothing to show.
  if (!i?.config.destination) return null;
  const c = i.config as Record<string, unknown>;
  const [n] = await query<{ received: number; tied: number }>(
    `SELECT count() AS received, countIf(props['tied'] = 'visit') AS tied FROM ${EVENTS}
     WHERE site_id = {site:String} AND type = 'event' AND props['from'] = 'posthog' AND ts > now() - INTERVAL 30 DAY`,
    { site: site.id },
  ).catch(orElse([{ received: 0, tied: 0 }], '[posthog] the events kept, for the card', site.domain));
  return {
    region: c.region as Region,
    project: String(c.project),
    events: (c.events as string[]) ?? [],
    connected_at: Number(c.connected_at) || 0,
    last_at: Number(c.last_at) || null,
    received: Number(n?.received ?? 0),
    tied: Number(n?.tied ?? 0),
  };
}

async function linkPosthog(
  site: Site,
  input: { region?: unknown; project?: unknown; key?: unknown; events?: unknown },
): Promise<PosthogLink> {
  const region = input.region === 'eu' ? 'eu' : input.region === 'us' ? 'us' : null;
  if (!region) throw new HttpError(400, 'Choose US or EU: the region your PostHog address starts with.');
  const project = String(input.project ?? '').trim();
  if (!/^\d{1,12}$/.test(project))
    throw new HttpError(400, 'The project ID is a number, shown in PostHog → Settings → Project.');
  const key = String(input.key ?? '').trim();
  if (!/^ph[a-z]_[A-Za-z0-9_-]{10,200}$/.test(key))
    throw new HttpError(400, 'That is not a PostHog personal API key (it starts with "phx_").');
  const events = eventNames(input.events);
  const before = await integrationFor(site.id, 'posthog');
  if (before?.config.destination)
    throw new HttpError(409, 'PostHog is already connected. Disconnect it first to change it.');
  // A sign-in that was never finished: the key replaces it.
  if (before) await deleteIntegration(site.id, before.id);

  const i = await saveIntegration(site.id, 'posthog', {
    config: { via: 'own', region, project, events, connected_at: Date.now() },
    hidden: { keyEnc: key },
  });
  try {
    return await makeDestination(site, i, region, project, key, events);
  } catch (e) {
    await deleteIntegration(site.id, i.id);
    throw e;
  }
}

/** The events an owner chose, tidied, or a plain reason why they can't be sent. */
export function eventNames(raw: unknown): string[] {
  const events = [...new Set((Array.isArray(raw) ? raw : []).map((e) => String(e).trim()).filter(Boolean))];
  if (!events.length || events.length > MOST_EVENTS || !events.every((e) => EVENT_NAME.test(e)))
    throw new HttpError(400, `Name 1 to ${MOST_EVENTS} events to send, as PostHog shows them (for example signed_up).`);
  return events;
}

/** Our signed webhook, made in their project with whatever lets us in: the owner's key, or their sign-in. */
export async function makeDestination(
  site: Site,
  i: Integration,
  region: Region,
  project: string,
  key: string,
  events: string[],
): Promise<PosthogLink> {
  const secret = signingSecret();
  const token = randomToken(18);
  // Kept before it is made, so the first delivery can be checked however fast it comes.
  await saveIntegration(site.id, 'posthog', {
    secret,
    config: { region, project, events },
    hidden: { tokenEnc: token },
  });
  const made = await posthog<{ id: string }>(
    region,
    key,
    'POST',
    `/api/projects/${project}/hog_functions/`,
    destinationBody(deliveryUrl(i.id, token), secret, events),
  );
  if (!made.id) throw new HttpError(502, 'PostHog made the destination but gave no id back.');
  const saved = await saveIntegration(site.id, 'posthog', {
    config: { destination: made.id, connected_at: Date.now() },
  });
  // Read again: PostHog may have taken seconds, and another setting may have changed meanwhile.
  await updateSite(site.id, { settings: { ...(getSite(site.id) ?? site).settings, posthog: true } });
  return (await posthogView(site, saved))!;
}

function deliveryUrl(id: string, token: string): string {
  return `${config.appUrl}/api/posthog/deliveries/${id}/${token}`;
}

/**
 * Removes our destination from their PostHog and gives a sign-in back. False when PostHog couldn't be
 * reached.
 */
export async function cutPosthog(siteId: string): Promise<boolean> {
  const i = await integrationFor(siteId, 'posthog');
  if (!i) return true;
  const c = i.config as Record<string, unknown>;
  const bySignIn = c.via === 'signin';
  let removed = !c.destination;
  if (c.destination) {
    const key = bySignIn
      ? await accessFor(POSTHOG_APP, siteId).catch(
          orElse(null, '[posthog] the sign-in, to remove our destination', siteId),
        )
      : await integrationHidden(i.id, 'keyEnc');
    try {
      if (key) {
        await posthog(
          c.region as Region,
          key,
          'PATCH',
          `/api/projects/${c.project}/hog_functions/${c.destination}/`,
          { deleted: true },
          true,
        );
        removed = true;
      }
    } catch (e) {
      console.error('[posthog] removing the destination failed, removing ours anyway:', siteId, (e as Error).message);
    }
  }
  if (bySignIn) await giveBack(POSTHOG_APP, siteId);
  return removed;
}

/** Their side, then ours. Says so when PostHog couldn't be reached. */
export async function unlinkPosthog(site: Site): Promise<{ removedInPosthog: boolean }> {
  const i = await integrationFor(site.id, 'posthog');
  if (!i) return { removedInPosthog: true };
  const removedInPosthog = await cutPosthog(site.id);
  await deleteIntegration(site.id, i.id);
  await updateSite(site.id, { settings: { ...(getSite(site.id) ?? site).settings, posthog: false } });
  return { removedInPosthog };
}

interface Delivery {
  event?: {
    uuid?: unknown;
    event?: unknown;
    distinct_id?: unknown;
    properties?: Record<string, unknown>;
    timestamp?: unknown;
  };
}

/**
 * The row a PostHog event becomes: a named event on the visit it belongs to, or on its own when none is
 * known.
 */
export function rowFor(
  site: Site,
  ev: { uuid: string; name: string; distinctId: string; at: number; url: string },
  touch: Touch | null,
): EventRow {
  const own = `ph_${sha256Hex(site.id + ev.distinctId).slice(0, 16)}`;
  let path = '';
  try {
    path = ev.url ? new URL(ev.url).pathname.slice(0, 300) : '';
  } catch {}
  return {
    site_id: site.id,
    ts: chTime(ev.at),
    type: 'event',
    name: ev.name,
    visitor_id: touch?.visitor_id || own,
    session_id: touch?.session_id || own,
    pageview_id: '',
    hostname: site.domain,
    path: path || touch?.entry_path || '',
    entry_path: touch?.entry_path || '',
    channel: touch?.channel || 'unattributed',
    source: touch?.source || 'Unattributed',
    ai_engine: touch?.ai_engine || '',
    referrer_host: touch?.referrer_host || '',
    referrer_path: touch?.referrer_path || '',
    via: touch?.via || '',
    utm_source: touch?.utm_source || '',
    utm_medium: touch?.utm_medium || '',
    utm_campaign: touch?.utm_campaign || '',
    utm_term: touch?.utm_term || '',
    utm_content: touch?.utm_content || '',
    link_id: touch?.link_id || '',
    click_id: touch?.click_id || '',
    user_id: touch?.user_id || '',
    country: touch?.country || '',
    region: touch?.region || '',
    city: touch?.city || '',
    lat: 0,
    lon: 0,
    device: touch?.device || '',
    browser: touch?.browser || '',
    os: touch?.os || '',
    screen_w: 0,
    props: { from: 'posthog', tied: touch ? 'visit' : 'none' },
    revenue: 0,
    currency: site.currency,
    eid: `ph_${ev.uuid}`.slice(0, 80),
    engaged_ms: 0,
    scroll_pct: 0,
    rage_clicks: 0,
    dead_clicks: 0,
    hesitations: 0,
    tab_aways: 0,
    copies: 0,
    errors: 0,
    exit_intent: 0,
    lcp_ms: 0,
    cls: 0,
    inp_ms: 0,
  };
}

/** Events saved in the last moments, by website: one PostHog project may send the same event to two of them. */
const recent = new Set<string>();

/** One delivery: checked, read, tied to its visit and saved once. */
export async function takeDelivery(
  id: string,
  token: string,
  headers: Headers,
  body: string,
  now = Date.now(),
): Promise<{ status: number; said: string }> {
  const i = await getIntegration(id);
  if (!i || i.provider !== 'posthog') return { status: 404, said: 'unknown' };
  const c = i.config as Record<string, unknown>;
  const secret = await integrationSecret(i.id);
  const signed = secret
    ? signedByPosthog(
        secret,
        { id: headers.get('webhook-id'), ts: headers.get('webhook-timestamp'), sig: headers.get('webhook-signature') },
        body,
        now,
      )
    : 'bad';
  // A delivery with a signature must carry a good one. Without one (a PostHog that doesn't sign yet), the
  // address's own long secret part must match.
  const ours = signed === 'unsigned' ? await integrationHidden(i.id, 'tokenEnc') : null;
  if (signed === 'bad' || (signed === 'unsigned' && !(ours && safeEqual(token, ours))))
    return { status: 401, said: 'not signed by this PostHog' };
  const site = getSite(i.site_id);
  if (!site) return { status: 404, said: 'unknown site' };
  let d: Delivery;
  try {
    d = JSON.parse(body) as Delivery;
  } catch {
    return { status: 400, said: 'not JSON' };
  }
  const e = d.event;
  const name = typeof e?.event === 'string' ? e.event.slice(0, 100) : '';
  const uuid = typeof e?.uuid === 'string' ? e.uuid.slice(0, 64) : '';
  if (!name || !uuid) return { status: 400, said: 'no event' };
  // Only what the owner chose (PostHog filters too; a changed filter in PostHog doesn't widen what we keep).
  if (!((c.events as string[]) ?? []).includes(name)) return { status: 200, said: 'not chosen' };
  const parsed = typeof e!.timestamp === 'string' ? Date.parse(e!.timestamp) : NaN;
  const at = Number.isFinite(parsed) ? Math.min(parsed, now + 5 * 60_000) : now;
  const eid = `ph_${uuid}`.slice(0, 80);
  const seen = `${site.id}:${eid}`;
  // PostHog sends again when an answer is slow: a repeat seconds later is caught here, a later one in the
  // database.
  if (recent.has(seen) || (await savedBefore(site.id, eid, at))) return { status: 200, said: 'already saved' };
  recent.add(seen);
  if (recent.size > 5000) recent.delete(recent.values().next().value!);
  const props = e!.properties ?? {};
  const distinctId = typeof e!.distinct_id === 'string' ? e!.distinct_id.slice(0, 200) : '';
  const ids = [props.$device_id, distinctId].filter((v): v is string => typeof v === 'string' && POSTHOG_ID.test(v));
  // Can't look the visit up right now: the event is still kept, on its own, and the log says why.
  const touch = await visitForPosthog(site, ids, at).catch(
    orElse(null, '[posthog] the visit for an event', site.domain),
  );
  eventBuffer.push(
    rowFor(
      site,
      { uuid, name, distinctId, at, url: typeof props.$current_url === 'string' ? props.$current_url : '' },
      touch,
    ),
  );
  rowsSaved(site.id);
  // When the last one arrived, for the connection's card. Written at most once a minute.
  if (now - (Number(c.last_at) || 0) > 60_000) await saveIntegration(site.id, 'posthog', { config: { last_at: now } });
  return { status: 200, said: touch ? 'tied to its visit' : 'saved, no visit known' };
}

/** The owner's screen: connect, see, disconnect. */
export const posthogRoutes = new Hono<AppEnv>();
posthogRoutes.get('/:site/posthog', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  // One press (Grow > Connect), once a real sign-in has worked on this server (own.ts); the key form stays
  // for the rest.
  const onePress = POSTHOG_APP.client() !== null && (serverKey('proved') ?? '').split(',').includes('posthog');
  return c.json({ link: await posthogView(site, await integrationFor(site.id, 'posthog')), onePress });
});
posthogRoutes.post('/:site/posthog', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  return c.json({ link: await linkPosthog(site, (await readJson(c)) as Record<string, unknown>) });
});
posthogRoutes.delete('/:site/posthog', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  return c.json(await unlinkPosthog(site));
});

/** PostHog's deliveries. Nothing is read before the signature (or the address's secret part) is checked. */
export const posthogDeliveries = new Hono();
posthogDeliveries.post('/deliveries/:id/:token', async (c) => {
  const body = await c.req.text();
  if (body.length > 256_000) return c.json({ ok: false }, 413);
  const r = await takeDelivery(c.req.param('id'), c.req.param('token'), c.req.raw.headers, body);
  return c.json({ ok: r.status === 200, said: r.said }, r.status as 200);
});
