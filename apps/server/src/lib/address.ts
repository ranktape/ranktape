import type { Context } from 'hono';
import { config } from '../config';

/**
 * Two addresses, one app. We moved to config.appUrl, and the address before it (OLD_APP_URLS) still forwards
 * here: tags on people's websites, AI apps and saved commands use it, and none of them can be changed by us.
 *
 * Who came through which: our front sends the public address it was opened at. The front of the old address
 * was put up before that and can't be changed, so a request without it came through there.
 */
export function cameTo(c: Context): string {
  const old = config.oldOrigins[0];
  if (!old || c.req.header('x-front-host')) return config.appUrl;
  // Straight to this server from the server itself: neither front.
  const host = (c.req.header('host') ?? '').replace(/:\d+$/, '');
  return host === 'localhost' || host === '127.0.0.1' ? config.appUrl : old;
}

/** What other computers call by its address: files, tags, public numbers, short links, commands and AI apps. */
const FOR_MACHINES = /^\/(?:js|assets|w|cli|downloads|mcp|l|\.well-known)(?:\/|$)/;

/** An address that names a file and not a page of the app. A share's or a report's own name may hold a dot. */
export const askedForFile = (path: string): boolean =>
  !/^\/(share|r)\//.test(path) &&
  /\/\.[^/]|\.(json|txt|xml|ya?ml|php|env|sql|zip|gz|tar|bak|log|ini|conf|aspx?|jsp|cgi|js|css|map|md|csv)$/i.test(
    path,
  );

/**
 * Where to send a person who opened a page on the old address: the same page on the new one. null: answer it
 * here. Only a page opened in a browser moves (sec-fetch-dest says so); everything a program asks for stays.
 */
export function movedPage(c: Context): string | null {
  if (c.req.method !== 'GET' || c.req.header('sec-fetch-dest') !== 'document' || FOR_MACHINES.test(c.req.path))
    return null;
  const from = cameTo(c);
  if (from === config.appUrl) return null;
  const url = new URL(c.req.url);
  const to = new URL(`${config.appUrl}${url.pathname}${url.search}`);
  // An AI app that started at the old address checks that the answer names that address, so the sign-in page
  // is told.
  if (url.pathname === '/oauth/authorize' && !to.searchParams.has('resource'))
    to.searchParams.set('resource', `${from}/mcp`);
  return to.toString();
}
