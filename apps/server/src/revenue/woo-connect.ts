import { Hono } from 'hono';
import { lookup } from 'node:dns/promises';
import { config } from '../config';
import { ctx } from '../api/routes';
import { consumeToken, createToken } from '../auth/accounts';
import type { AppEnv } from '../auth/middleware';
import { findSite, getSite } from '../db/app';
import { pinPublic, readCapped, USER_AGENT } from '../growth/safe-fetch';
import { clientIp, HttpError, readJson } from '../lib/http';
import { RateLimiter } from '../lib/ratelimit';
import {
  getIntegration,
  integrationFor,
  integrationHidden,
  integrationSecret,
  markIntegration,
  saveIntegration,
  type Integration,
} from './integrations';
import { announceIntegration, makeSecret, paymentSheetUrl, syncRevenueSource, webhookUrl } from './routes';

/** What the store's API answers our key with, and where to reach it. */
interface Store {
  home: string;
  /** 'pretty': /wp-json/…; 'plain': ?rest_route=/… (the store's permalinks are "Plain") */
  rest: 'pretty' | 'plain';
}

interface Keys {
  ck: string;
  cs: string;
}

type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** The network, swapped out in tests: a store made from WooCommerce's documented answers. */
const net: { fetch: Fetch; resolve: Resolve } = {
  fetch: (...a) => fetch(...a),
  resolve: (host) => lookup(host, { all: true }),
};
export function setStoreNet(next: Partial<typeof net> | null): void {
  net.fetch = next?.fetch ?? ((...a) => fetch(...a));
  net.resolve = next?.resolve ?? ((host) => lookup(host, { all: true }));
}

const TOPICS = ['order.created', 'order.updated'] as const;
const KEY_RE = /^ck_[0-9a-f]{32,64}$/;
const SECRET_RE = /^cs_[0-9a-f]{32,64}$/;
const callbackUrl = () => `${config.appUrl}/api/connect/woocommerce/keys`;
const returnUrl = (domain: string) => `${paymentSheetUrl(domain, 'woocommerce')}&wc=back`;

/** The address the owner typed, as a store address: https, no port, no login, no page of WordPress's admin. */
export function storeAddress(input: unknown): string {
  const typed = typeof input === 'string' ? input.trim() : '';
  if (!typed) throw new HttpError(400, "Type your store's address, like shop.example.com.");
  if (typed.length > 300)
    throw new HttpError(400, "That address is too long. Type just your store's address, like shop.example.com.");
  const u = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (
    !u ||
    (u.protocol !== 'https:' && u.protocol !== 'http:') ||
    !u.hostname.includes('.') ||
    u.username ||
    u.password
  ) {
    throw new HttpError(
      400,
      "That doesn't look like a web address. Type the address your store opens at, like shop.example.com.",
    );
  }
  if (u.port && u.port !== '443' && process.env.ALLOW_PRIVATE_FETCH !== '1')
    throw new HttpError(400, 'Type the address without a port number, the way your shoppers open it.');
  // A link copied from WordPress's admin still names the store: keep what comes before it.
  const path = u.pathname.replace(/\/(wp-admin|wp-login\.php|wp-json)(\/.*)?$/, '').replace(/\/+$/, '');
  // The key travels to the store's API, so only over https.
  return `https://${u.host.toLowerCase()}${path}`;
}

/** Reads WordPress's API description, which names the plugins' APIs and the store's own address (home). */
async function describe(url: string): Promise<{ home: string | null; woo: boolean } | null> {
  let res!: Response;
  let at = url;
  try {
    // shop.example.com often sends people on to www.shop.example.com: follow a few hops, each one checked
    // again.
    for (let hop = 0; ; hop++) {
      res = await request('GET', at);
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!next || hop === 3) break;
      await res.body?.cancel().catch(() => {});
      at = new URL(next, at).href;
    }
  } catch (e) {
    console.error('[woo-connect] the store could not be reached', new URL(at).host, scrub((e as Error).message));
    return null;
  }
  // The description lists every route after these two fields, so the first part is enough (a cut-off copy
  // still has them).
  const { bytes } = await readCapped(res.body, 300_000);
  if (res.status !== 200) return null;
  const text = new TextDecoder().decode(bytes);
  const spaces = /"namespaces"\s*:\s*\[([^\]]*)\]/.exec(text)?.[1];
  if (spaces === undefined) return null;
  const homeLiteral = /"home"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
  let home: string | null = null;
  try {
    home = homeLiteral ? (JSON.parse(homeLiteral) as string) : null;
  } catch {
    home = null;
  }
  return { home, woo: /"wc\/v3"/.test(spaces) };
}

/** Finds WooCommerce's API at the address, with either permalink setting, and the store's own address. */
async function findStore(address: string): Promise<Store> {
  const host = new URL(address).host;
  let rest: Store['rest'] = 'pretty';
  let found = await describe(`${address}/wp-json/?_fields=home,namespaces`);
  if (!found?.woo) {
    const plain = await describe(`${address}/?rest_route=/&_fields=home,namespaces`);
    if (plain) [found, rest] = [plain, 'plain'];
  }
  if (!found)
    throw new HttpError(
      400,
      `We couldn't find WordPress at ${host}. Check the address: it's the one your shop opens at. A security plugin can hide it too; then use the RankTape plugin below.`,
    );
  if (!found.woo)
    throw new HttpError(
      400,
      `WordPress is at ${host}, but WooCommerce isn't switched on there. Turn it on in WordPress → Plugins, then try again.`,
    );
  const home = (found.home ?? address).replace(/\/+$/, '');
  if (!home.startsWith('https://'))
    throw new HttpError(
      400,
      `Your store opens without https, so its key would travel in the open. Turn on SSL for ${host} first (your host does it for free), then try again.`,
    );
  return { home, rest };
}

/**
 * One request to a store. The name is looked up once and every address it has must be public (the same guard
 * as safeFetch), https only, redirects are not followed, and time and size are capped.
 */
async function request(
  method: string,
  url: string,
  init: { headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Only https stores can be connected');
  const target =
    process.env.ALLOW_PRIVATE_FETCH === '1'
      ? { href: u.href }
      : await pinPublic(u, 'This address is private', net.resolve);
  return net.fetch(target.href, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...init.headers,
      ...('host' in target && target.host ? { Host: target.host } : {}),
    },
    ...('tls' in target && target.tls ? { tls: target.tls } : {}),
    ...(init.body ? { body: init.body } : {}),
  } as RequestInit);
}

/** A message fit for the logs: never a key, even one inside an address. */
const scrub = (text: string): string =>
  text.replace(/consumer_(key|secret)=[^&\s]+/g, 'consumer_$1=…').replace(/\bc[ks]_[0-9a-f]{20,}/g, 'c?_…');

class StoreError extends Error {
  constructor(
    message: string,
    public fix: 'again' | 'connect',
  ) {
    super(message);
  }
}

/**
 * A call to the store's WooCommerce API with our key: Basic auth, or the key in the address for servers that
 * drop it.
 */
async function storeCall<T>(store: Store, keys: Keys, method: string, route: string, body?: unknown): Promise<T> {
  const [path, query = ''] = route.split('?');
  const base =
    store.rest === 'pretty'
      ? `${store.home}/wp-json/wc/v3/${path}?${query}`
      : `${store.home}/?rest_route=/wc/v3/${path}&${query}`;
  const host = new URL(store.home).host;
  const send = (url: string, auth: boolean) =>
    request(method, url, {
      headers: {
        ...(auth ? { Authorization: `Basic ${Buffer.from(`${keys.ck}:${keys.cs}`).toString('base64')}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  let res: Response;
  try {
    res = await send(base, true);
    // Some servers don't pass the Authorization header on to WordPress; WooCommerce then takes the key in the
    // address (its docs, "Authentication over HTTPS").
    if (res.status === 401) {
      await res.body?.cancel().catch(() => {});
      res = await send(`${base}&consumer_key=${keys.ck}&consumer_secret=${keys.cs}`, false);
    }
  } catch (e) {
    console.error('[woo-connect] the store API could not be reached', host, method, path, scrub((e as Error).message));
    throw new StoreError(`${host} didn't answer. Check the store is online, then press Try again.`, 'again');
  }
  const { bytes } = await readCapped(res.body, 500_000);
  const text = new TextDecoder().decode(bytes);
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (res.ok && json !== null) return json as T;
  const code = (json as { code?: unknown } | null)?.code;
  console.error(
    '[woo-connect] the store API said no',
    host,
    method,
    path,
    res.status,
    scrub(typeof code === 'string' ? code : text.slice(0, 120)),
  );
  if (res.status === 401)
    throw new StoreError(
      `${host} turned away the key it just made. A security plugin may be blocking WooCommerce's API: allow it, then connect again.`,
      'connect',
    );
  if (res.status === 403)
    throw new StoreError(
      `The person who pressed Approve can't manage WooCommerce on ${host}. Sign in to your store as its admin, then connect again.`,
      'connect',
    );
  if (res.status === 404)
    throw new StoreError(
      `${host} has no WooCommerce API at the usual address. In WordPress → Settings → Permalinks, press Save once, then press Try again.`,
      'again',
    );
  throw new StoreError(
    `${host} answered with an error (${res.status}) when we made the webhook. Press Try again in a minute.`,
    'again',
  );
}

// Making the webhooks

export interface StoreLink {
  ok: boolean;
  /** the store pinged the address we gave it while making the webhook */
  reached: boolean;
  problem?: string;
  fix?: 'again' | 'connect';
}

const inFlight = new Map<string, Promise<StoreLink>>();

/**
 * Makes the store's webhooks with the key it gave us: removes any of ours left from before, then makes one
 * per topic, each signed with the connection's secret. Runs once at a time per connection (the key's arrival
 * starts it, and the owner's return to the dashboard waits for the same run). Done once, it isn't done again
 * until a new key arrives.
 */
function linkStore(id: string): Promise<StoreLink> {
  let run = inFlight.get(id);
  if (!run) {
    run = makeWebhooks(id).finally(() => inFlight.delete(id));
    inFlight.set(id, run);
  }
  return run;
}

async function makeWebhooks(id: string): Promise<StoreLink> {
  const i = await getIntegration(id);
  if (!i || i.provider !== 'woocommerce' || typeof i.config.wcStore !== 'string')
    return { ok: false, reached: false, problem: 'Connect your store first.', fix: 'connect' };
  const keysAt = Number(i.config.wcKeysAt) || 0;
  if (Array.isArray(i.config.wcHooks) && Number(i.config.wcHooksAt) >= keysAt)
    return { ok: true, reached: Number(i.config.wcReachedAt) >= Number(i.config.wcHooksAt) };
  const [keysJson, secret] = await Promise.all([integrationHidden(id, 'wcKeysEnc'), integrationSecret(id)]);
  const keys = keysJson ? (JSON.parse(keysJson) as Keys) : null;
  if (!keys || !secret)
    return { ok: false, reached: false, problem: 'The key from your store is missing. Connect again.', fix: 'connect' };
  const store: Store = { home: i.config.wcStore, rest: i.config.wcRest === 'plain' ? 'plain' : 'pretty' };
  const url = webhookUrl(i);
  const started = Date.now();
  try {
    // Ours from an earlier try go first, so there is never more than one per topic.
    const listed = await storeCall<Array<{ id: number; delivery_url?: string }>>(
      store,
      keys,
      'GET',
      'webhooks?per_page=100&context=edit',
    );
    for (const w of Array.isArray(listed) ? listed : []) {
      if (w.delivery_url === url) await storeCall(store, keys, 'DELETE', `webhooks/${Number(w.id)}?force=true`);
    }
    const ids: number[] = [];
    for (const topic of TOPICS) {
      const made = await storeCall<{ id?: unknown; status?: unknown }>(store, keys, 'POST', 'webhooks', {
        name: `RankTape: ${topic}`,
        topic,
        delivery_url: url,
        secret,
        status: 'active',
      });
      if (typeof made.id !== 'number')
        throw new StoreError(`${new URL(store.home).host} didn't say it made the webhook. Press Try again.`, 'again');
      ids.push(made.id);
    }
    const now = Date.now();
    // The store pinged each new webhook before answering, so the pings are already written down.
    const after = await getIntegration(id);
    const pings = Array.isArray(after?.config.wcPings)
      ? (after.config.wcPings as Array<{ id: number; at: number }>)
      : [];
    const reached = ids.every((h) => pings.some((p) => p.id === h && p.at >= started));
    await saveIntegration(
      i.site_id,
      'woocommerce',
      { config: { wcHooks: ids, wcHooksAt: now, wcProblem: null, ...(reached ? { wcReachedAt: now } : {}) } },
      now,
    );
    // The store holds the secret we set and reached our address: it works, though no sale has come yet.
    if (reached) await markIntegration(id, { ok: true, sale: false }, now);
    announceIntegration(i.site_id, 'woocommerce');
    return { ok: true, reached };
  } catch (e) {
    const err =
      e instanceof StoreError
        ? e
        : new StoreError(`We couldn't finish with your store: ${(e as Error).message}. Press Try again.`, 'again');
    if (!(e instanceof StoreError))
      console.error('[woo-connect] making the webhooks failed', i.site_id, scrub((e as Error).message));
    await saveIntegration(i.site_id, 'woocommerce', {
      config: { wcProblem: { text: err.message, fix: err.fix, at: Date.now() } },
    });
    announceIntegration(i.site_id, 'woocommerce');
    return { ok: false, reached: false, problem: err.message, fix: err.fix };
  }
}

/**
 * The store pinged one of our webhooks ("webhook_id=…"): written down, so making it can tell the store
 * reached us.
 */
export async function notePing(i: Integration, webhookId: number, now = Date.now()): Promise<void> {
  if (typeof i.config.wcStore !== 'string') return;
  const pings = (Array.isArray(i.config.wcPings) ? (i.config.wcPings as Array<{ id: number; at: number }>) : [])
    .filter((p) => p.id !== webhookId)
    .slice(-5);
  await saveIntegration(i.site_id, 'woocommerce', { config: { wcPings: [...pings, { id: webhookId, at: now }] } }, now);
}

/**
 * Removes our webhooks from the store when the connection is removed. The key itself only the owner can
 * delete.
 */
export async function unlinkStore(i: Integration): Promise<void> {
  if (i.provider !== 'woocommerce' || typeof i.config.wcStore !== 'string' || !Array.isArray(i.config.wcHooks)) return;
  const keysJson = await integrationHidden(i.id, 'wcKeysEnc');
  if (!keysJson) return;
  const store: Store = { home: i.config.wcStore, rest: i.config.wcRest === 'plain' ? 'plain' : 'pretty' };
  for (const h of i.config.wcHooks as number[]) {
    try {
      await storeCall(store, JSON.parse(keysJson) as Keys, 'DELETE', `webhooks/${Number(h)}?force=true`);
    } catch (e) {
      // It stops by itself: after 5 failed deliveries WooCommerce turns a webhook off.
      console.error('[woo-connect] a webhook could not be removed from the store', i.site_id, h, (e as Error).message);
    }
  }
}

/** What the dashboard shows about a store linked in one click. Never the key. */
export function storeView(i: Integration): {
  url: string;
  linked_at: number;
  webhooks: boolean;
  reached_at: number | null;
  problem: { text: string; fix: 'again' | 'connect' } | null;
} | null {
  if (i.provider !== 'woocommerce' || typeof i.config.wcStore !== 'string') return null;
  const p = i.config.wcProblem as { text?: unknown; fix?: unknown } | null | undefined;
  return {
    url: i.config.wcStore,
    linked_at: Number(i.config.wcKeysAt) || 0,
    webhooks: Array.isArray(i.config.wcHooks),
    reached_at: Number(i.config.wcReachedAt) || null,
    problem: p && typeof p.text === 'string' ? { text: p.text, fix: p.fix === 'connect' ? 'connect' : 'again' } : null,
  };
}

// Routes

/** Signed-in: start, and finish when the owner is back. Mounted at /api/sites. */
export const wooRoutes = new Hono<AppEnv>();

/** The link to press Approve on. */
wooRoutes.post('/:site/integrations/woocommerce/start', async (c) => {
  const x = await ctx(c, 'admin');
  const body = await readJson<{ store?: string }>(c);
  const address = storeAddress(body?.store);
  if (!config.appUrl.startsWith('https://') && process.env.ALLOW_PRIVATE_FETCH !== '1') {
    throw new HttpError(
      503,
      "This RankTape server's address doesn't start with https, so WooCommerce won't send it a key. Set it up with the plugin instead.",
    );
  }
  const store = await findStore(address);
  // The code that ties the key to this site: one use, half an hour, kept only as a hash.
  const token = await createToken('wc_auth', 30 * 60_000, {
    data: { site: x.site.id, home: store.home, rest: store.rest },
  });
  const q = new URLSearchParams({
    'wc-auth-version': '1',
    'wc-auth-route': 'authorize',
    app_name: 'RankTape',
    scope: 'read_write',
    user_id: token,
    return_url: returnUrl(x.site.domain),
    callback_url: callbackUrl(),
  });
  return c.json({ store: store.home, approve_url: `${store.home}/?${q.toString()}` });
});

/** The owner is back from their store: the webhooks are made (or the run already going is waited for). */
wooRoutes.post('/:site/integrations/woocommerce/finish', async (c) => {
  const x = await ctx(c, 'admin');
  const i = await integrationFor(x.site.id, 'woocommerce');
  if (!i || typeof i.config.wcStore !== 'string')
    throw new HttpError(404, "Your store's key hasn't arrived. Press Connect and Approve on your store.");
  const link = await linkStore(i.id);
  return c.json({ ...link, store: storeView((await getIntegration(i.id))!) });
});

/** Public: the store posts the key here when its admin presses Approve. Mounted at /api/connect. */
export const wooKeysRoute = new Hono();
const keysLimit = new RateLimiter(20, 0.2);

wooKeysRoute.post('/woocommerce/keys', async (c) => {
  if (!keysLimit.take(clientIp(c))) return c.json({ error: 'Slow down' }, 429);
  const raw = await c.req.text();
  if (raw.length > 4_000) return c.json({ error: 'Too large' }, 413);
  let b: {
    key_id?: unknown;
    user_id?: unknown;
    consumer_key?: unknown;
    consumer_secret?: unknown;
    key_permissions?: unknown;
  };
  try {
    b = JSON.parse(raw) as typeof b;
  } catch {
    return c.json({ error: 'Expected JSON' }, 400);
  }
  const ck = typeof b.consumer_key === 'string' ? b.consumer_key : '';
  const cs = typeof b.consumer_secret === 'string' ? b.consumer_secret : '';
  if (!KEY_RE.test(ck) || !SECRET_RE.test(cs) || b.key_permissions !== 'read_write')
    return c.json({ error: 'Not a WooCommerce key with read and write access' }, 400);
  // Anything but 200 makes the store delete the key it just made, so a stranger's or an old link leaves
  // nothing behind.
  const st = await consumeToken<{ site: string; home: string; rest: 'pretty' | 'plain' }>(
    'wc_auth',
    String(b.user_id ?? ''),
  );
  if (!st?.data) return c.json({ error: 'This approval has expired. Start again in RankTape.' }, 401);
  const site = await findSite(st.data.site);
  if (!site) return c.json({ error: 'This site was removed' }, 410);
  const had = await integrationFor(site.id, 'woocommerce');
  const now = Date.now();
  // A webhook secret we make: the store gets it from us through its API, so nobody copies it anywhere.
  const i = await saveIntegration(
    site.id,
    'woocommerce',
    {
      ...(had?.has_secret ? {} : { secret: makeSecret('live') }),
      hidden: { wcKeysEnc: JSON.stringify({ ck, cs }) },
      config: {
        wcStore: st.data.home,
        wcRest: st.data.rest,
        wcKeyId: Number(b.key_id) || null,
        wcKeysAt: now,
        wcProblem: null,
        generated: had?.has_secret ? had.config.generated : false,
      },
    },
    now,
  );
  await syncRevenueSource(getSite(site.id)!);
  announceIntegration(site.id, 'woocommerce');
  // The store waits for this answer before it sends the owner back, so the webhooks are made just after it.
  setTimeout(() => {
    linkStore(i.id).catch((e) =>
      console.error('[woo-connect] making the webhooks failed', site.id, (e as Error).message),
    );
  }, 0);
  return c.json({ ok: true });
});
