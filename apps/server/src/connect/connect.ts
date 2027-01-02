import { db, getSite, type Site } from '../db/app';
import { EVENTS, GSC, OUTSIDE, command, query } from '../db/clickhouse';
import { LATEST_READ } from '../gsc/fresh';
import { publish } from '../live/live';
import {
  integrationFor,
  listIntegrations,
  saveIntegration,
  setIntegrationStatus,
  type Integration,
} from '../revenue/integrations';
import { pool } from '@ranktape/engine';
import {
  GA_SCOPE,
  askGoogle,
  askWith,
  cacheAccessToken,
  disconnectGsc,
  giveBack,
  listPropertiesWith,
  matchProperty,
  pickProperty,
  syncGsc,
} from '../gsc/gsc';
import { AT_ONCE, OTHER, SOON, afterFailure, again, isNo, patient, restingAfterNo } from '../gsc/patience';
import { accountsOf, asker, composioOn, removeAccount } from './composio';
import { busy } from '../lib/load';
import { ga4Properties, matchGa4, syncGa4, type Ga4Property } from './ga4';
import { orElse } from '../lib/fellback';
import { googleEnabled, type GoogleTokens } from '../lib/google';
import { removeDrain } from '../vercel/drain';
import { OWN, isProved, removeOwn } from './own';
import { readSupabaseDue } from './supabase';

/**
 * Other platforms, connected in a few clicks: the customer signs in on the platform's own page, we find the
 * right property by the site's domain, read the history once, and then read the newest days every day. Each
 * one is a row in integrations (via: composio), so it's encrypted, listed and removed with everything else.
 */
export interface Platform {
  id: string;
  /** Composio's name for it */
  toolkit: string;
  name: string;
  recommended?: boolean;
  /**
   * we read its data. The others show as coming, because a button that connects and then shows nothing would
   * be a lie.
   */
  ready: boolean;
  own?: boolean;
}

/**
 * Payment companies are not here: they write to us about each sale (revenue/providers.ts), and nine of them
 * work today.
 */
export const PLATFORMS: Platform[] = [
  { id: 'gsc', toolkit: 'google_search_console', name: 'Search Console', recommended: true, ready: true },
  { id: 'ga4', toolkit: 'google_analytics', name: 'Google Analytics', recommended: true, ready: true },
  { id: 'vercel', toolkit: '', name: 'Vercel', recommended: true, ready: true, own: true },
  { id: 'github', toolkit: '', name: 'GitHub', ready: true, own: true },
  { id: 'supabase', toolkit: '', name: 'Supabase', ready: true, own: true },
  { id: 'posthog', toolkit: '', name: 'PostHog', ready: true, own: true },
  { id: 'googleads', toolkit: 'googleads', name: 'Google Ads', ready: false },
  { id: 'metaads', toolkit: 'metaads', name: 'Meta Ads', ready: false },
  { id: 'youtube', toolkit: 'youtube', name: 'YouTube', ready: false },
  { id: 'instagram', toolkit: 'instagram', name: 'Instagram', ready: false },
  { id: 'facebook', toolkit: 'facebook', name: 'Facebook', ready: false },
  { id: 'linkedin', toolkit: 'linkedin', name: 'LinkedIn', ready: false },
  { id: 'tiktok', toolkit: 'tiktok', name: 'TikTok', ready: false },
  { id: 'x', toolkit: 'twitter', name: 'X', ready: false },
  { id: 'pinterest', toolkit: 'pinterest', name: 'Pinterest', ready: false },
  { id: 'mailchimp', toolkit: 'mailchimp', name: 'Mailchimp', ready: false },
  { id: 'klaviyo', toolkit: 'klaviyo', name: 'Klaviyo', ready: false },
  { id: 'brevo', toolkit: 'brevo', name: 'Brevo', ready: false },
];

export const platformById = (id: string): Platform | undefined => PLATFORMS.find((p) => p.id === id);

type ConnectState = 'off' | 'ready' | 'choose' | 'reading' | 'live' | 'error';

export interface Connection {
  id: string;
  name: string;
  recommended: boolean;
  ready: boolean;
  own: boolean;
  state: ConnectState;
  /** the property it reads */
  property: string | null;
  /** the ones to pick from: one of them, or (PostHog's events) some */
  choices: Array<{ id: string; name: string; on?: boolean }>;
  pick: 'one' | 'some';
  /** only the person who runs this server sees it: no real sign-in has worked with it yet (own.ts) */
  testing: boolean;
  lastReadAt: number | null;
  error: string | null;
  /** how far the first read has got */
  months: number;
  /**
   * what's here so far; visits and rows are null when the visits database couldn't be asked just now (never a
   * 0 nobody counted)
   */
  from: string | null;
  to: string | null;
  /**
   * visits, clicks, releases, new accounts or events; null when they couldn't be counted just now (shown as
   * "–")
   */
  visits: number | null;
  rows: number | null;
  /**
   * one plain line about what else it brings, said once on the tile (Vercel: AI reads from its logs, or that
   * Pro would)
   */
  note: string | null;
}

/**
 * What Vercel's logs add, in one line: sent already, or what Vercel Pro would send. Nothing while it's being
 * asked.
 */
function noteOf(p: Platform, i: Integration | undefined): string | null {
  if (p.id !== 'vercel' || !i?.config.property) return null;
  const drain = i.config.drain as { state?: string } | undefined;
  if (drain?.state === 'on') return "AI reads come straight from Vercel's logs.";
  if (drain?.state === 'pro') return 'On Vercel Pro, every AI read would come from its logs too, with no code.';
  return null;
}

/**
 * Where each read has got to, in one query per place for the whole screen. A place whose query failed is
 * missing from `counted`: its numbers are unknown, not 0.
 */
async function totals(
  siteId: string,
  withPosthog: boolean,
): Promise<{ seen: Map<string, { from: string; to: string; visits: number; rows: number }>; counted: Set<string> }> {
  const params = { site: siteId };
  const [outside, google, posthog] = await Promise.all([
    query<{ provider: string; first_day: string; last_day: string; total: number; n: number }>(
      `SELECT provider, toString(min(date)) AS first_day, toString(max(date)) AS last_day, sum(if(dim = '', visits, 0)) AS total, count() AS n
       FROM ${OUTSIDE} FINAL WHERE site_id = {site:String} GROUP BY provider`,
      params,
    ).catch(orElse(null, '[connect] what arrived from the platforms', siteId)),
    query<{ first_day: string; last_day: string; total: number; n: number }>(
      `SELECT toString(min(date)) AS first_day, toString(max(date)) AS last_day, sum(if(query = '', clicks, 0)) AS total, count() AS n
       FROM ${GSC} FINAL WHERE site_id = {site:String} AND ${LATEST_READ} HAVING n > 0`,
      params,
    ).catch(orElse(null, '[connect] what arrived from Search Console', siteId)),
    withPosthog
      ? query<{ first_day: string; last_day: string; n: number }>(
          `SELECT toString(toDate(min(ts))) AS first_day, toString(toDate(max(ts))) AS last_day, count() AS n
           FROM ${EVENTS} WHERE site_id = {site:String} AND type = 'event' AND props['from'] = 'posthog' HAVING n > 0`,
          params,
        ).catch(orElse(null, '[connect] what arrived from PostHog', siteId))
      : null,
  ]);
  const seen = new Map(
    (outside ?? []).map((r) => [
      r.provider,
      { from: r.first_day, to: r.last_day, visits: Number(r.total), rows: Number(r.n) },
    ]),
  );
  if (google?.[0])
    seen.set('gsc', {
      from: google[0].first_day,
      to: google[0].last_day,
      visits: Number(google[0].total),
      rows: Number(google[0].n),
    });
  if (posthog?.[0])
    seen.set('posthog', {
      from: posthog[0].first_day,
      to: posthog[0].last_day,
      visits: Number(posthog[0].n),
      rows: Number(posthog[0].n),
    });
  const counted = new Set(
    PLATFORMS.map((p) => p.id).filter(
      (id) => !RELEASES.includes(id) && (id === 'gsc' ? google : id === 'posthog' ? posthog : outside) !== null,
    ),
  );
  // Vercel and GitHub bring releases, kept with the others in Postgres.
  const releases = await db
    .all<{
      source: string;
      n: number;
      first: number;
      last: number;
    }>(
      "SELECT source, COUNT(*) AS n, MIN(at) AS first, MAX(at) AS last FROM deploys WHERE site_id = ? AND source IN ('vercel', 'github') GROUP BY source",
      siteId,
    )
    .catch(orElse(null, '[connect] the releases that arrived', siteId));
  if (releases) for (const id of RELEASES) counted.add(id);
  for (const r of releases ?? [])
    seen.set(r.source, {
      from: new Date(Number(r.first)).toISOString().slice(0, 10),
      to: new Date(Number(r.last)).toISOString().slice(0, 10),
      visits: Number(r.n),
      rows: Number(r.n),
    });
  return { seen, counted };
}

/** the platforms whose number is releases */
const RELEASES = ['vercel', 'github'];

const months = (from: string | null, to: string | null): number => {
  if (!from || !to) return 0;
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  return Math.max(1, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1);
};

export const byOurGoogle = (p: Platform): boolean => (p.id === 'gsc' || p.id === 'ga4') && googleEnabled();

export function stateOf(
  p: Platform,
  i: Integration | undefined,
  on = p.own ? OWN[p.id]!.on() : composioOn() || byOurGoogle(p),
): ConnectState {
  // Search Console connected another way is connected all the same, Composio or not: a Connect button next to
  // it would start over.
  const ours =
    i !== undefined &&
    i.config.via !== 'composio' &&
    i.has_secret &&
    // Analytics came for a pick: it was pressed, and no property names this site (takeAnalytics).
    ((p.id === 'gsc' && Boolean(i.config.property)) || (p.id === 'ga4' && i.config.via === 'google'));
  if (!p.ready || (!on && !ours)) return 'off';
  if (!i) return 'ready';
  if (p.id === 'posthog' && i.config.destination) return i.status === 'error' ? 'error' : 'live';
  if (p.own) {
    if (i.config.via !== (p.id === 'vercel' ? 'vercel' : 'signin')) return 'ready';
    if (i.status === 'error') return 'error';
    if (OWN[p.id]!.asks(i)) return 'choose';
    return i.config.initialSyncDone ? 'live' : 'reading';
  }
  if (i.config.via !== 'composio' && !ours) return 'ready';
  if (i.status === 'error') return 'error';
  if (!i.config.property) return 'choose';
  return i.config.initialSyncDone ? 'live' : 'reading';
}

/**
 * `runsServer`: the person looking runs this server, so they also see the ones no real sign-in has worked
 * with yet.
 */
export async function connections(
  site: Site,
  runsServer = false,
): Promise<{ on: boolean; composio: boolean; platforms: Connection[] }> {
  const saved = new Map((await listIntegrations(site.id)).map((i) => [i.provider, i]));
  const { seen, counted } = await totals(site.id, Boolean(saved.get('posthog')?.config.destination));
  const composio = composioOn();
  return {
    on:
      composio || googleEnabled() || PLATFORMS.some((p) => p.own && OWN[p.id]!.on() && (isProved(p.id) || runsServer)),
    composio,
    platforms: PLATFORMS.map((p) => {
      const i = saved.get(p.id);
      const here = seen.get(p.id);
      const known = counted.has(p.id);
      const property = (i?.config.property as string | null | undefined) ?? null;
      const asks = p.own && i ? OWN[p.id]!.asks(i) : null;
      const choices = asks?.choices ?? (i?.config.choices as Array<{ id: string; name: string }> | undefined) ?? [];
      const testing = Boolean(p.own) && !isProved(p.id);
      const state = stateOf(p, i);
      return {
        id: p.id,
        name: p.name,
        recommended: Boolean(p.recommended),
        ready: p.ready,
        own: Boolean(p.own),
        // Nobody is shown a button that has never been seen to work.
        state: testing && !runsServer && state === 'ready' ? 'off' : state,
        property: (i?.config.propertyName as string | undefined) ?? property,
        choices,
        pick: asks?.pick ?? 'one',
        testing,
        lastReadAt: Number(i?.config.lastSyncAt ?? 0) || null,
        error: i?.status === 'error' ? i.last_error : null,
        months: months(here?.from ?? null, here?.to ?? null),
        from: here?.from ?? null,
        to: here?.to ?? null,
        visits: known ? (here?.visits ?? 0) : null,
        rows: known ? (here?.rows ?? 0) : null,
        note: noteOf(p, i),
      };
    }),
  };
}

export const connectBack = (appUrl: string, domain: string, id: string): string =>
  `${appUrl}/?site=${encodeURIComponent(domain)}&view=grow&tab=connect&connected=${encodeURIComponent(id)}`;

const say = (siteId: string, id: string, extra: Record<string, unknown> = {}) =>
  publish(siteId, 'grow', { type: 'connect', id, ...extra });

/** A read is running for this site and platform. One at a time, however many times someone presses. */
const reading = new Set<string>();

const chosen = async (site: Site, id: string) => (await integrationFor(site.id, id))?.config.property;

async function readNow(site: Site, id: string): Promise<void> {
  const name = `${site.id} ${id}`;
  if (reading.has(name)) return;
  reading.add(name);
  let property: unknown;
  try {
    property = await chosen(site, id);
    if (id === 'ga4') await readGa4(site);
    else if (id === 'gsc') await syncGsc(site);
  } catch (e) {
    console.error(`[connect] ${id} read failed`, site.domain, (e as Error).message);
  } finally {
    reading.delete(name);
    say(site.id, id);
  }
  // Another one was picked in the middle of this read, and had to wait for it.
  const now = await chosen(site, id).catch(orElse(property, '[connect] the property after a read', site.domain));
  if (now && now !== property) await readNow(site, id);
}

async function readGa4(site: Site): Promise<void> {
  const i = await integrationFor(site.id, 'ga4');
  const property = i?.config.property as string | undefined;
  if (!i || !property) return;
  const keep = async (config: Record<string, unknown>) => {
    if ((await chosen(site, 'ga4')) !== property) throw new Error(OTHER);
    await saveIntegration(site.id, 'ga4', { config });
  };
  try {
    const progress = {
      backTo: (i.config.backTo as string | null) ?? null,
      backfillDone: Boolean(i.config.initialSyncDone),
      readAt: Number(i.config.lastSyncAt) || null,
    };
    const r = await syncGa4(site, property, progress, patient(await again(() => askGoogle(i))), {
      onMonth: async (done, of, month) => {
        await keep({ backTo: month });
        say(site.id, 'ga4', { done, of });
      },
      pause: 300,
    });
    // Whose clock Google's days follow, said on the chart when it isn't the site's (old.ts).
    await keep({
      backTo: r.backTo,
      initialSyncDone: r.backfillDone,
      lastSyncAt: Date.now(),
      lastSyncRows: r.rows,
      ...(r.timeZone ? { timeZone: r.timeZone } : {}),
    });
    await setIntegrationStatus(i.id, 'ok');
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === OTHER)
      await forgetOutside(site.id, 'ga4').catch(
        orElse(undefined, '[connect] days of the property before', site.domain),
      );
    // Anything that passes, Google's daily limit too: the next round carries on from where this stopped.
    else
      await afterFailure(
        i,
        /invalid_grant/i.test(msg)
          ? 'Google access was removed or expired. Connect Google Analytics again.'
          : isNo(e)
            ? msg.slice(0, 300)
            : null,
        Date.now(),
      );
    throw e;
  }
}

/** Gone when this returns: Home's chart is asked again straight after (old.ts). */
const forgetOutside = (siteId: string, provider: string) =>
  command(`DELETE FROM ${OUTSIDE} WHERE site_id = {site:String} AND provider = {provider:String}`, {
    site: siteId,
    provider,
  });

/** The customer is back from signing in, or the screen is checking whether they've finished. */
export async function finishLink(site: Site, p: Platform): Promise<boolean> {
  if (p.own) {
    const i = await integrationFor(site.id, p.id);
    return Boolean(i && i.config.via === (p.id === 'vercel' ? 'vercel' : 'signin') && i.status !== 'error');
  }
  const held = await integrationFor(site.id, p.id);
  if (held && held.config.via !== 'composio' && stateOf(p, held) !== 'ready') return held.status !== 'error';
  if (!composioOn()) return false;
  const account = (await accountsOf(site.id)).find((a) => a.toolkit === p.toolkit && a.status === 'ACTIVE');
  if (!account) return false;
  const before = await integrationFor(site.id, p.id);
  if (before?.config.via === 'composio' && before.config.accountId === account.id && before.status !== 'error')
    return true;

  if (p.id === 'ga4') {
    const props = await ga4Properties(asker(site.id, p.toolkit));
    const match = matchGa4(site.domain, props);
    await save(site, p, account.id, match?.id ?? null, match?.name ?? null, choicesOf(props));
  } else if (p.id === 'gsc') {
    const props = await listPropertiesWith(asker(site.id, p.toolkit));
    const match = matchProperty(site.domain, props);
    await save(
      site,
      p,
      account.id,
      match,
      match,
      props.map((x) => ({ id: x.siteUrl, name: x.siteUrl.replace(/^sc-domain:/, '') })),
    );
  }
  void readNow(site, p.id);
  return true;
}

/** What one yes at Google brought for Analytics. */
type AnalyticsSaid = 'reading' | 'choose' | 'unticked' | 'none';

export async function takeAnalytics(
  site: Site,
  tokens: GoogleTokens,
  who: { account: string | null; userId: string | null },
  opts: { pressed: boolean; props?: Ga4Property[]; fetcher?: typeof fetch },
): Promise<AnalyticsSaid> {
  if (!(tokens.scope ?? '').split(/\s+/).includes(GA_SCOPE) || !tokens.refresh_token) return 'unticked';
  const props = opts.props ?? (await ga4Properties(patient(askWith(tokens.access_token, opts.fetcher), SOON)));
  const before = await integrationFor(site.id, 'ga4');
  const kept = props.find((x) => x.id === before?.config.property) ?? null;
  const domain = site.domain.replace(/^www\./, '').toLowerCase();
  const named = props.filter((x) => x.host === domain);
  const match = kept ?? (opts.pressed ? matchGa4(site.domain, props) : named.length === 1 ? named[0]! : null);
  if (!match && (!opts.pressed || !props.length)) return 'none';
  // Composio held it before: its copy of the login goes, or two would be kept.
  const old = before?.config.via === 'composio' ? before.config.accountId : null;
  if (typeof old === 'string')
    await removeAccount(old).catch(orElse(undefined, '[connect] the older Analytics login at Composio', site.domain));
  const i = await saveIntegration(site.id, 'ga4', {
    secret: tokens.refresh_token,
    config: {
      via: 'google',
      accountId: null,
      account: who.account,
      connectedBy: who.userId,
      property: match?.id ?? null,
      propertyName: match?.name ?? null,
      choices: choicesOf(props).slice(0, 100),
      properties: props.map((x) => x.id).slice(0, 100),
      // The same property as before goes on from where it had read to.
      ...(kept ? {} : { initialSyncDone: false, lastSyncAt: 0, backTo: null }),
    },
  });
  cacheAccessToken(i.id, tokens.access_token, tokens.expires_in);
  await setIntegrationStatus(i.id, 'ok');
  say(site.id, 'ga4');
  if (match) void readNow(site, 'ga4');
  return match ? 'reading' : 'choose';
}

/**
 * Analytics for sites that just got Search Console with the same yes, one after another. Never stops what it
 * came with.
 */
export async function analyticsToo(
  sites: Site[],
  tokens: GoogleTokens,
  who: { account: string | null; userId: string | null },
): Promise<void> {
  if (!sites.length || !(tokens.scope ?? '').split(/\s+/).includes(GA_SCOPE)) return;
  try {
    const props = await ga4Properties(patient(askWith(tokens.access_token)));
    for (const site of sites) await takeAnalytics(site, tokens, who, { pressed: false, props });
  } catch (e) {
    // Most often: this Google account has never used Analytics.
    console.error('[connect] Analytics beside Search Console', sites[0]!.domain, (e as Error).message);
  }
}

const choicesOf = (props: Ga4Property[]) =>
  props.map((x) => ({ id: x.id, name: x.host ? `${x.name} · ${x.host}` : x.name }));

async function save(
  site: Site,
  p: Platform,
  accountId: string,
  property: string | null,
  propertyName: string | null,
  choices: Array<{ id: string; name: string }>,
): Promise<void> {
  const i = await saveIntegration(site.id, p.id, {
    // Nothing secret is kept here: Composio holds the login. This only marks the connection as made.
    secret: 'composio',
    config: {
      via: 'composio',
      accountId,
      property,
      propertyName,
      choices: choices.slice(0, 100),
      initialSyncDone: false,
      lastSyncAt: 0,
      backTo: null,
      canSubmit: false,
      properties: choices.map((c) => c.id).slice(0, 100),
    },
  });
  await setIntegrationStatus(i.id, 'ok');
  say(site.id, p.id);
}

const firstRead = (site: Site, p: Platform) =>
  void Promise.resolve(OWN[p.id]!.read(site)).catch((e) =>
    console.error(`[${p.id}] read`, site.domain, (e as Error).message),
  );

export async function chooseProperty(site: Site, p: Platform, property: string, more: string[] = []): Promise<void> {
  if (p.own) {
    await OWN[p.id]!.choose(site, more.length ? more : [property]);
    return firstRead(site, p);
  }
  const i = await integrationFor(site.id, p.id);
  const pick = ((i?.config.choices as Array<{ id: string; name: string }> | undefined) ?? []).find(
    (c) => c.id === property,
  );
  if (!i || !pick) throw new Error('Pick one from the list.');
  if (p.id === 'gsc') await pickProperty(site, property, pick.name);
  else if (i.config.property !== property) {
    await forgetOutside(site.id, p.id);
    await saveIntegration(site.id, p.id, {
      config: { property, propertyName: pick.name, initialSyncDone: false, lastSyncAt: 0, backTo: null },
    });
  }
  void readNow(site, p.id);
}

export async function readAgain(site: Site, p: Platform): Promise<void> {
  if (p.own) return firstRead(site, p);
  void readNow(site, p.id);
}

/** Cut the login at Composio, and remove what it brought here. */
export async function disconnect(site: Site, p: Platform): Promise<void> {
  if (p.own) {
    await OWN[p.id]!.remove(site);
    // New accounts are a copy of the owner's own table: they go with the connection.
    if (p.id === 'supabase') await forgetOutside(site.id, p.id);
    return say(site.id, p.id);
  }
  const i = await integrationFor(site.id, p.id);
  const account = i?.config.accountId as string | undefined;
  if (account)
    await removeAccount(account).catch((e) => console.error('[connect] remove', site.domain, (e as Error).message));
  if (p.id === 'gsc') await disconnectGsc(site.id);
  else if (i) await giveBack(i);
  await forgetOutside(site.id, p.id);
  say(site.id, p.id);
}

/**
 * A deleted site takes its logins with it, and its Vercel drain stops sending (and costing the owner) at
 * Vercel.
 */
export async function removeSiteConnections(siteId: string): Promise<void> {
  await removeDrain(siteId).catch((e) => console.error('[connect] vercel drain', siteId, (e as Error).message));
  await removeOwn(siteId);
  const ga4 = await integrationFor(siteId, 'ga4');
  if (ga4) await giveBack(ga4);
  if (!composioOn()) return;
  for (const a of await accountsOf(siteId)) await removeAccount(a.id);
}

let looping = false;

/** The daily read of everything connected (checked hourly). Search Console has its own loop. */
export async function readAllDue(now = Date.now()): Promise<number> {
  if (looping) return 0;
  looping = true;
  let n = 0;
  try {
    const rows = await db.all<{ site_id: string }>("SELECT site_id FROM integrations WHERE provider = 'ga4'");
    await pool(rows, AT_ONCE, async ({ site_id }) => {
      const site = getSite(site_id);
      if (!site) return;
      const i = await integrationFor(site_id, 'ga4');
      if (
        !i?.config.property ||
        i.config.demo ||
        (i.config.via === 'composio' && !composioOn()) ||
        restingAfterNo(i, now)
      )
        return;
      // A read that was cut short carries on soon. A finished one waits for tomorrow.
      if (i.config.initialSyncDone && now - Number(i.config.lastSyncAt ?? 0) < 20 * 3_600_000) return;
      await readNow(site, 'ga4');
      n++;
    });
  } finally {
    looping = false;
  }
  return n;
}

export function startConnectLoop(): () => void {
  const round = async () => {
    await readAllDue().catch((e) => console.error('[connect] loop', (e as Error).message));
    await readSupabaseDue().catch((e) => console.error('[connect] new accounts loop', (e as Error).message));
  };
  const t = setInterval(() => busy() || void round(), 3_600_000);
  setTimeout(() => void round(), 45_000);
  return () => clearInterval(t);
}
