import { serverKey } from '../ops/keys';

/**
 * One login per platform, without us holding the login: a customer signs in on the platform's own page, and
 * every later request goes out through Composio, which adds their login and keeps it fresh. Each site is its
 * own Composio user, so one customer's connection can never answer for another's.
 */
const API = 'https://backend.composio.dev/api/v3.1';
type Fetcher = typeof fetch;

export const composioOn = (): boolean => Boolean(serverKey('composio'));

async function api<T>(method: string, path: string, body: unknown, fetcher: Fetcher): Promise<T> {
  const key = serverKey('composio');
  if (!key) throw new Error('Connections are not switched on for this server yet.');
  const res = await fetcher(`${API}${path}`, {
    method,
    headers: { 'x-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Composio answered ${res.status}: ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** The page where the customer signs in to the platform. They come back to `back`. */
export async function connectLink(
  siteId: string,
  toolkit: string,
  back: string,
  fetcher: Fetcher = fetch,
): Promise<string> {
  const s = await api<{ session_id: string }>(
    'POST',
    '/tool_router/session',
    { user_id: siteId, toolkits: { enable: [toolkit] }, manage_connections: { enable: true, callback_url: back } },
    fetcher,
  );
  // Composio's own example names the way back on the link too, so the customer always lands back here.
  const link = await api<{ redirect_url?: string }>(
    'POST',
    `/tool_router/session/${s.session_id}/link`,
    { toolkit, callback_url: back },
    fetcher,
  );
  if (!link.redirect_url) throw new Error('Composio gave no sign-in page.');
  return link.redirect_url;
}

interface ComposioAccount {
  id: string;
  toolkit: string;
  status: string;
}

interface RawAccount {
  id?: string;
  nanoid?: string;
  status?: string;
  toolkit?: { slug?: string };
  toolkit_slug?: string;
}

/** Every login this site has made. */
export async function accountsOf(siteId: string, fetcher: Fetcher = fetch): Promise<ComposioAccount[]> {
  const j = await api<{ items?: RawAccount[] }>(
    'GET',
    `/connected_accounts?user_ids=${encodeURIComponent(siteId)}&limit=100`,
    null,
    fetcher,
  );
  return (j.items ?? [])
    .map((a) => ({
      id: a.id ?? a.nanoid ?? '',
      toolkit: a.toolkit?.slug ?? a.toolkit_slug ?? '',
      status: a.status ?? '',
    }))
    .filter((a) => a.id);
}

export async function removeAccount(id: string, fetcher: Fetcher = fetch): Promise<void> {
  await api('DELETE', `/connected_accounts/${encodeURIComponent(id)}`, null, fetcher);
}

/** Sessions take a moment to make, so each site and platform keeps one for a while. */
const sessions = new Map<string, { id: string; until: number }>();

async function proxySession(siteId: string, toolkit: string, fetcher: Fetcher, now = Date.now()): Promise<string> {
  const name = `${siteId} ${toolkit}`;
  const hit = sessions.get(name);
  if (hit && hit.until > now) return hit.id;
  const s = await api<{ session_id: string }>(
    'POST',
    '/tool_router/session',
    { user_id: siteId, toolkits: { enable: [toolkit] }, proxy_execute: { enable: true } },
    fetcher,
  );
  sessions.set(name, { id: s.session_id, until: now + 20 * 60_000 });
  return s.session_id;
}

interface AskInit {
  method?: string;
  body?: string;
}
/** Ask a platform's own API something, as the customer who connected it. Answers like fetch does. */
export type Ask = (url: string, init?: AskInit) => Promise<Response>;

interface ProxyAnswer {
  result_type?: string;
  status?: number;
  data?: unknown;
  message?: string;
  block_reason?: unknown;
}

export function asker(siteId: string, toolkit: string, fetcher: Fetcher = fetch): Ask {
  return async (url, init = {}) => {
    const id = await proxySession(siteId, toolkit, fetcher);
    const raw = await api<ProxyAnswer & { result?: ProxyAnswer }>(
      'POST',
      `/tool_router/session/${id}/proxy_execute`,
      {
        toolkit_slug: toolkit,
        endpoint: url,
        method: init.method ?? 'GET',
        ...(init.body ? { body: JSON.parse(init.body) as unknown } : {}),
      },
      fetcher,
    ).catch((e: Error) => {
      // A session can end early. The next try makes a new one.
      sessions.delete(`${siteId} ${toolkit}`);
      throw e;
    });
    const r = raw.result ?? raw;
    if (r.result_type === 'blocked')
      throw new Error(`Composio blocked this request: ${r.message ?? 'no reason given'}`);
    return new Response(typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? {}), {
      status: r.status && r.status >= 200 && r.status <= 599 ? r.status : 200,
    });
  };
}
