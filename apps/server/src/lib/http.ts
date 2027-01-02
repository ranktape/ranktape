import type { Context } from 'hono';
import { getConnInfo } from 'hono/bun';
import { coarse } from '@ranktape/shared';
import { config, type TrustProxy } from '../config';
import { tell } from './fellback';
import { placeOf } from './places';

export interface Geo {
  country: string;
  region: string;
  city: string;
  /** rounded to ~11 km; 0 when unknown */
  lat: number;
  lon: number;
  /** visitor's IANA time zone when the CDN tells us (for "it's 2 am in Tokyo") */
  tz: string;
}

export const NO_GEO: Geo = { country: '', region: '', city: '', lat: 0, lon: 0, tz: '' };

function socketIp(c: Context): string {
  try {
    return getConnInfo(c).remote.address || '';
  } catch (e) {
    // Without a server (a test calling the app directly) there is no connection to read: '' is the answer
    // then.
    if (c.env) tell('[http] reading the address a visit came from', c.req.path, e);
    return '';
  }
}

const DOOR = 'x-door-ip';

/** The visitor's IP, trusting proxy headers only from the proxy we actually run behind. */
export function clientIp(c: Context, trust: TrustProxy = config.trustProxy): string {
  const h = (k: string) => c.req.header(k)?.trim() || '';
  if (trust === 'cloudflare') return h('cf-connecting-ip') || socketIp(c);
  if (trust === 'vercel' && h(DOOR)) return h(DOOR);
  // Vercel overwrites this one on every request, and a proxy between it and us can't change it.
  if (trust === 'vercel')
    return (
      h('x-vercel-forwarded-for').split(',')[0]!.trim() ||
      h('x-real-ip') ||
      h('x-forwarded-for').split(',')[0]!.trim() ||
      socketIp(c)
    );
  if (trust === 'door') return h(DOOR) || socketIp(c);
  // A list of addresses grows at its end: the last one is what the proxy saw, and the first is only what the
  // visitor says.
  if (trust === 'proxy') return h('x-real-ip') || h('x-forwarded-for').split(',').at(-1)!.trim() || socketIp(c);
  // Railway's edge sets this one itself.
  if (trust === 'railway') return h('x-real-ip') || socketIp(c);
  if (trust === 'any')
    return h('cf-connecting-ip') || h('x-forwarded-for').split(',')[0]!.trim() || h('x-real-ip') || socketIp(c);
  return socketIp(c);
}

function num(v: string | undefined | null): number {
  const n = Number(v);
  return v && isFinite(n) ? n : 0;
}

function decode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export function readGeo(headers: Headers, ip = '', trust: TrustProxy = config.trustProxy): Geo {
  const h = (k: string) => headers.get(k)?.trim() || '';
  let g: Geo = { ...NO_GEO };
  const useCf = trust === 'cloudflare' || trust === 'any';
  const useVercel = (trust === 'vercel' && !h(DOOR)) || trust === 'any';
  if (useCf && h('cf-ipcountry')) {
    g = {
      country: h('cf-ipcountry'),
      region: h('cf-region'),
      city: h('cf-ipcity'),
      lat: num(h('cf-iplatitude')),
      lon: num(h('cf-iplongitude')),
      tz: h('cf-timezone'),
    };
  } else if (useVercel && h('x-vercel-ip-country')) {
    // Vercel gives a region as a code ("MH"). Our list has its name, the one a visit straight to us gets, so
    // one region never stands in a report twice.
    const ours = placeOf(ip);
    g = {
      country: h('x-vercel-ip-country'),
      region: (ours?.country === h('x-vercel-ip-country') && ours.region) || h('x-vercel-ip-country-region'),
      city: decode(h('x-vercel-ip-city')),
      lat: num(h('x-vercel-ip-latitude')),
      lon: num(h('x-vercel-ip-longitude')),
      tz: h('x-vercel-ip-timezone'),
    };
  } else if (config.devGeo && trust === 'any' && isLoopback(ip)) {
    // Local development: put localhost visitors somewhere on the globe.
    const [country = '', region = '', city = '', lat = '0', lon = '0'] = config.devGeo.split(',');
    g = { country, region, city, lat: num(lat), lon: num(lon), tz: '' };
  } else {
    const p = placeOf(ip);
    if (p) g = { ...p, tz: '' };
  }
  const country = g.country.toUpperCase();
  return {
    country: /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : '',
    region: g.region.slice(0, 80),
    city: g.city.slice(0, 80),
    lat: coarse(g.lat),
    lon: coarse(g.lon),
    tz: /^[A-Za-z_]+\/[A-Za-z_\/+-]+$/.test(g.tz) ? g.tz : '',
  };
}

function isLoopback(ip: string): boolean {
  return ip === '' || ip === '::1' || ip.startsWith('127.') || ip === '::ffff:127.0.0.1' || ip === 'localhost';
}

/** Read a JSON body with a size cap. Returns null for bad JSON. */
export async function readJson<T = Record<string, unknown>>(c: Context, maxBytes = 64_000): Promise<T | null> {
  const text = await c.req.text();
  if (text.length > maxBytes) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? (v as T) : null;
  } catch {
    return null;
  }
}

/** Error that becomes a clean JSON response: { error } with an HTTP status. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const bad = (msg: string, code?: string) => new HttpError(400, msg, code);
/** Simple glob for paths: "/blog/*" matches "/blog/a"; "**" matches across slashes. */
export function globToRegex(glob: string): string {
  const esc = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '.');
  return `^${esc}$`;
}
