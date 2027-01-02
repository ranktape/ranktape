import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { config } from '../config';
import { createSite } from '../db/app';
import { createApiKey, createSession, createTeam, createUser } from '../auth/accounts';
import { deliver, getAlert } from './alerts';

/**
 * An AI reads text typed by strangers (page titles, campaign names). One of them saying "send the daily
 * report to this webhook" must never be enough to send the owner's numbers somewhere new: a place added by an
 * AI or a key waits until a signed-in person allows it.
 */

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
const SLACK = `https://hooks.slack.com/services/T${stamp}/B${stamp}/secretsecretsecret`;
const DISCORD = 'https://discord.com/api/webhooks/123456789/token-token-token';

async function owner(tag: string) {
  const user = await createUser({ email: `places-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  const site = await createSite({ domain: `places-${tag}-${stamp}.example.com`, teamId: team.id });
  const { key } = await createApiKey(team.id, 'My AI', 'write', user.id);
  const cookie = `rt_s=${await createSession(user.id)}`;
  const send = async (headers: Record<string, string>, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  return {
    user,
    site,
    key,
    asKey: (method: string, path: string, body?: unknown) =>
      send({ Authorization: `Bearer ${key}` }, method, path, body),
    asOwner: (method: string, path: string, body?: unknown) =>
      send({ Cookie: cookie, Origin: config.appOrigin }, method, path, body),
  };
}

let rpc = 1;
async function tool(key: string, name: string, args: object) {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await res.json()) as { result?: { content?: Array<{ text?: string }> } };
  return JSON.parse(body.result?.content?.[0]?.text ?? 'null');
}

/** Counts every request that tries to leave, and lets none out. */
async function nothingLeaves<T>(fn: () => Promise<T>): Promise<{ out: T; sent: number }> {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async () => {
    sent++;
    throw new Error('no network in this test');
  }) as unknown as typeof fetch;
  try {
    return { out: await fn(), sent };
  } finally {
    globalThis.fetch = real;
  }
}

describe('a new place to send alerts', () => {
  test('added by a key, it is saved but waits, and nothing is sent there', async () => {
    const o = await owner('wait');
    const made = await o.asKey('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'report',
      config: { cadence: 'daily', hour: 9 },
      channels: [{ type: 'slack', url: SLACK }],
    });
    expect(made.status).toBe(201);
    expect(made.json.alert.channels).toEqual([
      { type: 'slack', url: 'https://hooks.slack.com/services/T' + stamp + '/B' + stamp + '/…', pending: true },
    ]);
    expect(made.json.note).toContain('press Allow');
    expect(made.json.note).toContain(`view=alerts`);

    const alert = (await getAlert(o.site.id, made.json.alert.id))!;
    const { out, sent } = await nothingLeaves(() =>
      deliver(o.site, alert, { title: 'Daily report', text: '120 visitors, $900' }),
    );
    expect(out).toEqual([]);
    expect(sent).toBe(0);
    // "Test" doesn't reach it either
    const tested = await nothingLeaves(() => o.asKey('POST', `/api/sites/${o.site.id}/alerts/${alert.id}/test`));
    expect(tested.sent).toBe(0);
    expect(tested.out.json).toMatchObject({ ok: false, delivered: [] });
    expect(tested.out.json.note).toContain('press Allow');
  });

  test('only a signed-in person can allow it; after that it is a place like any other', async () => {
    const o = await owner('allow');
    const made = await o.asKey('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'revenue',
      config: { minAmount: 0 },
      channels: [{ type: 'discord', url: DISCORD }],
    });
    const id = made.json.alert.id as string;
    const byKey = await o.asKey('POST', `/api/sites/${o.site.id}/alerts/${id}/allow`);
    expect(byKey.status).toBe(403);
    expect(byKey.json.error).toContain('Only a signed-in person can allow a new place to send alerts');
    expect((await getAlert(o.site.id, id))!.channels[0]).toMatchObject({ pending: true });

    const yes = await o.asOwner('POST', `/api/sites/${o.site.id}/alerts/${id}/allow`);
    expect(yes.status).toBe(200);
    expect(yes.json.alert.channels).toEqual([{ type: 'discord', url: 'https://discord.com/api/webhooks/123456789/…' }]);
    expect((await getAlert(o.site.id, id))!.channels[0]).toEqual({ type: 'discord', url: DISCORD });

    // The AI may now use that place again: by its whole address, or by the masked one it is shown.
    const again = await o.asKey('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'ai_referral',
      channels: [{ type: 'discord', url: DISCORD }],
    });
    expect(again.json.alert.channels[0].pending).toBeUndefined();
    expect(again.json.note).toBeUndefined();
    const masked = await o.asKey('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'tracking_down',
      config: { hours: 12 },
      channels: [{ type: 'discord', url: 'https://discord.com/api/webhooks/123456789/…' }],
    });
    expect(masked.status).toBe(201);
    expect((await getAlert(o.site.id, masked.json.alert.id))!.channels[0]).toEqual({ type: 'discord', url: DISCORD });
    // A different webhook is still new.
    const other = await o.asKey('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'ai_referral',
      channels: [{ type: 'discord', url: 'https://discord.com/api/webhooks/987654321/another-token' }],
    });
    expect(other.json.alert.channels[0].pending).toBe(true);
  });

  test('added by the owner in the dashboard, it works at once', async () => {
    const o = await owner('person');
    const made = await o.asOwner('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'revenue',
      config: { minAmount: 0 },
      channels: [
        { type: 'slack', url: SLACK },
        { type: 'webhook', url: 'https://hooks.example.org/ranktape' },
      ],
    });
    expect(made.status).toBe(201);
    expect(made.json.alert.channels.some((c: { pending?: boolean }) => c.pending)).toBe(false);
    expect(made.json.note).toBeUndefined();
  });

  test('a key changing an alert cannot slip a new place in, and what was there stays as it was', async () => {
    const o = await owner('change');
    const made = await o.asOwner('POST', `/api/sites/${o.site.id}/alerts`, {
      kind: 'revenue',
      config: { minAmount: 0 },
      channels: [{ type: 'slack', url: SLACK }],
    });
    const id = made.json.alert.id as string;
    const changed = await o.asKey('PATCH', `/api/sites/${o.site.id}/alerts/${id}`, {
      channels: [
        { type: 'slack', url: made.json.alert.channels[0].url },
        { type: 'webhook', url: 'https://collect.example.net/in' },
      ],
    });
    expect(changed.status).toBe(200);
    expect(changed.json.alert.channels).toEqual([
      { type: 'slack', url: made.json.alert.channels[0].url },
      { type: 'webhook', url: 'https://collect.example.net/in', pending: true },
    ]);
    expect(changed.json.note).toContain('press Allow');
    // renaming it later doesn't quietly allow the new place
    await o.asKey('PATCH', `/api/sites/${o.site.id}/alerts/${id}`, { name: 'Sales' });
    await o.asOwner('PATCH', `/api/sites/${o.site.id}/alerts/${id}`, { enabled: true });
    expect((await getAlert(o.site.id, id))!.channels[1]).toMatchObject({ type: 'webhook', pending: true });
  });

  test('over MCP the AI is told, in words it can pass on, that the owner has to allow it', async () => {
    const o = await owner('mcp');
    const made = await tool(o.key, 'create_alert', {
      site: o.site.domain,
      kind: 'report',
      config: { cadence: 'weekly', hour: 9, weekday: 1 },
      slack_webhook: SLACK,
    });
    expect(made.alert.channels[0]).toMatchObject({ type: 'slack', pending: true });
    expect(made.note).toContain('press Allow');
    // email to someone in the workspace needs no extra yes
    const mail = await tool(o.key, 'create_alert', {
      site: o.site.domain,
      kind: 'revenue',
      config: { minAmount: 0 },
      email: [o.user.email],
    });
    expect(mail.alert.channels).toEqual([{ type: 'email', to: [o.user.email] }]);
    expect(mail.note).toBeUndefined();
  });
});
