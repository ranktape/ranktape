import { Hono } from 'hono';
import { ROLE_RANK, consumeToken, roleIn } from '../auth/accounts';
import type { AppEnv } from '../auth/middleware';
import { config } from '../config';
import { getSite } from '../db/app';
import { DRAIN_MAX_BYTES, handleDrain } from './drain';
import { catchUp, exchangeCode, handleWebhook, listProjects, saveConnection } from './vercel';

/** Where the owner lands after Vercel: Grow → Connect, where the tile says what happened. */
const back = (domain: string, extra: string) =>
  `${config.appUrl}/?site=${encodeURIComponent(domain)}&view=grow&tab=connect&${extra}`;

/**
 * Vercel sends the owner back here after they install our integration on its page (the Redirect URL in
 * Vercel's Integration Console). It is under /api/auth, so the signed-in person is known: only the same admin
 * who pressed Connect, with the signed state we gave Vercel, finishes it. Anything else connects nothing.
 */
export const vercelAuthRoutes = new Hono<AppEnv>();

vercelAuthRoutes.get('/callback', async (c) => {
  const st = await consumeToken<{ mode?: string; siteId?: string; userId?: string }>(
    'oauth_state',
    c.req.query('state') || '',
  );
  // Installed from Vercel's own pages, not from a Connect button: there is no site to put it on yet.
  if (!st?.data || st.data.mode !== 'vercel')
    return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=vercel-start`);
  const site = getSite(String(st.data.siteId ?? ''));
  if (!site?.team_id) return c.redirect(`${config.appUrl}/?connect=failed`);
  const p = c.get('principal');
  const role = p?.kind === 'user' && p.user.id === st.data.userId ? await roleIn(site.team_id, p.user.id) : null;
  if (!role || ROLE_RANK[role] < ROLE_RANK.admin) return c.redirect(back(site.domain, 'connect=vercel-forbidden'));
  const code = c.req.query('code');
  if (!code) return c.redirect(back(site.domain, 'connect=vercel-cancelled'));
  try {
    const link = await exchangeCode(code);
    const { project } = await saveConnection(
      site,
      link,
      await listProjects(link),
      p!.kind === 'user' ? p!.user.id : null,
    );
    // The last 30 days of releases, now, so the tile isn't empty.
    if (project)
      void catchUp(site).catch((e) => console.error('[vercel] first read', site.domain, (e as Error).message));
  } catch (e) {
    console.error('[vercel] connect', site.domain, (e as Error).message);
    return c.redirect(back(site.domain, 'connect=vercel-failed'));
  }
  return c.redirect(back(site.domain, 'connected=vercel'));
});

const MAX_BYTES = 256_000;

/**
 * Vercel's webhook, for every installation (the Webhook URL in the Integration Console). Signed with our
 * client secret.
 */
export const vercelHookRoutes = new Hono();

vercelHookRoutes.post('/webhook', async (c) => {
  if (Number(c.req.header('content-length') || 0) > MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const raw = await c.req.text();
  if (raw.length > MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const r = await handleWebhook(raw, c.req.header('x-vercel-signature'));
  if (r.status !== 200) return c.json({ error: r.note }, r.status);
  return c.json({ ok: true, saved: r.saved });
});

/**
 * The site's log drain (vercel/drain.ts): robots' requests from Vercel's own logs, signed with the drain's
 * secret.
 */
vercelHookRoutes.post('/drain/:id', async (c) => {
  if (Number(c.req.header('content-length') || 0) > DRAIN_MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const raw = await c.req.text();
  if (raw.length > DRAIN_MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const r = await handleDrain(c.req.param('id'), raw, c.req.header('x-vercel-signature'));
  if (r.status !== 200) return c.json({ error: r.note }, r.status);
  return c.json({ ok: true, saved: r.saved });
});
