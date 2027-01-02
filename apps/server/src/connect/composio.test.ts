import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { accountsOf, asker, connectLink } from './composio';

/** Composio's answers as its documents describe them. */
function composio(answers: Record<string, unknown>) {
  const calls: Array<{ url: string; body: any; key: string | null }> = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({
      url: u,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      key: new Headers(init?.headers).get('x-api-key'),
    });
    for (const [part, answer] of Object.entries(answers))
      if (u.includes(part)) return new Response(JSON.stringify(answer));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

beforeAll(() => {
  process.env.COMPOSIO_API_KEY = 'test-key';
});
afterAll(() => {
  delete process.env.COMPOSIO_API_KEY;
});

describe('connecting through Composio', () => {
  test('each site is its own user, and the customer comes back to the page they left', async () => {
    const c = composio({
      '/link': { redirect_url: 'https://connect.example/abc' },
      '/tool_router/session': { session_id: 'sess1' },
    });
    const url = await connectLink('site1', 'google_analytics', 'https://app/back', c.fetcher);
    expect(url).toBe('https://connect.example/abc');
    expect(c.calls[0]!.key).toBe('test-key');
    expect(c.calls[0]!.body).toMatchObject({
      user_id: 'site1',
      manage_connections: { enable: true, callback_url: 'https://app/back' },
    });
    expect(c.calls[1]!.url).toContain('/session/sess1/link');
    expect(c.calls[1]!.body).toEqual({ toolkit: 'google_analytics', callback_url: 'https://app/back' });
  });

  test('reads the logins a site has made', async () => {
    const c = composio({
      connected_accounts: { items: [{ id: 'ca_1', status: 'ACTIVE', toolkit: { slug: 'google_analytics' } }] },
    });
    expect(await accountsOf('site1', c.fetcher)).toEqual([
      { id: 'ca_1', toolkit: 'google_analytics', status: 'ACTIVE' },
    ]);
    expect(c.calls[0]!.url).toContain('user_ids=site1');
  });

  test("asking a platform answers like fetch, with the platform's own status", async () => {
    const c = composio({
      proxy_execute: { result_type: 'completed', status: 403, data: { error: 'no' } },
      '/tool_router/session': { session_id: 'sess2' },
    });
    const res = await asker(
      'site-ask',
      'google_analytics',
      c.fetcher,
    )('https://analyticsdata.googleapis.com/v1beta/x', { method: 'POST', body: '{"a":1}' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'no' });
    const sent = c.calls.at(-1)!.body;
    expect(sent).toEqual({
      toolkit_slug: 'google_analytics',
      endpoint: 'https://analyticsdata.googleapis.com/v1beta/x',
      method: 'POST',
      body: { a: 1 },
    });
  });

  test('a blocked request is an error, not an empty answer', async () => {
    const c = composio({
      proxy_execute: { result_type: 'blocked', message: 'not allowed' },
      '/tool_router/session': { session_id: 'sess3' },
    });
    await expect(asker('site-blocked', 'x', c.fetcher)('https://a.example/')).rejects.toThrow('not allowed');
  });
});
