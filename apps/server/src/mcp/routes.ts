import type { Server } from 'bun';
import { Hono } from 'hono';
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { authApiKey, roleIn } from '../auth/accounts';
import type { Principal } from '../auth/middleware';
import { aiOfApp } from '../auth/ai-apps';
import { loadClient, RESOURCE_METADATA_URL } from '../auth/oauth';
import { authOAuthToken } from '../auth/oauth-store';
import { cameTo } from '../lib/address';
import { limits } from '../lib/ratelimit';
import { buildServer, callerKey, type Shown } from './server';

/**
 * POST /mcp — the Streamable HTTP endpoint for AI apps. Stateless: each request builds a small server bound
 * to the caller's permissions, so it scales like any other API call. Auth: a RankTape API key (rt_…) or an
 * OAuth access token (rtat_…). Without one we answer 401 with a pointer to our OAuth metadata, which is how
 * Claude/ChatGPT start the sign-in flow.
 */
const MAX_BODY = 1_000_000;

/**
 * Calls being answered right now, per caller. Each call builds a whole server with every tool, so a flood
 * from one key used to fill the memory before its calls were even counted: 1,500 at once took the server from
 * 417 MB to 1,433 MB, more than the live machine has. An AI needs a few at once; the rest are told to wait,
 * before anything is built.
 */
const AT_ONCE = 16;
const answering = new Map<string, number>();
const TOO_MANY = 'Too many calls at once. Wait a second, then retry.';

/** The answer for a call that must wait: a tool result the AI reads, or a plain error for anything else. */
async function tooMany(req: Request): Promise<Response> {
  const msg = (await req.json().catch(() => null)) as { id?: unknown; method?: string } | null;
  const id = msg && typeof msg === 'object' && 'id' in msg ? msg.id : null;
  const headers = { ...cors, 'Content-Type': 'application/json', 'Retry-After': '1' };
  if (msg?.method === 'tools/call') {
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: TOO_MANY }], isError: true } }),
      { status: 200, headers },
    );
  }
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: TOO_MANY } }), {
    status: 429,
    headers,
  });
}
const cors: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};

async function bearerPrincipal(
  header: string | undefined,
): Promise<{ p: Principal | null; error: 'missing' | 'invalid' | null }> {
  const m = header?.match(/^bearer\s+(\S+)$/i);
  if (!m) return { p: null, error: 'missing' };
  const raw = m[1]!;
  if (raw.startsWith('rt_')) {
    const key = await authApiKey(raw);
    return key ? { p: { kind: 'key', key }, error: null } : { p: null, error: 'invalid' };
  }
  if (raw.startsWith('rtat_')) {
    const grant = await authOAuthToken(raw);
    return grant && (await roleIn(grant.teamId, grant.userId))
      ? { p: { kind: 'oauth', grant }, error: null }
      : { p: null, error: 'invalid' };
  }
  return { p: null, error: 'invalid' };
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const shownBefore = new Map<string, Shown>();

/**
 * An app that comes back to the owner's own computer (localhost, or an address only an app there opens) runs
 * on it.
 */
const onThisComputer = (uri: string) =>
  !/^https:/i.test(uri) || /^https:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(uri);

/**
 * What each AI app is shown.
 *  - Claude (claude.ai and the Claude apps, known by the return address they registered): every tool by its own name.
 *    Its connector directory turns away catch-all tools, which is what the doors are; and it picks among many itself.
 *  - ChatGPT: the everyday tools by name, no doors (CHAT in server.ts).
 *  - An app that asks (/mcp?tools=all): every tool.
 *  - Everyone else: the short list and the doors (some apps show an AI only its first 40 or so tools).
 * An app that runs on its maker's computers is never offered a place to put a secret, whatever it is shown.
 */
export async function shownTo(p: Principal, asked: string | undefined): Promise<Shown> {
  const every: Shown = asked === 'all' ? { all: true } : {};
  if (p.kind !== 'oauth') return every;
  const id = p.grant.clientId;
  let shown = shownBefore.get(id);
  if (!shown) {
    const client = await loadClient(id).catch((e) => {
      console.error('[mcp] which app is this:', (e as Error).message);
      return null;
    });
    // Not known this time: careful, and asked again at the next call.
    if (!client) return { ...every, cloud: true };
    const app = aiOfApp(client.name, JSON.stringify(client.redirect_uris));
    shown = {
      ...(app === 'claude' ? { all: true } : app === 'chatgpt' ? { chat: true } : {}),
      cloud: !client.redirect_uris.some(onThisComputer),
    };
    if (shownBefore.size > 10_000) shownBefore.clear();
    shownBefore.set(id, shown);
  }
  return every.all ? { all: true, cloud: shown.cloud } : shown;
}

const door = createMcpHandler(
  ({ authInfo }) => {
    const { p, shown } = authInfo!.extra as { p: Principal; shown: Shown };
    return buildServer(p, shown);
  },
  {
    legacy: 'reject',
    maxRequestBodySize: MAX_BODY,
    maxSubscriptions: 0,
    onerror: (e) => console.error('[mcp]', e.message),
  },
);

/** Older apps get one plain JSON answer, as they always have here. The toolkit's own way for them is a stream. */
async function olderApp(req: Request, p: Principal, shown: Shown): Promise<Response> {
  const server = buildServer(p, shown);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MAX_BODY,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}

export const mcpRoutes = new Hono<{ Bindings: { server?: Server<unknown> } }>();

const QUIET_S = 240;

mcpRoutes.options('/', (c) => c.body(null, 204, cors));

mcpRoutes.all('/', async (c) => {
  const { p, error } = await bearerPrincipal(c.req.header('authorization'));
  if (!p) {
    const challenge = `Bearer resource_metadata="${RESOURCE_METADATA_URL(cameTo(c))}"${error === 'invalid' ? ', error="invalid_token", error_description="The token is invalid, expired or revoked"' : ''}`;
    return c.json(
      {
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: error === 'invalid' ? 'Invalid or expired token' : 'Sign in to RankTape to connect',
        },
        id: null,
      },
      401,
      { ...cors, 'WWW-Authenticate': challenge },
    );
  }
  if (c.req.method !== 'POST') {
    // Stateless server: no server-initiated stream and no sessions to delete.
    return c.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }, 405, {
      ...cors,
      Allow: 'POST, OPTIONS',
    });
  }
  if (Number(c.req.header('content-length') || 0) > MAX_BODY)
    return c.json({ jsonrpc: '2.0', error: { code: -32600, message: 'Request too large' }, id: null }, 413, cors);

  const who = callerKey(p);
  const busy = answering.get(who) ?? 0;
  if (busy >= AT_ONCE || !limits.api.has('mcp:' + who)) return tooMany(c.req.raw);
  answering.set(who, busy + 1);
  c.env?.server?.timeout(c.req.raw, QUIET_S);
  try {
    const shown = await shownTo(p, c.req.query('tools'));
    const req = c.req.raw;
    const res = (await isLegacyRequest(req, undefined, { maxRequestBodySize: MAX_BODY }))
      ? await olderApp(req, p, shown)
      : await door.fetch(req, { authInfo: { token: '', clientId: who, scopes: [], extra: { p, shown } } });
    return withCors(res);
  } finally {
    const left = (answering.get(who) ?? 1) - 1;
    if (left > 0) answering.set(who, left);
    else answering.delete(who);
  }
});
