import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHmac, randomBytes } from 'node:crypto';
import { createApp } from '../app';
import { config } from '../config';
import { createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import { createSite, db } from '../db/app';
import { getIntegration, integrationFor, integrationSecret } from './integrations';
import { looksLikeApiKey } from './providers';
import { webhookUrl } from './routes';
import { setStoreNet, storeAddress } from './woo-connect';

/**
 * WooCommerce in one click, against a store made from WooCommerce's own answers: the key it posts, its
 * webhooks API (#webhooks), and what its code does that the docs don't say. Nothing here reaches the
 * internet.
 */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const PUBLIC_IP = '93.184.215.14';
const realAppUrl = config.appUrl;

beforeAll(() => {
  (config as { appUrl: string }).appUrl = 'https://ranktape.test';
});
afterAll(() => {
  (config as { appUrl: string }).appUrl = realAppUrl;
  setStoreNet(null);
});

async function owner(tag: string) {
  const user = await createUser({
    email: `${tag}-${stamp}@example.com`,
    password: 'a long test password',
    verified: true,
  });
  const team = await createTeam('Woo test', user.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const cookie = `rt_s=${await createSession(user.id)}`;
  const { key } = await createApiKey(team.id, 'My AI', 'write', user.id);
  const as = (who: 'person' | 'ai') => (method: string, path: string, body?: unknown) =>
    app.request(`/api/sites/${site.id}${path}`, {
      method,
      headers: {
        ...(who === 'person' ? { cookie, origin: config.appOrigin } : { authorization: `Bearer ${key}` }),
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { site, asPerson: as('person'), asAi: as('ai') };
}

interface Hook {
  id: number;
  name: string;
  topic: string;
  delivery_url: string;
  secret: string;
  status: string;
}

/**
 * A WooCommerce store. `plain`: its permalinks are "Plain"; `dropsAuthHeader`: its server loses the
 * Authorization header.
 */
function fakeStore(
  host: string,
  opts: { plain?: boolean; woo?: boolean; dropsAuthHeader?: boolean; refusesKey?: boolean; home?: string } = {},
) {
  const hooks = new Map<number, Hook>();
  const calls: Array<{ method: string; path: string; host: string | null; auth: string | null; body?: string }> = [];
  const keys = new Set<string>();
  let next = 142;
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const home = opts.home ?? `https://${host}`;

  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url);
    const h = new Headers(init.headers);
    const method = init.method ?? 'GET';
    calls.push({
      method,
      path: u.pathname + u.search,
      host: h.get('host'),
      auth: h.get('authorization'),
      body: typeof init.body === 'string' ? init.body : undefined,
    });
    if (u.hostname !== PUBLIC_IP) return new Response('wrong address', { status: 421 });
    // The bare name sends people on to the store's real address.
    if (opts.home && h.get('host') === host.replace(/^www\./, ''))
      return new Response(null, { status: 301, headers: { location: `${opts.home}${u.pathname}${u.search}` } });
    if (h.get('host') !== host) return new Response('wrong host', { status: 421 });
    const route =
      u.searchParams.get('rest_route') ??
      (u.pathname.startsWith('/wp-json/') && !opts.plain ? u.pathname.slice('/wp-json'.length) : null);
    if (route === null) return new Response('<html>Not found</html>', { status: 404 });
    if (route === '/' || route === '')
      return json({
        name: 'Shop',
        url: home,
        home,
        gmt_offset: 0,
        namespaces: ['oembed/1.0', 'wp/v2', ...(opts.woo === false ? [] : ['wc/v3', 'wc-analytics'])],
        routes: { '/': {} },
      });
    const m = /^\/wc\/v3\/webhooks(?:\/(\d+))?$/.exec(route);
    if (!m) return json({ code: 'rest_no_route' }, 404);
    // Basic auth, or the key in the address (WooCommerce docs, "Authentication over HTTPS").
    const basic =
      !opts.dropsAuthHeader && h.get('authorization')?.startsWith('Basic ')
        ? Buffer.from(h.get('authorization')!.slice(6), 'base64').toString()
        : null;
    const query = u.searchParams.get('consumer_key')
      ? `${u.searchParams.get('consumer_key')}:${u.searchParams.get('consumer_secret')}`
      : null;
    if (opts.refusesKey || !keys.has(basic ?? query ?? ''))
      return json(
        { code: 'woocommerce_rest_cannot_view', message: 'Sorry, you cannot list resources.', data: { status: 401 } },
        401,
      );
    const id = m[1] ? Number(m[1]) : null;
    if (method === 'GET' && id === null) return json([...hooks.values()].map(({ secret: _s, ...w }) => w));
    if (method === 'DELETE' && id !== null) {
      const w = hooks.get(id);
      if (!w) return json({ code: 'woocommerce_rest_webhook_invalid_id' }, 404);
      hooks.delete(id);
      return json(w);
    }
    if (method === 'POST' && id === null) {
      const b = JSON.parse(String(init.body)) as Partial<Hook>;
      if (!b.topic || !['order.created', 'order.updated'].includes(b.topic))
        return json({ code: 'woocommerce_rest_webhook_invalid_topic' }, 400);
      if (!b.delivery_url?.startsWith('https://'))
        return json({ code: 'woocommerce_rest_webhook_invalid_delivery_url' }, 400);
      const w: Hook = {
        id: next++,
        name: b.name ?? '',
        topic: b.topic,
        delivery_url: b.delivery_url,
        secret: b.secret ?? 'md5-default',
        status: 'active',
      };
      hooks.set(w.id, w);
      // deliver_ping(), before the API answers.
      await app.request(new URL(w.delivery_url).pathname, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'WooCommerce/9.0 Hookshot (WordPress/6.6)',
        },
        body: `webhook_id=${w.id}`,
      });
      const { secret: _s, ...shown } = w;
      return json({ ...shown, resource: 'order', event: b.topic.split('.')[1] }, 201);
    }
    return json({ code: 'rest_no_route' }, 404);
  };

  /** The store's admin presses Approve: WooCommerce makes a key and posts it to the callback. */
  async function approve(approveUrl: string, change: Partial<Record<string, unknown>> = {}) {
    const u = new URL(approveUrl);
    const p = Object.fromEntries(u.searchParams);
    const ck = `ck_${randomBytes(20).toString('hex')}`;
    const cs = `cs_${randomBytes(20).toString('hex')}`;
    const body = {
      key_id: keys.size + 1,
      user_id: p.user_id,
      consumer_key: ck,
      consumer_secret: cs,
      key_permissions: p.scope,
      ...change,
    };
    const res = await app.request(new URL(p.callback_url!).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json;charset=UTF-8' },
      body: JSON.stringify(body),
    });
    // Anything but 200 and the store deletes the key it made.
    if (res.status === 200) keys.add(`${ck}:${cs}`);
    return {
      res,
      ck,
      cs,
      params: p,
      back: `${p.return_url}&success=${res.status === 200 ? 1 : 0}&user_id=${p.user_id}`,
    };
  }

  /** WooCommerce delivers an order to every webhook of its topic, signed with that webhook's secret. */
  async function deliver(topic: string, order: Record<string, unknown>) {
    const out: Response[] = [];
    for (const w of hooks.values()) {
      if (w.topic !== topic) continue;
      const raw = JSON.stringify(order);
      out.push(
        await app.request(new URL(w.delivery_url).pathname, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-wc-webhook-topic': topic,
            'x-wc-webhook-id': String(w.id),
            'x-wc-webhook-signature': createHmac('sha256', w.secret).update(raw).digest('base64'),
          },
          body: raw,
        }),
      );
    }
    return out;
  }

  return { fetch, approve, deliver, hooks, calls, keys };
}

/**
 * Our network, pointed at the stores in a test; a name that leads inside a network is answered with a private
 * address.
 */
function useStores(...stores: Array<[string, ReturnType<typeof fakeStore>]>) {
  const byHost = new Map(stores);
  setStoreNet({
    resolve: async (host) =>
      host.startsWith('inside.')
        ? [{ address: '10.0.0.5', family: 4 }]
        : byHost.has(host)
          ? [{ address: PUBLIC_IP, family: 4 }]
          : Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })),
    fetch: (url, init) => {
      const host = new Headers(init?.headers).get('host') ?? new URL(url).host;
      const s = byHost.get(host);
      if (!s) throw new Error(`no store at ${host}`);
      return s.fetch(url, init);
    },
  });
}

const paidOrder = (id: number) => ({
  id,
  status: 'processing',
  currency: 'USD',
  total: '49.00',
  date_created_gmt: '2026-12-20T10:00:00',
  date_paid_gmt: '2026-12-20T10:01:00',
  customer_id: 7,
  billing: { email: 'buyer@example.com' },
  line_items: [{ name: 'Mug' }],
  meta_data: [],
});

describe('WooCommerce in one click', () => {
  test('the address the owner types becomes the store address, https only, without a port or an admin page', () => {
    expect(storeAddress('Shop.Example.com')).toBe('https://shop.example.com');
    expect(storeAddress('http://shop.example.com/wp-admin/admin.php?page=wc-settings')).toBe(
      'https://shop.example.com',
    );
    expect(storeAddress('https://example.com/store/')).toBe('https://example.com/store');
    expect(() => storeAddress('')).toThrow("Type your store's address");
    expect(() => storeAddress('localhost')).toThrow("doesn't look like a web address");
    expect(() => storeAddress('https://user:pass@shop.example.com')).toThrow("doesn't look like a web address");
    expect(() => storeAddress('shop.example.com:8080')).toThrow('without a port');
    // A WooCommerce API key pasted where a webhook secret goes is turned away, not saved.
    expect(looksLikeApiKey(`cs_${'a1'.repeat(20)}`)).toBe(true);
    expect(looksLikeApiKey(`ck_${'0f'.repeat(20)}`)).toBe(true);
  });

  test('Connect → Approve on the store → the webhooks are made with our secret, and the store reaching us proves it', async () => {
    const host = `shop-${stamp}.example.com`;
    const store = fakeStore(host);
    useStores([host, store]);
    const o = await owner('woo-one');

    const start = await o.asPerson('POST', '/integrations/woocommerce/start', { store: host });
    expect(start.status).toBe(200);
    const { approve_url, store: home } = (await start.json()) as { approve_url: string; store: string };
    expect(home).toBe(`https://${host}`);
    const asked = new URL(approve_url);
    // The form that works whatever the store's permalinks are, with what WooCommerce requires (all
    // mandatory).
    expect(asked.origin + asked.pathname).toBe(`https://${host}/`);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      'wc-auth-version': '1',
      'wc-auth-route': 'authorize',
      app_name: 'RankTape',
      scope: 'read_write',
      callback_url: 'https://ranktape.test/api/connect/woocommerce/keys',
    });
    expect(asked.searchParams.get('return_url')).toContain('pay=woocommerce&wc=back');
    expect(asked.searchParams.get('user_id')!.length).toBeGreaterThan(30);

    const { res, ck, cs, back } = await store.approve(approve_url);
    expect(res.status).toBe(200);
    expect(back).toContain('success=1');

    const done = await o.asPerson('POST', '/integrations/woocommerce/finish');
    expect(await done.json()).toMatchObject({
      ok: true,
      reached: true,
      store: { url: `https://${host}`, webhooks: true, problem: null },
    });

    const i = (await integrationFor(o.site.id, 'woocommerce'))!;
    const secret = (await integrationSecret(i.id))!;
    expect(secret).toMatch(/^live-/);
    // One webhook per topic, at our address, with our secret; made with the key, sent as Basic auth.
    expect([...store.hooks.values()].map((w) => [w.topic, w.delivery_url, w.secret])).toEqual([
      ['order.created', webhookUrl(i), secret],
      ['order.updated', webhookUrl(i), secret],
    ]);
    expect(
      store.calls
        .filter((c) => c.path.startsWith('/wp-json/wc/v3/webhooks'))
        .every((c) => c.auth === `Basic ${Buffer.from(`${ck}:${cs}`).toString('base64')}`),
    ).toBe(true);
    expect(i).toMatchObject({ status: 'ok', events_received: 0 });

    // The key is kept encrypted, and never comes back: not to the person, not to their AI, not in the saved
    // settings.
    const row = (await db.get<{ config: string; secret_enc: string }>(
      'SELECT config, secret_enc FROM integrations WHERE id = ?',
      i.id,
    ))!;
    expect(row.config).not.toContain(ck);
    expect(row.config).not.toContain(cs);
    expect((JSON.parse(row.config) as { wcKeysEnc: string }).wcKeysEnc).toMatch(/^v1\./);
    for (const ask of [o.asPerson, o.asAi]) {
      const seen = await (await ask('GET', '/integrations')).text();
      for (const s of [ck, cs, secret]) expect(seen).not.toContain(s);
    }
    expect((await o.asAi('GET', `/integrations/${i.id}/secret`)).status).toBe(403);

    // The first paid order arrives signed by the webhook we made, and counts once though both topics send it.
    const sent = await store.deliver('order.created', paidOrder(9001));
    await store.deliver('order.updated', paidOrder(9001));
    expect(await sent[0]!.json()).toMatchObject({ ok: true, events: 1 });
    expect(
      (await db.all("SELECT tx_id FROM payments WHERE site_id = ? AND kind IN ('payment', 'renewal')", o.site.id))
        .length,
    ).toBe(1);
  });

  test("a store at www, with Plain permalinks, on a server that drops the key's header, still connects", async () => {
    const host = `plain-${stamp}.example.com`;
    const store = fakeStore(`www.${host}`, { plain: true, dropsAuthHeader: true, home: `https://www.${host}` });
    useStores([host, store], [`www.${host}`, store]);
    const o = await owner('woo-plain');
    // Typed without www, the way people say it; the store sends that on to www.
    const started = (await (
      await o.asPerson('POST', '/integrations/woocommerce/start', { store: `http://${host}/wp-admin/` })
    ).json()) as { approve_url: string; store: string };
    expect(started.store).toBe(`https://www.${host}`);
    const { approve_url } = started;
    expect((await store.approve(approve_url)).res.status).toBe(200);
    expect(await (await o.asPerson('POST', '/integrations/woocommerce/finish')).json()).toMatchObject({
      ok: true,
      reached: true,
    });
    expect(store.hooks.size).toBe(2);
    expect(
      store.calls.some(
        (c) =>
          c.path.startsWith('/?rest_route=%2Fwc%2Fv3%2Fwebhooks') || c.path.startsWith('/?rest_route=/wc/v3/webhooks'),
      ),
    ).toBe(true);
  });

  test('an old, used or made-up approval gets no 200, so the store deletes the key it made', async () => {
    const host = `stale-${stamp}.example.com`;
    const store = fakeStore(host);
    useStores([host, store]);
    const o = await owner('woo-stale');
    const { approve_url } = (await (
      await o.asPerson('POST', '/integrations/woocommerce/start', { store: host })
    ).json()) as { approve_url: string };
    expect((await store.approve(approve_url, { user_id: 'made-up' })).res.status).toBe(401);
    expect((await store.approve(approve_url, { key_permissions: 'read' })).res.status).toBe(400);
    expect((await store.approve(approve_url)).res.status).toBe(200);
    // The same approval a second time: the code was used.
    expect((await store.approve(approve_url)).res.status).toBe(401);
    expect(store.keys.size).toBe(1);
    expect(await (await o.asPerson('POST', '/integrations/woocommerce/finish')).json()).toMatchObject({ ok: true });
  });

  test('an address that is not WooCommerce, or leads inside a network, is turned away before anything is asked of it', async () => {
    const host = `blog-${stamp}.example.com`;
    const blog = fakeStore(host, { woo: false });
    useStores([host, blog]);
    const o = await owner('woo-not');
    const notWoo = await o.asPerson('POST', '/integrations/woocommerce/start', { store: host });
    expect(notWoo.status).toBe(400);
    expect((await notWoo.json()).error).toContain("WooCommerce isn't switched on");

    const inside = await o.asPerson('POST', '/integrations/woocommerce/start', { store: 'inside.example.com' });
    expect(inside.status).toBe(400);
    expect(blog.calls.every((c) => c.host !== 'inside.example.com')).toBe(true);
    expect(await integrationFor(o.site.id, 'woocommerce')).toBeNull();
  });

  test('a store that turns the key away gets one plain fix, and trying again never leaves two webhooks', async () => {
    const host = `guarded-${stamp}.example.com`;
    const store = fakeStore(host, { refusesKey: true });
    useStores([host, store]);
    const o = await owner('woo-guarded');
    const first = (await (await o.asPerson('POST', '/integrations/woocommerce/start', { store: host })).json()) as {
      approve_url: string;
    };
    expect((await store.approve(first.approve_url)).res.status).toBe(200);
    const refused = (await (await o.asPerson('POST', '/integrations/woocommerce/finish')).json()) as {
      ok: boolean;
      fix: string;
      problem: string;
      store: { problem: { text: string } };
    };
    expect(refused).toMatchObject({ ok: false, fix: 'connect' });
    expect(refused.problem).toContain('security plugin');
    expect(refused.store.problem.text).toBe(refused.problem);

    // The owner allows the API and connects again; an older webhook of ours is still in the store.
    const i = (await integrationFor(o.site.id, 'woocommerce'))!;
    store.hooks.set(7, {
      id: 7,
      name: 'RankTape: order.updated',
      topic: 'order.updated',
      delivery_url: webhookUrl(i),
      secret: 'old',
      status: 'active',
    });
    store.hooks.set(8, {
      id: 8,
      name: 'Someone else',
      topic: 'order.updated',
      delivery_url: 'https://other.example.com/hook',
      secret: 'x',
      status: 'active',
    });
    const fixed = fakeStore(host);
    for (const [k, v] of store.hooks) fixed.hooks.set(k, v);
    useStores([host, fixed]);
    const again = (await (await o.asPerson('POST', '/integrations/woocommerce/start', { store: host })).json()) as {
      approve_url: string;
    };
    expect((await fixed.approve(again.approve_url)).res.status).toBe(200);
    expect(await (await o.asPerson('POST', '/integrations/woocommerce/finish')).json()).toMatchObject({
      ok: true,
      reached: true,
      store: { problem: null },
    });
    const ours = [...fixed.hooks.values()].filter((w) => w.delivery_url === webhookUrl(i));
    expect(ours.map((w) => w.topic).sort()).toEqual(['order.created', 'order.updated']);
    expect(fixed.hooks.has(8)).toBe(true);

    // Disconnecting takes our webhooks out of the store and leaves the rest.
    expect((await o.asPerson('DELETE', `/integrations/${i.id}`)).status).toBe(200);
    expect([...fixed.hooks.keys()]).toEqual([8]);
    expect(await getIntegration(i.id)).toBeNull();
  });

  test('their AI can start it, and is sent to the Approve link; it never gets the key', async () => {
    const host = `ai-${stamp}.example.com`;
    const store = fakeStore(host);
    useStores([host, store]);
    const o = await owner('woo-ai');
    const start = await o.asAi('POST', '/integrations/woocommerce/start', { store: host });
    expect(start.status).toBe(200);
    const { approve_url } = (await start.json()) as { approve_url: string };
    const { ck, cs } = await store.approve(approve_url);
    const finish = await (await o.asAi('POST', '/integrations/woocommerce/finish')).text();
    expect(finish).toContain('"ok":true');
    for (const s of [ck, cs]) expect(finish).not.toContain(s);
  });
});
