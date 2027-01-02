import type { Context } from 'hono';
import { detectBot, parseUA } from '@ranktape/shared';
import { dailySalt, getSite, hostAllowed } from '../db/app';
import { chTime, linkClickBuffer } from '../db/clickhouse';
import { randomId, sha256Hex } from '../lib/crypto';
import { clientIp, readGeo, type Geo } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { onLinkClick } from '../live/live';
import { platformById } from './platforms';
import { linkByCode, type Link } from './store';

/**
 * The short-link redirect. Counts the click (people only: link previews by chat apps and social networks are
 * counted separately), picks the destination (A/B split, country/device rules), and adds a click id so the
 * visit, signups and revenue tie back to this exact click.
 */
const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f6f7f9;color:#1d2330}
div{max-width:420px;padding:28px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#5b6372;line-height:1.5}</style></head><body><div><h1>${title}</h1><p>${body}</p></div></body></html>`;

export interface Choice {
  url: string;
  variant: string;
}

/** Pick where this visitor goes: targeting rules first, then the A/B split (sticky per visitor). */
export function chooseDestination(
  link: Link,
  ctx: { country: string; os: string; device: string; visitorHash: string },
): Choice {
  for (const r of link.rules) {
    const countryOk = !r.country?.length || r.country.includes(ctx.country);
    const deviceOk =
      !r.device?.length ||
      r.device.some(
        (d) => (d === 'ios' && ctx.os === 'iOS') || (d === 'android' && ctx.os === 'Android') || d === ctx.device,
      );
    if (countryOk && deviceOk) return { url: r.url, variant: 'rule' };
  }
  const total = link.variants.reduce((a, v) => a + v.weight, 0);
  if (link.variants.length >= 2 && total > 0) {
    const bucket = parseInt(sha256Hex(link.id + '|' + ctx.visitorHash).slice(0, 8), 16) % total;
    let acc = 0;
    for (const v of link.variants) {
      acc += v.weight;
      if (bucket < acc) return { url: v.url, variant: v.id };
    }
  }
  return { url: link.url, variant: '' };
}

/** Add the click id (and the link's tags, if a variant/rule URL lacks them) on the site's own pages. */
export function decorate(dest: string, link: Link, clickId: string, ownHost: (h: string) => boolean): string {
  let u: URL;
  try {
    u = new URL(dest);
  } catch {
    return link.url;
  }
  if (!ownHost(u.hostname)) return u.toString();
  const tagged = new URL(link.url).searchParams;
  if (!u.searchParams.has('utm_source') && !u.searchParams.has('ref')) {
    for (const [k, v] of tagged) if (/^utm_|^ref$/.test(k)) u.searchParams.set(k, v);
  }
  if (clickId) u.searchParams.set('rt_c', clickId);
  return u.toString();
}

export async function handleRedirect(c: Context, code: string): Promise<Response> {
  const link = linkByCode(code);
  const site = link ? getSite(link.site_id) : undefined;
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
  if (!link || !site || link.archived_at) {
    return c.html(PAGE('Link not found', 'This link does not exist or was turned off by its owner.'), 404, headers);
  }
  if (link.expires_at && link.expires_at < Date.now()) {
    return c.html(
      PAGE('This link has expired', 'The owner set this link to stop working after a certain date.'),
      410,
      headers,
    );
  }

  const now = Date.now();
  const ua = c.req.header('user-agent') || '';
  const ip = clientIp(c);
  const geo: Geo = readGeo(c.req.raw.headers, ip);
  const bot = detectBot(ua);
  const isPreview =
    bot.isBot ||
    c.req.method === 'HEAD' ||
    c.req.header('purpose') === 'prefetch' ||
    c.req.header('sec-purpose')?.includes('prefetch');
  const parsed = parseUA(ua);
  const visitorHash = sha256Hex((await dailySalt(new Date(now))) + '|' + link.site_id + '|' + ip + '|' + ua).slice(
    0,
    16,
  );
  const choice = chooseDestination(link, { country: geo.country, os: parsed.os, device: parsed.device, visitorHash });
  const counted = !isPreview && limits.redirect.take(ip || 'unknown');
  const clickId = counted ? `${link.id}.${randomId(8)}` : '';
  const location = decorate(choice.url, link, clickId, (h) => hostAllowed(site, h));

  let referrerHost = '';
  try {
    referrerHost = new URL(c.req.header('referer') || '').hostname.replace(/^www\./, '');
  } catch {}

  if (counted || isPreview) {
    linkClickBuffer.push({
      site_id: link.site_id,
      link_id: link.id,
      ts: chTime(now),
      click_id: clickId,
      visitor_hash: isPreview ? '' : visitorHash,
      country: geo.country,
      region: geo.region,
      city: geo.city,
      lat: geo.lat,
      lon: geo.lon,
      device: parsed.device,
      browser: parsed.browser,
      os: parsed.os,
      referrer_host: referrerHost,
      bot: isPreview ? 1 : 0,
      bot_name: isPreview ? bot.name || 'Prefetch' : '',
      qr: c.req.query('qr') === '1' ? 1 : 0,
      variant: choice.variant,
    });
  }
  if (counted) {
    onLinkClick(site, {
      linkId: link.id,
      label: link.label,
      platform: platformById(link.platform)?.name ?? link.platform,
      country: geo.country,
      city: geo.city,
      lat: geo.lat,
      lon: geo.lon,
      at: now,
    });
  }
  return c.body(null, 302, { ...headers, Location: location });
}
