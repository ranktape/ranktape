import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, getSite } from '../db/app';
import { eventBuffer } from '../db/clickhouse';
import { integrationFor, integrationHidden } from '../revenue/integrations';
import { setPosthogHosts, signedByPosthog, takeDelivery } from './posthog';

/** Bring your PostHog, against a stand-in PostHog that answers as PostHog's own code does. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const asked: Array<{ method: string; path: string; auth: string | null; body: Record<string, unknown> | null }> = [];
let answer: { status: number; body: unknown } = { status: 201, body: { id: 'hf_123' } };
const standIn = Bun.serve({
  port: 0,
  async fetch(req) {
    const text = await req.text();
    asked.push({
      method: req.method,
      path: new URL(req.url).pathname,
      auth: req.headers.get('authorization'),
      body: text ? JSON.parse(text) : null,
    });
    return Response.json(answer.body, { status: answer.status });
  },
});
beforeAll(() => setPosthogHosts({ us: `http://localhost:${standIn.port}`, eu: `http://localhost:${standIn.port}` }));
afterAll(() => {
  setPosthogHosts(null);
  standIn.stop(true);
});

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
/** A delivery signed the way PostHog signs it. */
function signed(body: string, secret = SECRET, at = Math.floor(Date.now() / 1000), id = 'msg_1') {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return { id, ts: String(at), sig: `v1,${createHmac('sha256', key).update(`${id}.${at}.${body}`).digest('base64')}` };
}
const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await work();
  } finally {
    console.error = was;
  }
};

describe('a delivery is from this PostHog, or it is refused', () => {
  const body = JSON.stringify({ event: { uuid: 'e1', event: 'signed_up' } });
  test('signed with our secret: yes; changed by one character, old, or with another secret: no', () => {
    expect(signedByPosthog(SECRET, signed(body), body)).toBe('ok');
    expect(signedByPosthog(SECRET, signed(body), body.replace('e1', 'e2'))).toBe('bad');
    expect(signedByPosthog(SECRET, signed(body, SECRET, Math.floor(Date.now() / 1000) - 600), body)).toBe('bad');
    expect(
      signedByPosthog(
        SECRET,
        signed(body, 'whsec_' + Buffer.from('another secret, long enough').toString('base64')),
        body,
      ),
    ).toBe('bad');
    expect(signedByPosthog(SECRET, {}, body)).toBe('unsigned');
    expect(signedByPosthog(SECRET, { id: 'x', ts: '1' }, body)).toBe('bad');
  });
  test('several signatures (a secret being changed): one good one is enough', () => {
    const s = signed(body);
    expect(signedByPosthog(SECRET, { ...s, sig: `v1,bm90IGl0 ${s.sig}` }, body)).toBe('ok');
  });
});

describe('connecting PostHog', () => {
  async function workspace(tag: string) {
    const owner = await createUser({ email: `ph-${tag}-${stamp}@example.com`, password: 'a long test password' });
    const team = await createTeam('Test', owner.id);
    const site = await createSite({ domain: `ph-${tag}-${stamp}.example.com`, teamId: team.id });
    return { site, cookie: `rt_s=${await createSession(owner.id)}` };
  }
  const call = (cookie: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  test("one key makes PostHog's own signed webhook in that project, for the chosen events only; the key stays encrypted", async () => {
    const w = await workspace('link');
    asked.length = 0;
    answer = { status: 201, body: { id: 'hf_123' } };
    const r = await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, {
      region: 'eu',
      project: '4242',
      key: 'phx_abcdefghijklmnop1234',
      events: ['signed_up', 'purchase', 'signed_up'],
    });
    expect(r.status).toBe(200);
    expect(asked).toHaveLength(1);
    const made = asked[0]!;
    expect([made.method, made.path, made.auth]).toEqual([
      'POST',
      '/api/projects/4242/hog_functions/',
      'Bearer phx_abcdefghijklmnop1234',
    ]);
    expect(made.body).toMatchObject({ type: 'destination', template_id: 'template-webhook', enabled: true });
    const inputs = made.body!.inputs as Record<string, { value: unknown }>;
    expect(inputs.signing_format!.value).toBe('standard_webhooks');
    expect(String(inputs.signing_secret!.value)).toMatch(/^whsec_[A-Za-z0-9+/=]{40,}$/);
    expect(String(inputs.url!.value)).toMatch(
      new RegExp(`^${config.appUrl}/api/posthog/deliveries/[A-Za-z0-9]+/[A-Za-z0-9_-]{20,}$`),
    );
    expect((made.body!.filters as { events: Array<{ id: string }> }).events.map((e) => e.id)).toEqual([
      'signed_up',
      'purchase',
    ]);
    const i = (await integrationFor(w.site.id, 'posthog'))!;
    expect(i.config).toMatchObject({
      region: 'eu',
      project: '4242',
      events: ['signed_up', 'purchase'],
      destination: 'hf_123',
    });
    expect(JSON.stringify(i.config)).not.toContain('phx_');
    expect(await integrationHidden(i.id, 'keyEnc')).toBe('phx_abcdefghijklmnop1234');
    expect(getSite(w.site.id)!.settings.posthog).toBe(true);

    // Disconnect removes it in PostHog too.
    asked.length = 0;
    answer = { status: 200, body: {} };
    const gone = await call(w.cookie, 'DELETE', `/api/sites/${w.site.id}/posthog`);
    expect(await gone.json()).toEqual({ removedInPosthog: true });
    expect(asked.map((a) => [a.method, a.path, a.body])).toEqual([
      ['PATCH', '/api/projects/4242/hog_functions/hf_123/', { deleted: true }],
    ]);
    expect(await integrationFor(w.site.id, 'posthog')).toBeNull();
    expect(getSite(w.site.id)!.settings.posthog).toBe(false);
  });

  test('a key PostHog refuses: said plainly, and nothing is kept', async () => {
    const w = await workspace('refused');
    answer = { status: 403, body: { detail: 'API key missing required scope' } };
    const r = await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, {
      region: 'us',
      project: '7',
      key: 'phx_abcdefghijklmnop1234',
      events: ['signed_up'],
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain('Hog function: Write');
    expect(await integrationFor(w.site.id, 'posthog')).toBeNull();
    expect(getSite(w.site.id)!.settings.posthog).toBeFalsy();
  });

  test("what isn't a region, a project number, a key or an event name is refused before PostHog is asked", async () => {
    const w = await workspace('bad');
    asked.length = 0;
    for (const body of [
      { region: 'asia', project: '1', key: 'phx_abcdefghijklmnop1234', events: ['a'] },
      { region: 'us', project: 'my-project', key: 'phx_abcdefghijklmnop1234', events: ['a'] },
      { region: 'us', project: '1', key: 'sk_live_123', events: ['a'] },
      { region: 'us', project: '1', key: 'phx_abcdefghijklmnop1234', events: [] },
    ])
      expect((await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, body)).status).toBe(400);
    expect(asked).toHaveLength(0);
  });

  test('a delivery: refused without our signature, kept once with it, and only for the events chosen', async () => {
    const w = await workspace('deliver');
    answer = { status: 201, body: { id: 'hf_9' } };
    asked.length = 0;
    await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, {
      region: 'us',
      project: '9',
      key: 'phx_abcdefghijklmnop1234',
      events: ['signed_up'],
    });
    const url = String((asked[0]!.body!.inputs as Record<string, { value: string }>).url!.value);
    const secret = String((asked[0]!.body!.inputs as Record<string, { value: string }>).signing_secret!.value);
    const [id, token] = url.split('/').slice(-2) as [string, string];
    const body = JSON.stringify({
      event: {
        uuid: 'uuid-1',
        event: 'signed_up',
        distinct_id: 'user-1',
        properties: { $device_id: 'dev-1', $current_url: 'https://x.test/welcome' },
        timestamp: new Date().toISOString(),
      },
    });
    const headers = (h: { id: string; ts: string; sig: string }) =>
      new Headers({ 'webhook-id': h.id, 'webhook-timestamp': h.ts, 'webhook-signature': h.sig });

    expect((await takeDelivery(id, token, headers(signed(body)), body)).status).toBe(401);
    expect((await takeDelivery(id, 'wrong-token', new Headers(), body)).status).toBe(401);
    const before = eventBuffer.size;
    const ok = await quietly(() => takeDelivery(id, token, headers(signed(body, secret)), body));
    expect(ok).toEqual({ status: 200, said: 'saved, no visit known' });
    expect(eventBuffer.size).toBe(before + 1);
    expect(
      (await quietly(() => takeDelivery(id, token, headers(signed(body, secret, undefined, 'msg_2')), body))).said,
    ).toBe('already saved');
    const other = body.replace('signed_up', 'page_scrolled').replace('uuid-1', 'uuid-2');
    expect((await takeDelivery(id, token, headers(signed(other, secret)), other)).said).toBe('not chosen');
    expect(eventBuffer.size).toBe(before + 1);
    // Through the real address, unsigned but with the address's secret part (a PostHog that doesn't sign
    // yet).
    const third = body.replace('uuid-1', 'uuid-3');
    const r = await quietly(async () =>
      app.request(`/api/posthog/deliveries/${id}/${token}`, {
        method: 'POST',
        body: third,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(r.status).toBe(200);
    expect(eventBuffer.size).toBe(before + 2);
  });

  test('one PostHog project sending to two websites: the same event is kept on each', async () => {
    const link = async (tag: string) => {
      const w = await workspace(tag);
      answer = { status: 201, body: { id: `hf_${tag}` } };
      asked.length = 0;
      await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, {
        region: 'us',
        project: '11',
        key: 'phx_abcdefghijklmnop1234',
        events: ['Signed Up'],
      });
      const inputs = asked[0]!.body!.inputs as Record<string, { value: string }>;
      const [id, token] = inputs.url!.value.split('/').slice(-2) as [string, string];
      return { id, token, secret: inputs.signing_secret!.value };
    };
    const a = await link('two-a');
    const b = await link('two-b');
    const body = JSON.stringify({
      event: {
        uuid: 'uuid-shared',
        event: 'Signed Up',
        distinct_id: 'u',
        properties: {},
        timestamp: new Date().toISOString(),
      },
    });
    const h = (secret: string) => {
      const s = signed(body, secret);
      return new Headers({ 'webhook-id': s.id, 'webhook-timestamp': s.ts, 'webhook-signature': s.sig });
    };
    expect((await quietly(() => takeDelivery(a.id, a.token, h(a.secret), body))).said).toBe('saved, no visit known');
    expect((await quietly(() => takeDelivery(b.id, b.token, h(b.secret), body))).said).toBe('saved, no visit known');
  });

  test('a destination someone already deleted in PostHog: disconnecting says it is gone there too', async () => {
    const w = await workspace('gone');
    answer = { status: 201, body: { id: 'hf_gone' } };
    await call(w.cookie, 'POST', `/api/sites/${w.site.id}/posthog`, {
      region: 'us',
      project: '12',
      key: 'phx_abcdefghijklmnop1234',
      events: ['signed_up'],
    });
    answer = { status: 404, body: { detail: 'Not found.' } };
    const r = await quietly(async () => call(w.cookie, 'DELETE', `/api/sites/${w.site.id}/posthog`));
    expect(await r.json()).toEqual({ removedInPosthog: true });
    expect(await integrationFor(w.site.id, 'posthog')).toBeNull();
  });
});
