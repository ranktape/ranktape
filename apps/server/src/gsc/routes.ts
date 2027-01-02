import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '../config';
import { getSite, type Site } from '../db/app';
import { ROLE_RANK, createToken, roleIn } from '../auth/accounts';
import { siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { googleExtras, googleModes } from '../auth/routes';
import { ctx } from '../api/routes';
import { googleAuthUrl, googleEnabled, googleUser, pkcePair, serviceAccountEmail } from '../lib/google';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { integrationFor } from '../revenue/integrations';
import { composioOn } from '../connect/composio';
import { hasProof, inspectPage } from '../setup/check';
import {
  ONE_YES,
  connectByServiceAccount,
  disconnectGsc,
  googleWhy,
  gscInsights,
  listProperties,
  keepPick,
  matchProperty,
  pickProperty,
  shareKey,
  syncGsc,
} from './gsc';
import { SOON, again } from './patience';
import { orElse, tell } from '../lib/fellback';
import { bringSites, connectSearchConsole } from './bring';
import { whatIf } from './whatif';
import { whyClicks } from './whyread';
import { asked, freshAnswer } from '../api/fresh';
import { turn } from '../getfound/map';
import { analyticsToo } from '../connect/connect';

const back = (domain: string, result: string, view = 'seo', why?: string) =>
  `${config.appUrl}/?site=${encodeURIComponent(domain)}&view=${view}&connect=${encodeURIComponent(result)}${why ? `&why=${encodeURIComponent(why)}` : ''}`;

/** Google sends the person back here after they approve Search Console access. */
googleModes.set('gsc', async (c: Ctx, tokens, data) => {
  const site = getSite(String(data.siteId ?? ''));
  const p = c.get('principal');
  if (!site?.team_id) return c.redirect(`${config.appUrl}/?connect=failed`);
  const role = p?.kind === 'user' && p.user.id === data.userId ? await roleIn(site.team_id, p.user.id) : null;
  if (!role || ROLE_RANK[role] < ROLE_RANK.admin) return c.redirect(back(site.domain, 'forbidden'));
  if (!tokens.scope?.includes('webmasters')) return c.redirect(back(site.domain, 'gsc-permission'));
  if (!tokens.refresh_token) return c.redirect(back(site.domain, 'gsc-retry'));
  let props: Awaited<ReturnType<typeof listProperties>> = [];
  try {
    props = await again(() => listProperties(tokens.access_token), SOON);
  } catch (e) {
    // The person is told why in plain words (Search.tsx); the log keeps Google's own.
    tell('[gsc] listing the Search Console properties', site.domain, e);
    return c.redirect(back(site.domain, 'gsc-failed', 'seo', googleWhy(e)));
  }
  const property = keepPick(matchProperty(site.domain, props), await integrationFor(site.id, 'gsc'), props);
  const account = await googleUser(tokens.access_token)
    .then((u) => u.email)
    .catch(orElse(null, "[gsc] the Google account's address", site.domain));
  await connectSearchConsole(site, tokens, props, property, account, p!.kind === 'user' ? p!.user.id : null);
  void shareKey(site, account, tokens).catch(
    orElse(0, '[gsc] the newest key for the account’s other websites', site.domain),
  );
  // The map goes to Google now, not at its next turn.
  if (property)
    void turn(site).catch((e) => console.error('[map] after connecting', site.domain, (e as Error).message));
  if (property)
    void syncGsc(site, { days: 90 }).catch((e) => console.error('[gsc] first sync', site.domain, (e as Error).message));
  void analyticsToo([site], tokens, { account, userId: p!.kind === 'user' ? p!.user.id : null });
  return c.redirect(back(site.domain, property ? 'gsc' : 'gsc-choose', data.back === 'grow' ? 'grow' : 'seo'));
});

/**
 * "Bring my sites from Google": the one yes for Search Console, asked at sign-in or from the add-a-site
 * screen.
 */
googleExtras.set('sites', { scopes: ONE_YES, run: bringSites });

/**
 * Where a customer adds our Google address. Search Console opens on the site they used last, with a picker at
 * the top.
 */
const USERS_PAGE = 'https://search.google.com/search-console/users';

/**
 * The sign-in button when that's set up on this server; otherwise this server's Google address, when it has
 * one.
 */
const serviceEmail = () => (googleEnabled() ? null : serviceAccountEmail());

async function status(siteId: string) {
  const i = await integrationFor(siteId, 'gsc');
  const available = googleEnabled() || Boolean(serviceEmail()) || composioOn();
  if (!i)
    return {
      connected: false,
      available,
      service_email: composioOn() ? null : serviceEmail(),
      users_page: USERS_PAGE,
      one_click: composioOn(),
    };
  return {
    connected: !!i.has_secret,
    available,
    service_email: serviceEmail(),
    users_page: USERS_PAGE,
    status: i.status,
    error: i.last_error,
    property: (i.config.property as string | null) ?? null,
    properties: (i.config.properties as string[] | undefined) ?? [],
    account: i.config.account ?? null,
    lastSyncAt: i.config.lastSyncAt || null,
    syncing: !i.config.initialSyncDone && !!i.config.property,
    /**
     * no property for this site yet: RankTape can add it to Google (Get found), with this server's Google
     * sign-in
     */
    can_add: googleEnabled(),
  };
}

/** The owner added our Google address: see if Google agrees, and start importing when it does. */
async function checkConnection(site: Site) {
  const proven = async () =>
    (await inspectPage(site.domain, { fresh: true })).hasTag ||
    (site.team_id ? await hasProof(site.team_id, site.domain) : false);
  const r = await connectByServiceAccount(site, proven);
  if (r.connected)
    void syncGsc(site, { days: 90 }).catch((e) => console.error('[gsc] first sync', site.domain, (e as Error).message));
  return r;
}

export const gscRoutes = new Hono<AppEnv>();

gscRoutes.get('/:site/gsc', async (c) => {
  const x = await ctx(c);
  const s = await status(x.site.id);
  if (!s.connected) return c.json({ ...s, insights: null });
  return c.json({
    ...s,
    insights: await gscInsights(x.site, x.period, {
      page: c.req.query('page') || undefined,
      limit: Number(c.req.query('limit')) || 20,
    }),
  });
});

/** Where the clicks went: the change against the period before, split into reasons that add up to it (why.ts). */
gscRoutes.get('/:site/gsc/why', async (c) => {
  const x = await ctx(c);
  if (!(await status(x.site.id)).connected) return c.json({ available: false, why: 'none' });
  return c.json(
    await freshAnswer(
      x.site.id,
      asked(c, x.period),
      () => whyClicks(x.site, x.period, { page: c.req.query('page')?.slice(0, 2000) || undefined }),
      10 * 60_000,
    ),
  );
});

/**
 * The what-if dial for one search and page: clicks and money at each position, with ranges from the site's
 * own past moves.
 */
gscRoutes.get('/:site/gsc/whatif', async (c) => {
  const x = await ctx(c);
  const search = (c.req.query('query') ?? '').slice(0, 300);
  const page = (c.req.query('page') ?? '').slice(0, 2000);
  if (!search || !page) throw new HttpError(400, 'Say which search and page: ?query=…&page=…');
  if (!(await status(x.site.id)).connected) return c.json({ available: false, why: "Search Console isn't connected." });
  return c.json(await freshAnswer(x.site.id, asked(c), () => whatIf(x.site, search, page), 10 * 60_000));
});

/** Start Google's consent screen: one yes for reading, and for the map (ONE_YES). */
gscRoutes.get('/:site/gsc/connect', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!googleEnabled()) throw new HttpError(404, 'Google is not set up on this server (GOOGLE_CLIENT_ID).');
  const p = c.get('principal');
  if (p?.kind !== 'user') throw new HttpError(403, 'Connect Search Console from the dashboard.');
  const { verifier, challenge } = pkcePair();
  const state = await createToken('oauth_state', 10 * 60_000, {
    data: {
      mode: 'gsc',
      verifier,
      siteId: site.id,
      userId: p.user.id,
      back: c.req.query('back') === 'grow' ? 'grow' : 'seo',
    },
  });
  return c.redirect(googleAuthUrl({ state, challenge, scopes: ONE_YES, offline: true, loginHint: p.user.email }));
});

gscRoutes.post('/:site/gsc/check', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!serviceEmail()) throw new HttpError(404, "Google Search isn't switched on for this server yet.");
  if (!limits.heavy.take('gsc-check:' + site.id))
    throw new HttpError(429, 'Checked a moment ago. Try again in a few seconds.');
  try {
    return c.json(await checkConnection(site));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

gscRoutes.post('/:site/gsc/property', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = await readJson<{ property: string }>(c);
  const s = await status(site.id);
  if (!s.connected) throw new HttpError(400, 'Connect Search Console first.');
  if (!body?.property || !(s.properties ?? []).includes(body.property))
    throw new HttpError(400, 'Pick one of the properties from your Google account.');
  await pickProperty(site, body.property);
  void syncGsc(site, { days: 90 }).catch((e) => console.error('[gsc] sync', site.domain, (e as Error).message));
  return c.json(await status(site.id));
});

gscRoutes.post('/:site/gsc/sync', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!limits.heavy.take('gsc-sync:' + site.id)) throw new HttpError(429, 'A sync just ran. Try again in a minute.');
  try {
    return c.json({ ...(await syncGsc(site)), ...(await status(site.id)) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

gscRoutes.delete('/:site/gsc', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  await disconnectGsc(site.id).catch((e) => console.error('[gsc] disconnect', site.domain, (e as Error).message));
  return c.json({ ok: true });
});

// AI tool

addTools(({ tool, access }) => {
  tool(
    'connect_search_console',
    {
      web: true,
      title: 'Connect Google Search',
      description:
        'Connects Google Search Console so its searches can be joined with revenue. If the owner still has a step to do, the answer says which; once it is done, the next call finishes the connection.',
      write: true,
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const s = await status(site.id);
      if (s.connected && s.property && s.status !== 'error')
        return { connected: true, property: s.property, importing: s.syncing };
      if (!s.available)
        throw new ToolError(
          "Google Search isn't switched on for this RankTape server yet. Nothing to do on your side.",
        );
      const dashboard = `${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=seo`;
      if (!s.service_email)
        return {
          connected: false,
          owner_step: `Ask the owner to open ${dashboard} and press Connect Google Search Console. It's a Google sign-in, so only they can do it.`,
        };
      const r = await checkConnection(site);
      if (r.connected)
        return {
          connected: true,
          property: r.property,
          importing: true,
          next: "Google's data for the last 90 days is being imported. Try get_search_console in a minute.",
        };
      if (r.reason === 'prove_site')
        return {
          connected: false,
          problem: r.message,
          next: 'Install the tag first (see get_setup_status), then call this again.',
        };
      return {
        connected: false,
        owner_step: `Only the owner can do this, in about 30 seconds: open ${s.users_page}, choose ${site.domain} at the top, press Add user, and enter ${s.service_email} with Restricted permission. If the site isn't in Search Console yet, they add it there first. Then call this again.`,
        add_user: s.service_email,
        where: s.users_page,
      };
    },
  );

  tool(
    'why_clicks_changed',
    {
      title: 'Why clicks from Google changed',
      description:
        "Splits the change in clicks from Google against the period before into reasons that add up to it exactly: fewer people searching, a lower place, fewer pressing at the same place, pages Google dropped or took in, and small searches. Each has its searches with clicks, place and times shown, before and now, and what happened in the same days (a release, a Google update, Google's AI answer), which is not proof of the cause. 'real: false' means the change is within this site's usual ups and downs, so there is nothing to explain. Use it whenever the owner asks why traffic or clicks dropped or rose. Needs 7 days or more.",
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      page: z.string().max(500).optional().describe('Only this page (path or URL)'),
    },
    async (a) => {
      const { site } = await access(a.site);
      if (!(await status(site.id)).connected)
        throw new ToolError('Google Search is not connected for this site yet. Use connect_search_console.');
      const r = await whyClicks(site, toolArgs.periodOf(site, a), { page: a.page });
      if (!r.available)
        throw new ToolError(
          r.why === 'few'
            ? 'Too few clicks from Google in these days to say why they changed.'
            : r.why === 'short'
              ? 'Pick 7 days or more, with as many days of search data before them.'
              : 'No search data yet.',
        );
      return r;
    },
  );

  tool(
    'get_search_console',
    {
      web: true,
      title: 'Google search',
      description:
        "Google Search Console data joined with revenue: clicks, impressions, CTR and position vs the previous period; clicks from Google's AI answers by page (ai: part of the totals; Google gives no searches for them, so try_search is the page's best normal search, to look the answer up with), and apart from the totals its AI in photo search and Discover (ai.places); top queries; queries that earn money (estimated from landing-page revenue), each with how many customers its main page brought and how many of them paid again (top_page_customers); striking-distance keywords (positions 4-20) with the extra clicks and revenue a top-3 spot could bring; titles with low click-through; pages competing for the same query; rising and falling queries. Optional page filter.",
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      page: z.string().max(500).optional().describe('Only this page (path or URL)'),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (a) => {
      const { site } = await access(a.site);
      const s = await status(site.id);
      if (!s.connected)
        throw new ToolError('Google Search is not connected for this site yet. Use connect_search_console.');
      if (!s.property)
        throw new ToolError('Search Console is connected but no property is selected. Pick one in RankTape settings.');
      return {
        property: s.property,
        ...(await gscInsights(site, toolArgs.periodOf(site, a), { page: a.page, limit: a.limit })),
      };
    },
  );
});
