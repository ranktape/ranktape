import { Hono, type Context } from 'hono';
import { config } from '../config';
import { getSite, getSiteByPublicKey, hostAllowed, rotatePublicKey, updateSite, type Site } from '../db/app';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { cameTo } from '../lib/address';
import { clientIp, HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { stats } from '../live/live';
import { earthData, earthSnippets } from './earth';
import { performanceForAll } from '../analytics/performance';
import {
  badgeSvg,
  cleanWidgetSettings,
  dpBadge,
  extrasFor,
  widgetData,
  widgetSettings,
  type WidgetPatch,
} from './widget';

const PUBLIC = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=10, s-maxage=10' };
/**
 * Never kept: one person's limit must not reach everyone else, and "nothing to show yet" changes within
 * seconds.
 */
const FRESH = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
/** A minute at most between switching something on and the site showing it. */
export const EXTRAS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=30, s-maxage=30',
};

/** Public endpoints, called from customers' websites (no login). */
export const widgetPublic = new Hono();

/**
 * When a page of the site itself last showed each one, so the dashboard can say "On clipfen.com, 10 s ago"
 * instead of hoping. Only the site's own addresses count, so nobody else can make it say that.
 */
const seen = new Map<string, { at: number; host: string }>();
function noteSeen(c: Context, site: Site, what: 'earth' | 'live') {
  let host = '';
  try {
    host = new URL(c.req.header('origin') || c.req.header('referer') || '').hostname;
  } catch {
    return;
  }
  if (host && hostAllowed(site, host))
    seen.set(`${site.id}|${what}`, { at: Date.now(), host: host.replace(/^www\./, '') });
}
export const seenOn = (siteId: string, what: 'earth' | 'live') => seen.get(`${siteId}|${what}`) ?? null;

widgetPublic.get('/w/:key/live.json', async (c) => {
  if (!limits.widget.take(clientIp(c))) return c.json({ enabled: false, error: 'rate_limited' }, 429, FRESH);
  const site = getSiteByPublicKey(c.req.param('key'));
  if (!site) return c.json({ enabled: false }, 404, PUBLIC);
  noteSeen(c, site, 'live');
  return c.json(await widgetData(site, c.req.query('p') || '/'), 200, PUBLIC);
});

/** What RankTape Earth draws on a customer's website: real numbers only, and it says so when it's turned off. */
widgetPublic.get('/w/:key/earth.json', async (c) => {
  if (!limits.widget.take(clientIp(c))) return c.json({ enabled: false, error: 'rate_limited' }, 429, FRESH);
  const site = getSiteByPublicKey(c.req.param('key'));
  if (!site) return c.json({ enabled: false }, 404, PUBLIC);
  noteSeen(c, site, 'earth');
  const d = await earthData(site, { path: c.req.query('p') });
  return c.json(d, 200, 'show' in d && d.show === false ? FRESH : PUBLIC);
});

/** For the tracker already on the site: what to load besides itself (see extrasFor). */
widgetPublic.get('/w/site/:domain/extras.json', (c) => {
  const site = getSite(c.req.param('domain'));
  return c.json(site ? extrasFor(site, cameTo(c)) : {}, 200, EXTRAS_HEADERS);
});

widgetPublic.get('/w/:key/badge.svg', (c) => {
  const site = getSiteByPublicKey(c.req.param('key'));
  if (!site || !widgetSettings(site).enabled)
    return c.body(badgeSvg(0, 'offline'), 404, { 'Content-Type': 'image/svg+xml' });
  const label = (c.req.query('label') || 'online now').replace(/[^\w .-]/g, '').slice(0, 24) || 'online now';
  return c.body(badgeSvg(stats(site.id).online, label), 200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': 'public, max-age=30',
    'Access-Control-Allow-Origin': '*',
  });
});

/** An owner's Domain Performance, for a README or the foot of a website. Only once they switched it on. */
widgetPublic.get('/w/:key/dp.svg', async (c) => {
  const site = getSiteByPublicKey(c.req.param('key'));
  if (!site || !widgetSettings(site).dp)
    return c.body(dpBadge(null), 404, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
  const p = await performanceForAll(site);
  if (!p)
    return c.body(dpBadge(null), 503, {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
  return c.body(dpBadge(p), 200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    'Access-Control-Allow-Origin': '*',
  });
});

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const DP_MEANS = 'three points more is twice as many people.';
/** Public "Verified by RankTape" page: proof the widget's number is real. */
widgetPublic.get('/verified/:domain', async (c) => {
  const site = getSite(c.req.param('domain'));
  const w = site ? widgetSettings(site) : null;
  const enabled = site && w && (w.enabled || w.earth.enabled || w.dp || site.settings.public);
  if (!site || !enabled)
    return c.html(
      '<!doctype html><title>Not found</title><p style="font-family:sans-serif;padding:40px">This site does not show verified live numbers.</p>',
      404,
    );
  const s = stats(site.id);
  const dp = w.dp ? await performanceForAll(site) : null;
  const live = w.enabled || w.earth.enabled || site.settings.public;
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(site.name)}: ${live ? 'live visitors' : 'Domain Performance'}, verified by RankTape</title><meta name="robots" content="noindex">
<style>body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Inter,sans-serif;background:#f8fafc;color:#0f172a}main{max-width:560px;margin:0 auto;padding:56px 22px}
.big{font-size:64px;font-weight:800;letter-spacing:-2px;display:flex;align-items:center;gap:14px}.dot{width:16px;height:16px;border-radius:50%;background:#16a34a;box-shadow:0 0 0 6px #dcfce7}
p{line-height:1.6;color:#475569}h1{font-size:20px;margin:0 0 6px}.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:22px 24px;margin:22px 0}
li{margin:6px 0;color:#475569}a{color:#2a78d6}.by{font-size:14px;text-align:center}.by a{color:inherit;text-decoration:none}.by a:hover{text-decoration:underline}@media (prefers-color-scheme:dark){body{background:#0b1220;color:#e2e8f0}.card{background:#0f172a;border-color:#1e293b}p,li{color:#94a3b8}.dot{box-shadow:0 0 0 6px #14532d}}</style></head>
<body><main><h1>${esc(site.name)}</h1><p>${esc(site.domain)}</p>
${dp ? `<div class="card"><div class="big">${dp.dp.toFixed(1)}</div><p>Domain Performance: ${dp.people.toLocaleString('en-US')} ${dp.people === 1 ? 'person' : 'people'} came by themselves in the last 28 days. People from ads are left out. 10 people are 10, 100 are 20, 1,000 are 30: ${DP_MEANS}</p></div>\n` : ''}${live ? `<div class="card"><div class="big"><span class="dot"></span><span id="n">${s.online.toLocaleString('en-US')}</span></div><p>people on this website right now (updates live)</p></div>\n` : ''}<div class="card"><h1>How this number is counted</h1><ul>
<li>${live ? 'RankTape counts people who have the website open and were active in the last 5 minutes.' : 'RankTape counts everybody who opened a page, once.'} Bots are excluded.</li>
<li>The website owner cannot type in or change this number. It comes straight from RankTape's live data.</li>
<li>No one is identified: no names, no cookies needed for this count.</li></ul>
<p>Analytics by <a href="${config.appUrl}" rel="noopener">RankTape</a>. <a href="${config.appUrl}/?signup=1" rel="noopener">Put a live Earth on your own website</a>.</p></div>
<p class="by"><a href="/privacy" rel="noopener">Privacy</a></p></main>
${live ? `<script>setInterval(()=>fetch('/w/${site.public_key}/${w!.earth.enabled ? 'earth' : 'live'}.json?p=/').then(r=>r.json()).then(d=>{if(d&&typeof d.online==='number'&&${w!.earth.enabled || w!.scope === 'site'})document.getElementById('n').textContent=d.online.toLocaleString('en-US')}).catch(()=>{}),15000)</script>` : ''}
</body></html>`);
});

/** Dashboard: widget settings for a site. */
export const widgetRoutes = new Hono<AppEnv>();

widgetRoutes.get('/:site/widget', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({
    settings: widgetSettings(site),
    publicKey: site.public_key,
    snippet: `<script defer src="${config.appUrl}/js/live.js" data-key="${site.public_key}"></script>`,
    badge: `${config.appUrl}/w/${site.public_key}/badge.svg`,
    verified: `${config.appUrl}/verified/${encodeURIComponent(site.domain)}`,
    earth: earthSnippets(site),
  });
});

/** Whether the site's own pages are really showing the Earth and the live bubble, and when one last did. */
widgetRoutes.get('/:site/widget/seen', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ earth: seenOn(site.id, 'earth'), live: seenOn(site.id, 'live'), now: Date.now() });
});

/** The same numbers the website card shows, for the preview in the dashboard (works before it's turned on). */
widgetRoutes.get('/:site/widget/earth', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json(await earthData(site, { preview: true, range: c.req.query('range') }));
});

widgetRoutes.put('/:site/widget', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = await readJson<WidgetPatch>(c);
  let patch: WidgetPatch;
  try {
    patch = cleanWidgetSettings(body ?? {});
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const current = widgetSettings(site);
  const next = await updateSite(site.id, {
    settings: { ...site.settings, widget: { ...current, ...patch, earth: { ...current.earth, ...patch.earth } } },
  });
  return c.json({ settings: widgetSettings(next) });
});

widgetRoutes.post('/:site/widget/rotate-key', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const next = await rotatePublicKey(site.id);
  return c.json({
    publicKey: next.public_key,
    snippet: `<script defer src="${config.appUrl}/js/live.js" data-key="${next.public_key}"></script>`,
  });
});
