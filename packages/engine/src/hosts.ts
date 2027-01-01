import type { Fetcher } from './http';

export const FREE_HOSTS = [
  'github.io',
  'gitlab.io',
  'netlify.app',
  'vercel.app',
  'pages.dev',
  'workers.dev',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'azurewebsites.net',
  'onrender.com',
  'fly.dev',
  'up.railway.app',
  'surge.sh',
  'deno.dev',
  'glitch.me',
  'lovable.app',
  'base44.app',
  'bolt.host',
  'replit.app',
  'repl.co',
  'readthedocs.io',
  'gitbook.io',
  'mintlify.app',
  'notion.site',
  'webflow.io',
  'framer.website',
  'framer.app',
  'framer.ai',
  'carrd.co',
  'bubbleapps.io',
  'typedream.app',
  'wixsite.com',
  'weebly.com',
  'mystrikingly.com',
  'myshopify.com',
  'substack.com',
  'medium.com',
  'wordpress.com',
  'blogspot.com',
  'hashnode.dev',
  'ghost.io',
  'v0.app',
  'amplifyapp.com',
  'azurestaticapps.net',
  'run.app',
  'zeabur.app',
  'replit.dev',
  'lovableproject.com',
  'csb.app',
  'webcontainer.io',
  'ngrok-free.app',
  'trycloudflare.com',
] as const;

export const freeHostOf = (host: string): string | null =>
  FREE_HOSTS.find((h) => host.toLowerCase().endsWith(`.${h}`)) ?? null;

export function urlOf(address: string, from?: string): URL | null {
  try {
    return new URL(address, from);
  } catch {
    return null;
  }
}
const hostOf = (address: string, from?: string): string =>
  urlOf(address, from)
    ?.hostname.toLowerCase()
    .replace(/^www\./, '') ?? '';

export function ownAddress(page: string, canonical: string): string | null {
  const at = hostOf(page);
  if (!canonical || !freeHostOf(at)) return null;
  const own = hostOf(canonical, page);
  if (!own.includes('.') || own === at || freeHostOf(own) || /^[\d.]+$/.test(own)) return null;
  return own;
}

export interface OwnSite {
  host: string;
  state: 'open' | 'dead' | 'back' | 'unsure';
}

export async function ownSite(page: string, canonical: string, ask: Fetcher): Promise<OwnSite | null> {
  const host = ownAddress(page, canonical);
  if (!host) return null;
  const front = new URL('/', new URL(canonical, page)).href;
  const failed = (r: { status: number }) =>
    r.status === 0 || r.status === 404 || r.status === 410 || (r.status >= 500 && r.status !== 503);
  const open = () => ask(front, { timeoutMs: 9000, maxBytes: 200_000 });
  let res = await open();
  if (failed(res)) res = await open();
  if (failed(res))
    return { host, state: res.status === 0 && /timed out|longer than/i.test(res.error ?? '') ? 'unsure' : 'dead' };
  if (freeHostOf(hostOf(res.url))) return { host, state: 'back' };
  return { host, state: res.status < 400 ? 'open' : 'unsure' };
}
