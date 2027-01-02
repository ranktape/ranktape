import { Hono } from 'hono';
import { ROLE_RANK, consumeToken, createToken, roleIn } from '../auth/accounts';
import type { AppEnv } from '../auth/middleware';
import { config } from '../config';
import { getSite } from '../db/app';
import { HttpError, readJson } from '../lib/http';
import { needsOwner, ownerOnly } from '../ops/keys-routes';
import { isOwner, setServerKey } from '../ops/keys';
import { GITHUB_APP, githubManifest, installPage, keepGithubApp, makePage, takeGithub } from './github';
import { OWN, markProved } from './own';
import { POSTHOG_APP, POSTHOG_SCOPES, clientPageUrl } from './posthog';
import { backUrl, signInUrl, startState, swapCode, type Started } from './signin';
import { SUPABASE_APP } from './supabase';

/** Where the owner lands after signing in somewhere: Grow > Connect, where the tile says what happened. */
const back = (domain: string, extra: string) =>
  `${config.appUrl}/?site=${encodeURIComponent(domain)}&view=grow&tab=connect&${extra}`;

/** Under /api/auth, so the person who comes back is known by their own sign-in here. */
export const appAuthRoutes = new Hono<AppEnv>();

appAuthRoutes.get('/:app/back', async (c) => {
  const id = c.req.param('app');
  const own = Object.hasOwn(OWN, id) ? OWN[id]! : undefined;
  if (!own?.app || !own.finish) throw new HttpError(404, 'Not found.');
  const st = await consumeToken<Partial<Started>>('oauth_state', c.req.query('state') || '');
  // Made by another flow, or for another company, or used before: connects nothing.
  if (!st?.data || st.data.mode !== 'app' || st.data.app !== id)
    return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=app-start`);
  const site = getSite(String(st.data.siteId ?? ''));
  if (!site?.team_id) return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=app-start`);
  const p = c.get('principal');
  const user = p?.kind === 'user' && p.user.id === st.data.userId ? p.user : null;
  const role = user ? await roleIn(site.team_id, user.id) : null;
  if (!user || !role || ROLE_RANK[role] < ROLE_RANK.admin)
    return c.redirect(back(site.domain, 'connect=app-forbidden'));
  // GitHub, after the owner picked the repositories: ask who they are again, which GitHub answers by itself
  // this time.
  if (id === 'github' && c.req.query('setup_action')) return c.redirect(await signInUrl(GITHUB_APP, site.id, user.id));
  const code = c.req.query('code');
  if (!code) return c.redirect(back(site.domain, 'connect=app-cancelled'));
  try {
    const grant = await swapCode(own.app, code, String(st.data.verifier ?? ''));
    if (!(await own.finish(site, grant, user.id)))
      return c.redirect(installPage(await startState(GITHUB_APP, site.id, user.id, '')));
    if (isOwner(user.email)) await markProved(id);
    void Promise.resolve(own.read(site)).catch((e) =>
      console.error(`[${id}] first read`, site.domain, (e as Error).message),
    );
  } catch (e) {
    console.error(`[${id}] connect`, site.domain, (e as Error).message);
    return c.redirect(back(site.domain, 'connect=app-failed'));
  }
  return c.redirect(back(site.domain, `connected=${id}`));
});

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The person who runs this server makes its GitHub app, in the company's account there: GitHub shows every
 * line of it, and they press once.
 */
appAuthRoutes.get('/github/make', async (c) => {
  await needsOwner(c);
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(404, 'Not found.');
  const company = (c.req.query('company') ?? '').trim();
  if (!makePage(company, ''))
    throw new HttpError(400, "Type the company's name on GitHub: letters, numbers and single dashes.");
  const state = await createToken('oauth_state', 30 * 60_000, { data: { mode: 'github-app', userId: p.user.id } });
  // GitHub takes the description as a form, so a page with one button sends it. The only thing it may post to
  // is GitHub.
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action https://github.com; frame-ancestors 'none'; base-uri 'none'",
  );
  c.header('Cache-Control', 'no-store');
  return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Make the GitHub app</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#17181a;font:17px/1.5 system-ui,sans-serif}form{max-width:420px;padding:32px;background:#fff;border-radius:20px}h1{margin:0 0 8px;font-size:28px;line-height:1.15;letter-spacing:-.02em}p{margin:0 0 16px;color:#5c5f64}b{color:#17181a}button{margin-top:8px;height:48px;padding:0 24px;border:0;border-radius:12px;background:#17181a;color:#fff;font:600 17px system-ui,sans-serif;cursor:pointer}</style>
<form method="post" action="${escape(makePage(company, state)!)}"><h1>Make the GitHub app</h1><p>GitHub opens with everything filled in. Press the green button there and you come straight back.</p>${company && `<p>People will see <b>${escape(company)}</b> as its maker. If GitHub can't find the page, make that account there first.</p>`}<input type="hidden" name="manifest" value="${escape(JSON.stringify(githubManifest()))}"><button>Open GitHub</button></form></html>`);
});

appAuthRoutes.get('/github/made', async (c) => {
  // The way back from GitHub. The state was made for this person, and works once.
  ownerOnly(c);
  const p = c.get('principal');
  const st = await consumeToken<{ mode?: string; userId?: string }>('oauth_state', c.req.query('state') || '');
  if (p?.kind !== 'user' || st?.data?.mode !== 'github-app' || st.data.userId !== p.user.id)
    return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=app-start`);
  try {
    await keepGithubApp(c.req.query('code') ?? '');
  } catch (e) {
    console.error('[github] making our app', (e as Error).message);
    return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=app-failed`);
  }
  return c.redirect(`${config.appUrl}/?view=grow&tab=connect&connect=app-made`);
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Our app at Supabase: its two values, pasted once by the person who runs this server. Never shown again. */
export const appOwnerRoutes = new Hono<AppEnv>();
appOwnerRoutes.get('/apps', async (c) => {
  await needsOwner(c);
  return c.json({
    github: GITHUB_APP.client() !== null,
    supabase: SUPABASE_APP.client() !== null,
    supabaseBack: backUrl(SUPABASE_APP),
  });
});
appOwnerRoutes.put('/apps/supabase', async (c) => {
  await needsOwner(c);
  const body = await readJson<{ id?: unknown; secret?: unknown }>(c);
  const id = String(body?.id ?? '').trim();
  const secret = String(body?.secret ?? '').trim();
  if (!UUID.test(id)) throw new HttpError(400, 'The client ID is the long one with dashes, on your app in Supabase.');
  if (secret.length < 20 || secret.length > 300 || /\s/.test(secret))
    throw new HttpError(400, "That doesn't look like the client secret.");
  await setServerKey('supabase_id', id);
  await setServerKey('supabase_secret', secret);
  return c.json({ ok: true });
});

const clientPage = () => ({
  client_id: clientPageUrl(),
  client_name: 'RankTape',
  client_uri: config.appUrl,
  logo_uri: `${config.appUrl}/assets/app-512.v2.png`,
  policy_uri: `${config.appUrl}/privacy`,
  tos_uri: `${config.appUrl}/terms`,
  redirect_uris: [backUrl(POSTHOG_APP)],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
  scope: POSTHOG_SCOPES.join(' '),
  'com.posthog': { scopes: POSTHOG_SCOPES, optional_scopes: [] },
});

export const clientPageRoute = new Hono();
clientPageRoute.get('/ranktape.json', (c) => {
  c.header('Cache-Control', 'public, max-age=3600');
  return c.json(clientPage());
});

const MAX_BYTES = 1_000_000;

/**
 * GitHub's messages. Nothing is read before the signature, made with a secret only GitHub and this server
 * have, is checked.
 */
export const githubHookRoutes = new Hono();
githubHookRoutes.post('/webhook', async (c) => {
  if (Number(c.req.header('content-length') || 0) > MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const raw = await c.req.text();
  if (raw.length > MAX_BYTES) return c.json({ error: 'Too large' }, 413);
  const r = await takeGithub(raw, c.req.header('x-github-event'), c.req.header('x-hub-signature-256'));
  if (r.status !== 200) return c.json({ error: r.note }, r.status);
  return c.json({ ok: true, saved: r.saved });
});
