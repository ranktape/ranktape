import { Hono } from 'hono';
import { z } from 'zod';
import { ROLE_RANK, createToken, roleIn } from '../auth/accounts';
import { siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { config } from '../config';
import { googleModes } from '../auth/routes';
import { getSite, type Site } from '../db/app';
import { hasScopes } from '../getfound/getfound';
import { turn } from '../getfound/map';
import { connectSearchConsole } from '../gsc/bring';
import { ONE_YES, listProperties, matchProperty, shareKey, syncGsc } from '../gsc/gsc';
import { again } from '../gsc/patience';
import { orElse } from '../lib/fellback';
import { googleAuthUrl, googleEnabled, googleUser, pkcePair, type GoogleTokens } from '../lib/google';
import { integrationFor } from '../revenue/integrations';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { composioOn, connectLink } from './composio';
import {
  byOurGoogle,
  chooseProperty,
  connectBack,
  connections,
  disconnect,
  finishLink,
  platformById,
  readAgain,
  takeAnalytics,
  type Platform,
} from './connect';
import { isOwner } from '../ops/keys';
import { installUrl, vercelOn } from '../vercel/vercel';
import { OWN, isProved } from './own';
import { signInUrl } from './signin';

/** Grow → Connect, for the screen and for your AI. */
export const connectRoutes = new Hono<AppEnv>();

function platform(id: string | undefined): Platform {
  const p = id ? platformById(id) : undefined;
  if (!p?.ready) throw new HttpError(404, "That one isn't ready yet.");
  return p;
}

connectRoutes.get('/:site/connect', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'This is not part of shared dashboards.');
  return c.json(await seenBy(c, site));
});

const runsServer = (c: Ctx): boolean => {
  const who = c.get('principal');
  return who?.kind === 'user' && isOwner(who.user.email);
};
const seenBy = (c: Ctx, site: Site) => connections(site, runsServer(c));

/**
 * Grow → Connect, where the owner presses Connect on Vercel or Search Console (the address an AI hands out:
 * it needs their own sign-in).
 */
const connectPage = (site: Site): string =>
  `${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=grow&tab=connect`;

/** Where to send the owner to sign in. */
connectRoutes.post('/:site/connect/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const p = platform(c.req.param('id'));
  if (p.id === 'vercel') {
    if (!vercelOn()) throw new HttpError(409, 'Vercel is not switched on for this server yet.');
    const who = c.get('principal');
    // Only the person who pressed it can finish it, in their own browser (vercel/routes.ts checks it's them).
    if (who?.kind !== 'user') return c.json({ url: connectPage(site) });
    if (!limits.heavy.take(`connect:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
    const state = await createToken('oauth_state', 30 * 60_000, {
      data: { mode: 'vercel', siteId: site.id, userId: who.user.id },
    });
    return c.json({ url: installUrl(state) });
  }
  const own = p.own ? OWN[p.id] : undefined;
  if (own?.app) {
    if (!own.on() || (!isProved(p.id) && !runsServer(c)))
      throw new HttpError(409, `${p.name} is not switched on for this server yet.`);
    const who = c.get('principal');
    // Only the person who pressed it can finish it, in their own browser (app-routes.ts checks it's them).
    if (who?.kind !== 'user') return c.json({ url: connectPage(site) });
    if (!limits.heavy.take(`connect:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
    return c.json({ url: await signInUrl(own.app, site.id, who.user.id) });
  }
  // Google's own page, asked by us: the one yes "Get found" asks for (getfound/routes.ts), and it comes back
  // here.
  if (byOurGoogle(p))
    return c.json({
      url:
        c.get('principal')?.kind === 'user'
          ? p.id === 'ga4'
            ? `/api/sites/${site.id}/connect/ga4/google`
            : `/api/sites/${site.id}/found/google?again=1`
          : connectPage(site),
    });
  if (!composioOn()) throw new HttpError(409, 'Connections are not switched on for this server yet.');
  if (!limits.heavy.take(`connect:${site.id}`)) throw new HttpError(429, 'One moment. Try again in a few seconds.');
  try {
    return c.json({ url: await connectLink(site.id, p.toolkit, connectBack(config.appUrl, site.domain, p.id)) });
  } catch (e) {
    console.error('[connect] link', site.domain, (e as Error).message);
    throw new HttpError(502, "We couldn't open that sign-in. Try again in a minute.");
  }
});

/** Google's own page, for somebody who pressed Google Analytics. The same one yes as Search Console. */
connectRoutes.get('/:site/connect/ga4/google', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!googleEnabled()) throw new HttpError(404, 'Google is not set up on this server (GOOGLE_CLIENT_ID).');
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(403, 'Connect Google Analytics from the dashboard.');
  const { verifier, challenge } = pkcePair();
  const state = await createToken('oauth_state', 10 * 60_000, {
    data: { mode: 'ga4', verifier, siteId: site.id, userId: p.user.id },
  });
  return c.redirect(googleAuthUrl({ state, challenge, scopes: ONE_YES, offline: true, loginHint: p.user.email }));
});

/** Back from it. Search Console was in the same yes, so a site without it gets that too. */
googleModes.set('ga4', async (c, tokens, data) => {
  const site = getSite(String(data.siteId ?? ''));
  const p = c.get('principal');
  if (!site?.team_id) return c.redirect(`${config.appUrl}/?connect=failed`);
  const at = (result: string) => c.redirect(`${connectPage(site)}&connect=${result}`);
  const user = p?.kind === 'user' && p.user.id === data.userId ? p.user : null;
  const role = user ? await roleIn(site.team_id, user.id) : null;
  if (!user || !role || ROLE_RANK[role] < ROLE_RANK.admin) return at('forbidden');
  if (!tokens.refresh_token) return at('ga4-retry');
  const account = await googleUser(tokens.access_token)
    .then((u) => u.email)
    .catch(orElse(null, "[connect] the Google account's address", site.domain));
  try {
    const said = await takeAnalytics(site, tokens, { account, userId: user.id }, { pressed: true });
    void searchesToo(site, tokens, account, user.id);
    void shareKey(site, account, tokens).catch(
      orElse(0, '[connect] the newest key for the account’s other websites', site.domain),
    );
    return at(`ga4-${said}`);
  } catch (e) {
    console.error('[connect] Analytics after the Google sign-in', site.domain, (e as Error).message);
    return at('ga4-failed');
  }
});

/** Search Console from the same yes, for a site that hasn't got it and is there under its own name. */
async function searchesToo(site: Site, tokens: GoogleTokens, account: string | null, userId: string): Promise<void> {
  try {
    if (!hasScopes(tokens.scope) || (await integrationFor(site.id, 'gsc'))) return;
    const props = await again(() => listProperties(tokens.access_token));
    const property = matchProperty(site.domain, props);
    if (!property) return;
    await connectSearchConsole(site, tokens, props, property, account, userId);
    await syncGsc(site, { days: 90 });
    await turn(site);
  } catch (e) {
    console.error('[connect] Search Console beside Analytics', site.domain, (e as Error).message);
  }
}

/** Back from signing in. Answers whether the platform agrees. */
connectRoutes.post('/:site/connect/:id/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const p = platform(c.req.param('id'));
  if (!limits.heavy.take(`connect-check:${site.id}`))
    throw new HttpError(429, 'One moment. Try again in a few seconds.');
  try {
    const connected = await finishLink(site, p);
    return c.json({ connected, ...(await seenBy(c, site)) });
  } catch (e) {
    console.error('[connect] check', site.domain, (e as Error).message);
    throw new HttpError(502, (e as Error).message.slice(0, 200));
  }
});

connectRoutes.post('/:site/connect/:id/property', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = await readJson<{ property?: string; properties?: unknown }>(c);
  const some = Array.isArray(body?.properties)
    ? body.properties.filter((x): x is string => typeof x === 'string').slice(0, 100)
    : [];
  try {
    await chooseProperty(site, platform(c.req.param('id')), body?.property ?? '', some);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
  return c.json(await seenBy(c, site));
});

connectRoutes.post('/:site/connect/:id/read', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!limits.heavy.take(`connect-read:${site.id}`)) throw new HttpError(429, 'A read just started.');
  await readAgain(site, platform(c.req.param('id')));
  return c.json(await seenBy(c, site));
});

connectRoutes.delete('/:site/connect/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  await disconnect(site, platform(c.req.param('id')));
  return c.json(await seenBy(c, site));
});

addTools(({ tool, access }) => {
  tool(
    'get_connections',
    {
      title: 'Connected platforms',
      description:
        'Which platforms this site is connected to (Search Console, Google Analytics, Vercel, GitHub, Supabase, PostHog), how much history has arrived, and whether anything is wrong. visits counts what each brings: visits, clicks (gsc), releases (vercel, github), new accounts (supabase) or events (posthog).',
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const all = await connections(s);
      return {
        switched_on: all.on,
        platforms: all.platforms
          .filter((p) => p.ready)
          .map(({ id, name, state, property, from, to, visits, lastReadAt, error, note }) => ({
            id,
            name,
            state,
            property,
            history_from: from,
            history_to: to,
            visits,
            last_read: lastReadAt ? new Date(lastReadAt).toISOString() : null,
            error,
            note,
          })),
      };
    },
  );
  tool(
    'connect_platform',
    {
      title: 'Connect a platform',
      description:
        "Gives the address where the owner signs in to a platform so its data comes here. It's the platform's own sign-in, so only they can do it, and no password or key is needed here.",
      write: true,
    },
    {
      ...toolArgs.siteArg,
      platform: z
        .enum(['gsc', 'ga4', 'vercel', 'github', 'supabase', 'posthog'])
        .describe(
          'gsc is Search Console, ga4 is Google Analytics, vercel and github bring every release, supabase counts new accounts, posthog sends the events the owner picks',
        ),
    },
    async ({ site, platform: id }) => {
      const { site: s } = await access(site, 'admin');
      if (id === 'vercel') {
        if (!vercelOn())
          throw new ToolError("Vercel isn't switched on for this RankTape server yet. Nothing to do on your side.");
        return {
          owner_step:
            'Send this to the owner. They press Connect on Vercel, allow it on Vercel, and every release arrives by itself. Call get_connections after: Vercel shows as live.',
          address: connectPage(s),
        };
      }
      const p = platformById(id);
      if (p?.own) {
        if (!OWN[p.id]!.on() || !isProved(p.id))
          throw new ToolError(`${p.name} isn't switched on for this RankTape server yet. Nothing to do on your side.`);
        return {
          owner_step: `Send this to the owner. They press Connect on ${p.name} and say yes on its own page. Call get_connections after: ${p.name} shows as live.`,
          address: connectPage(s),
        };
      }
      if (p && byOurGoogle(p))
        return {
          owner_step:
            p.id === 'ga4'
              ? "Send this to the owner. They press Connect on Google Analytics and allow it on Google's own page, and their past visits arrive by themselves. Call get_connections after: Google Analytics shows as live."
              : 'Send this to the owner. They press Add to Google, allow it there, and their searches arrive by themselves. Call get_connections after: Search Console shows as live.',
          address: connectPage(s),
        };
      if (!p || !composioOn())
        throw new ToolError("Connections aren't switched on for this RankTape server yet. Nothing to do on your side.");
      return {
        owner_step: 'Send this to the owner. They sign in, and the data starts arriving by itself.',
        address: await connectLink(s.id, p.toolkit, connectBack(config.appUrl, s.domain, p.id)),
      };
    },
  );
});
