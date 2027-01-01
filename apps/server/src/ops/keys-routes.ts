import { Hono } from 'hono';
import type { AppEnv, Ctx } from '../auth/middleware';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { SERVER_KEYS, isOwner, removeServerKey, serverKeyStates, setServerKey, type ServerKey } from './keys';
import { tell } from '../lib/fellback';

export const ownerRoutes = new Hono<AppEnv>();

export function needsOwner(c: Ctx): void {
  const p = c.get('principal');
  if (p?.kind !== 'user' || !isOwner(p.user.email)) throw new HttpError(404, 'Not found.');
}

const HERE: ReadonlySet<ServerKey> = new Set<ServerKey>(['composio']);

function keyName(c: Ctx): ServerKey {
  const name = c.req.param('name') ?? '';
  if (!(name in SERVER_KEYS) || !HERE.has(name as ServerKey)) throw new HttpError(404, 'Not found.');
  return name as ServerKey;
}

async function keyWorks(value: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  const res = await fetcher('https://backend.composio.dev/api/v3.1/connected_accounts?limit=1', {
    headers: { 'x-api-key': value },
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok;
}

const statesHere = () => serverKeyStates().filter((k) => HERE.has(k.name));

ownerRoutes.get('/keys', (c) => {
  needsOwner(c);
  return c.json({ keys: statesHere() });
});

ownerRoutes.put('/keys/:name', async (c) => {
  needsOwner(c);
  const name = keyName(c);
  const value = (await readJson<{ value?: string }>(c))?.value?.trim() ?? '';
  if (value.length < 8 || value.length > 2000) throw new HttpError(400, "That doesn't look like a key.");
  if (!limits.heavy.take(`owner-key:${name}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  const works = await keyWorks(value).catch((e) => {
    tell('[keys] checking the Composio key', 'the owner', e);
    throw new HttpError(502, "Composio didn't answer, so the key couldn't be checked. Try again in a minute.");
  });
  if (!works) throw new HttpError(400, 'That key was refused.');
  await setServerKey(name, value);
  return c.json({ keys: statesHere() });
});

ownerRoutes.delete('/keys/:name', async (c) => {
  needsOwner(c);
  await removeServerKey(keyName(c));
  return c.json({ keys: statesHere() });
});
