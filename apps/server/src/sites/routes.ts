import { TAG_FILE } from '@ranktape/shared/src/install-guides';
import { Hono } from 'hono';
import { shareChoices } from '../auth/guest';
import { config } from '../config';
import { deleteSite, sitesForTeams, updateSite, type Site } from '../db/app';
import { EVENTS, query } from '../db/clickhouse';
import { teamsForUser } from '../auth/accounts';
import { callerTeamIds, personOnly, principal, roleForTeam, siteAccess, type AppEnv } from '../auth/middleware';
import { randomToken } from '../lib/crypto';
import { HttpError, readJson } from '../lib/http';
import { stats as liveStats } from '../live/live';
import { listAlerts } from '../alerts/alerts';
import { foundOn } from '../analytics/found';
import { listGoals } from '../analytics/goals';
import { listLinks } from '../links/store';
import { listIntegrations } from '../revenue/integrations';
import { providerById } from '../revenue/providers';
import { widgetSettings } from '../widget/widget';
import { listApiKeys } from '../auth/accounts';
import { listGrants } from '../auth/oauth-store';
import { activeProxy, proxyTag } from '../proxy/proxy';
import { partsOf } from '@ranktape/shared/src/sift';
import { siftAll } from '../gsc/sift';
import { siftOf } from '../gsc/sift-routes';
import { glanceOf } from './glance';
import { endAiAccessIfNoSites, purgeAnalytics, purgeAppData } from './purge';
import { cleanSettings } from './settings';
import { addSiteFor, setupStatus } from '../setup/routes';
import { firstVisitAt } from '../api/stats';
import { orElse } from '../lib/fellback';
import { indiaNotice, noticeHtml, noticeText } from '../legal/notice';

export function siteView(site: Site, role: string | null) {
  return {
    id: site.id,
    domain: site.domain,
    name: site.name,
    timezone: site.timezone,
    currency: site.currency,
    team_id: site.team_id,
    role,
    created_at: site.created_at,
    public_key: site.public_key,
    settings: role === 'owner' || role === 'admin' ? site.settings : undefined,
    share_url:
      role === 'owner' || role === 'admin'
        ? site.share_token
          ? `${config.appUrl}/share/${site.id}?share=${site.share_token}`
          : null
        : undefined,
    online: liveStats(site.id).online,
    shared: { link: Boolean(site.share_token), public: Boolean(site.settings.public), ...shareChoices(site) },
  };
}

export async function snippet(site: Site, attribution = false): Promise<string> {
  const own = await activeProxy(site.id);
  if (own) return proxyTag(site, own, attribution);
  return `<script defer src="${config.appUrl}${TAG_FILE}" data-site="${site.domain}"${attribution ? ' data-attribution="true"' : ''}></script>`;
}

export const siteRoutes = new Hono<AppEnv>();

siteRoutes.get('/', async (c) => {
  const p = principal(c);
  const teamIds = await callerTeamIds(p, teamsForUser);
  let sites = sitesForTeams(teamIds);
  if (p.kind === 'key' && p.key.site_id) sites = sites.filter((s) => s.id === p.key.site_id);
  return c.json(
    await Promise.all(sites.map(async (s) => siteView(s, s.team_id ? await roleForTeam(p, s.team_id) : null))),
  );
});

siteRoutes.get('/glance', async (c) => {
  const p = principal(c);
  let sites = sitesForTeams(await callerTeamIds(p, teamsForUser));
  if (p.kind === 'key' && p.key.site_id) sites = sites.filter((s) => s.id === p.key.site_id);
  return c.json(await glanceOf(sites));
});

siteRoutes.get('/sift', async (c) => {
  const p = principal(c);
  let sites = sitesForTeams(await callerTeamIds(p, teamsForUser));
  if (p.kind === 'key' && p.key.site_id) sites = sites.filter((s) => s.id === p.key.site_id);
  const s = siftOf(c);
  if (s.country || s.device)
    throw new HttpError(400, 'A country or a device is asked of Google for one website at a time.');
  return c.json({ sift: s, parts: partsOf(s), ...(await siftAll(sites, s)) });
});

siteRoutes.post('/', async (c) => {
  const p = principal(c);
  const body = await readJson<{ domain: string; name?: string; timezone?: string; currency?: string; teamId?: string }>(
    c,
  );
  if (!body?.domain) throw new HttpError(400, 'Enter your website address, like example.com');
  const site = await addSiteFor(p, body);
  return c.json(
    { site: siteView(site, site.team_id ? await roleForTeam(p, site.team_id) : null), snippet: await snippet(site) },
    201,
  );
});

siteRoutes.get('/:site', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({
    site: siteView(site, role),
    snippet: await snippet(site),
    snippetAttribution: await snippet(site, true),
  });
});

siteRoutes.get('/:site/notice', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const owner = (c.req.query('owner') ?? '').trim().slice(0, 80) || site.name || site.domain;
  const contact = (c.req.query('contact') ?? '').trim().slice(0, 120) || '[your email for privacy questions]';
  const payments = (await listIntegrations(site.id)).some((i) => providerById(i.provider));
  const date = new Date().toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const posthog = Boolean(site.settings.posthog);
  const n = indiaNotice({
    site: site.domain,
    owner,
    contact,
    recordings: Boolean(site.settings.rec?.on),
    privatePages: (site.settings.privatePaths ?? []).length > 0,
    payments,
    posthog,
    hobby: false,
    date,
  });
  return c.json({
    notice: n,
    text: noticeText(n),
    html: noticeHtml(n),
    facts: {
      recordings: Boolean(site.settings.rec?.on),
      privatePages: (site.settings.privatePaths ?? []).length > 0,
      payments,
    },
  });
});

siteRoutes.patch('/:site', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = (await readJson<Record<string, unknown>>(c)) ?? {};
  const patch: Parameters<typeof updateSite>[1] = {};
  if (typeof body.name === 'string') patch.name = body.name;
  if (typeof body.timezone === 'string') patch.timezone = body.timezone;
  if (typeof body.currency === 'string') patch.currency = body.currency;
  if (body.settings && typeof body.settings === 'object') {
    const asked = body.settings as Record<string, unknown>;
    if ('public' in asked || 'share' in asked) personOnly(c, 'change who can see this website');
    patch.settings = cleanSettings(asked, site.settings);
  }
  try {
    return c.json({ site: siteView(await updateSite(site.id, patch), role) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

siteRoutes.post('/:site/share', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'admin');
  personOnly(c, 'make a link that shares this website');
  return c.json({ site: siteView(await updateSite(site.id, { share_token: randomToken(18) }), role) });
});
siteRoutes.delete('/:site/share', async (c) => {
  const { site, role } = await siteAccess(c, c.req.param('site'), 'admin');
  return c.json({ site: siteView(await updateSite(site.id, { share_token: null }), role) });
});

siteRoutes.get('/:site/install', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const s = await setupStatus(site);
  return c.json({
    receiving: s.tracking.receiving,
    eventsLast24h: s.tracking.events_24h,
    lastEventAt: s.tracking.last_event_at,
    page: { reachable: s.page?.online ?? false, hasScript: s.page?.has_tag ?? false },
    snippet: s.tag,
    tip: s.tracking.receiving
      ? 'Data is arriving. You are all set.'
      : s.tracking.ever
        ? 'It is installed, there were just no visits in the last day.'
        : s.page?.has_tag
          ? 'The script is on your page but no visits arrived yet. Open your site in a new tab (ad blockers can hide your own visits).'
          : 'Paste the snippet into the <head> of every page, then open your site.',
  });
});

siteRoutes.get('/:site/checklist', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const team = site.team_id;
  const [[row], integrations, goals, alerts, grants, keys, found] = await Promise.all([
    query<{ pv: number; rev: number }>(
      `SELECT countIf(type = 'pageview') AS pv, countIf(type = 'revenue') AS rev FROM ${EVENTS}
     WHERE site_id = {site:String} AND ts > now() - INTERVAL 30 DAY`,
      { site: site.id },
    ).catch(orElse([{ pv: 0, rev: 0 }], '[sites] the visits for the setup checklist', site.domain)),
    listIntegrations(site.id),
    listGoals(site.id),
    listAlerts(site.id),
    team ? listGrants(team) : [],
    team ? listApiKeys(team) : [],
    foundOn(site.id),
  ]);
  return c.json({
    found: found.map((f) => ({ name: f.name, path: f.path, at: f.at })),
    tracking: (row?.pv ?? 0) > 0 || liveStats(site.id).online > 0 || Boolean(await firstVisitAt(site)),
    payments:
      integrations.some((i) => providerById(i.provider) && (i.status === 'ok' || i.has_secret)) || (row?.rev ?? 0) > 0,
    paid: (row?.rev ?? 0) > 0,
    goals: goals.length > 0,
    links: listLinks(site.id).length > 0,
    search: integrations.some((i) => i.provider === 'gsc' && i.has_secret),
    alerts: alerts.some((a) => a.enabled),
    ai: grants.length > 0 || keys.length > 0,
    widget: widgetSettings(site).enabled,
    pageviews30d: row?.pv ?? 0,
  });
});

siteRoutes.delete('/:site', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  personOnly(c, 'delete a website');
  const body = await readJson<{ confirm: string }>(c);
  if ((body?.confirm || '').trim().toLowerCase() !== site.domain)
    throw new HttpError(400, `Type ${site.domain} to confirm.`);
  await deleteSite(site.id);
  await purgeAppData(site.id);
  const aiEnded = site.team_id ? await endAiAccessIfNoSites(site.team_id) : 0;
  void purgeAnalytics(site.id).catch((e) =>
    console.error('[sites] analytics purge failed', site.domain, (e as Error).message),
  );
  return c.json({ ok: true, aiEnded });
});
