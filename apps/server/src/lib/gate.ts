import type { Context, Next } from 'hono';
import { DEMO_EMAIL } from '../auth/accounts';
import type { AppEnv } from '../auth/middleware';
import { clientIp } from './http';
import { RateLimiter } from './ratelimit';

export const gates = {
  network: new RateLimiter(3_000, 60),
  caller: new RateLimiter(900, 30),
  guest: new RateLimiter(400, 8),
};
for (const [name, by] of Object.entries(gates)) by.name = name;

/**
 * What the first gate lets by: these come from a few networks for all customers together (payment companies,
 * hosts, AI apps, and people behind one phone company's address), so they are counted by what they are about,
 * right where they are read.
 */
export const COUNTED_THERE: ReadonlyArray<[path: RegExp, by: string]> = [
  [/^\/api\/(event|rec|bot|bot\.gif)$/, 'limits.ingestIp and ingestSite, recIp and recSite, ingest/bots.ts'],
  [/^\/api\/human\/hit\//, 'limits.human'],
  [/^\/api\/webhooks\//, 'a limit for each connection (revenue/routes.ts), and nothing is read before its signature'],
  [
    /^\/api\/(vercel\/(webhook|drain\/.+)|posthog\/deliveries\/.+|github\/webhook|letters\/heard)$/,
    'nothing is read before its signature, and the drain has a limit for each connection',
  ],
  [/^\/mcp(\/|$)/, 'limits.api for each key and app, and so many at once (mcp/routes.ts)'],
  [/^\/(tape\.js|js\/|assets\/)/, 'files that a browser and the door before us keep'],
];

/** A whole website in one answer. */
const WHOLE = /^\/api\/sites\/[^/]+\/(export\.csv|along)$|^\/api\/move\//;
const weight = (c: Context): number =>
  WHOLE.test(c.req.path) ? 60 : c.req.method === 'GET' || c.req.method === 'HEAD' ? 1 : 3;

const OURSELVES = /^(127\.|::1$|::ffff:127\.)/;
const known = (ip: string): boolean => Boolean(ip) && !OURSELVES.test(ip);

const wait = (c: Context, by: RateLimiter, key: string, n: number): Response =>
  c.json({ error: 'That was a lot at once. Try again in a few seconds.', code: 'slow_down' }, 429, {
    'Retry-After': String(Math.max(1, by.retryAfter(key, n))),
  });

export async function networkGate(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const ip = clientIp(c);
  if (c.req.method === 'OPTIONS' || !known(ip) || COUNTED_THERE.some(([path]) => path.test(c.req.path))) return next();
  return gates.network.take(ip) ? next() : wait(c, gates.network, ip, 1);
}

/** After we know who is asking. */
export async function callerGate(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const ip = clientIp(c);
  if (c.req.method === 'OPTIONS' || !known(ip) || COUNTED_THERE.some(([path]) => path.test(c.req.path))) return next();
  const p = c.get('principal');
  // Everybody on the public demo is the same account: there it is each network for itself.
  const who =
    !p || (p.kind === 'user' && p.user.email === DEMO_EMAIL)
      ? null
      : p.kind === 'user'
        ? `u:${p.user.id}`
        : `t:${p.kind === 'key' ? p.key.team_id : p.grant.teamId}`;
  const [by, key, n] = who ? ([gates.caller, who, weight(c)] as const) : ([gates.guest, ip, weight(c)] as const);
  return by.take(key, n) ? next() : wait(c, by, key, n);
}
