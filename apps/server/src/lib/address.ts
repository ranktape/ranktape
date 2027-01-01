import type { Context } from 'hono';
import { config } from '../config';

export function cameTo(c: Context): string {
  const old = config.oldOrigins[0];
  if (!old || c.req.header('x-front-host')) return config.appUrl;
  const host = (c.req.header('host') ?? '').replace(/:\d+$/, '');
  return host === 'localhost' || host === '127.0.0.1' ? config.appUrl : old;
}

const FOR_MACHINES = /^\/(?:js|assets|w|cli|downloads|mcp|l|\.well-known)(?:\/|$)/;

export const askedForFile = (path: string): boolean =>
  !/^\/(share|r)\//.test(path) &&
  /\/\.[^/]|\.(json|txt|xml|ya?ml|php|env|sql|zip|gz|tar|bak|log|ini|conf|aspx?|jsp|cgi|js|css|map|md|csv)$/i.test(
    path,
  );

export function movedPage(c: Context): string | null {
  if (c.req.method !== 'GET' || c.req.header('sec-fetch-dest') !== 'document' || FOR_MACHINES.test(c.req.path))
    return null;
  const from = cameTo(c);
  if (from === config.appUrl) return null;
  const url = new URL(c.req.url);
  const to = new URL(`${config.appUrl}${url.pathname}${url.search}`);
  if (url.pathname === '/oauth/authorize' && !to.searchParams.has('resource'))
    to.searchParams.set('resource', `${from}/mcp`);
  return to.toString();
}
