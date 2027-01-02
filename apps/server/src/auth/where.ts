import { parseUA } from '@ranktape/shared';
import type { Context } from 'hono';
import { clientIp, readGeo } from '../lib/http';

export interface Where {
  ip: string;
  country: string;
  city: string;
  /** "Chrome on macOS" */
  device: string;
  ua: string;
}

export const NOWHERE: Where = { ip: '', country: '', city: '', device: '', ua: '' };

/** "Chrome on macOS", or '' when there's no browser to name. */
export function deviceWords(ua: string): string {
  if (!ua) return '';
  const u = parseUA(ua);
  if (u.browser === 'Other' && u.os === 'Other')
    return /bot|curl|node|bun|python|go-http/i.test(ua) ? 'A program' : 'A browser';
  return `${u.browser === 'Other' ? 'A browser' : u.browser} on ${u.os === 'Other' ? 'another system' : u.os}${u.device === 'mobile' ? ' (phone)' : u.device === 'tablet' ? ' (tablet)' : ''}`;
}

/** Where a request came from: address, place (from the front door's location headers) and browser. */
export function whereFrom(c: Context | null | undefined): Where {
  if (!c) return NOWHERE;
  const ip = clientIp(c);
  const ua = (c.req.header('user-agent') || '').slice(0, 300);
  const geo = readGeo(c.req.raw.headers, ip);
  return { ip: ip.slice(0, 64), country: geo.country, city: geo.city.slice(0, 80), device: deviceWords(ua), ua };
}
