import { Hono } from 'hono';
import { personOnly, type AppEnv, type Ctx } from '../auth/middleware';
import { config } from '../config';
import { sha256Hex } from '../lib/crypto';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import {
  deviceFor,
  deviceLabel,
  listDevices,
  readSubscription,
  removeDevice,
  saveDevice,
  sendToDevices,
} from './devices';
import { pushPublicKey } from './webpush';

export const pushRoutes = new Hono<AppEnv>();

function signIn(c: Ctx): { userId: string; session: string } {
  const user = personOnly(c, 'switch notifications on');
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(403, 'Sign in first.', 'user_required');
  return { userId: user.id, session: sha256Hex(p.token) };
}

pushRoutes.get('/', async (c) => {
  const { userId } = signIn(c);
  const [key, devices] = await Promise.all([pushPublicKey(), listDevices(userId)]);
  return c.json({ key, devices });
});

pushRoutes.post('/devices', async (c) => {
  const { userId, session } = signIn(c);
  if (!limits.heavy.take(`push:${userId}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  const sub = readSubscription(await readJson(c, 4000));
  if (!sub) throw new HttpError(400, "That isn't a notification address from a browser.");
  await saveDevice(userId, session, sub, deviceLabel(c.req.header('user-agent') ?? ''));
  return c.json({ ok: true, devices: await listDevices(userId) });
});

pushRoutes.delete('/devices', async (c) => {
  const { userId } = signIn(c);
  const body = await readJson<{ endpoint?: unknown }>(c, 4000);
  if (typeof body?.endpoint !== 'string') throw new HttpError(400, 'Say which device.');
  await removeDevice(userId, body.endpoint);
  return c.json({ ok: true, devices: await listDevices(userId) });
});

pushRoutes.post('/test', async (c) => {
  const { userId } = signIn(c);
  if (!limits.heavy.take(`push-test:${userId}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  const body = await readJson<{ endpoint?: unknown }>(c, 4000);
  const device = typeof body?.endpoint === 'string' ? await deviceFor(userId, body.endpoint) : null;
  if (!device) throw new HttpError(404, 'Notifications are not on for this browser.');
  const reached = await sendToDevices([device], {
    title: 'Notifications are on',
    body: 'This is how RankTape tells you when something happens.',
    url: `${config.appUrl}/`,
    tag: 'ranktape-test',
  });
  return c.json({ ok: reached > 0 });
});
