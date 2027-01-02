import { hostAllowed, type Site } from '../db/app';
import { randomToken } from '../lib/crypto';
import { safeFetch } from '../growth/safe-fetch';
import { siteBase } from '../links/routes';
import { orElse } from '../lib/fellback';
import { cleanPath } from './watch';

/**
 * Showing the customer's real page inside the dashboard.
 *
 * Best case the real page opens in a frame, and our script (already on their site) draws the clicks. Some
 * sites forbid frames, so we fall back to a copy of the public page with everything that could run taken out.
 * It is served inside a sandbox, under a policy that allows only our drawing script.
 */

interface PageProbe {
  url: string;
  status: number;
  /** the site allows being shown in a frame */
  frameable: boolean;
  /** words of readable text without running any script (few words = the page is built in the browser) */
  words: number;
  error?: string;
}

function allowsFraming(headers: Headers): boolean {
  const xfo = (headers.get('x-frame-options') || '').toLowerCase();
  if (xfo.includes('deny') || xfo.includes('sameorigin')) return false;
  const csp = (headers.get('content-security-policy') || '').toLowerCase();
  const fa = /frame-ancestors([^;]*)/.exec(csp);
  if (fa && !/(^|\s)\*(\s|$)/.test(fa[1]!) && !/(^|\s)https:(\s|$)/.test(fa[1]!)) return false;
  return true;
}

/**
 * The address of a path on the customer's site. Only their own site, whatever is asked: browsers read "\" as
 * "/" and drop tabs and line breaks, so "/\x.com" passes the "//" check yet names another website. Then it's
 * the home page.
 */
export function pageUrl(site: Site, path: string): string {
  const base = new URL(siteBase(site));
  const u = new URL(cleanPath(path), base);
  return (u.origin === base.origin ? u : base).toString();
}

/** Going back and forth between pages shouldn't hit the customer's site each time. */
const FETCHED_MS = 60_000;
const fetched = new Map<string, { at: number; res: ReturnType<typeof safeFetch> }>();

function fetchPage(url: string): ReturnType<typeof safeFetch> {
  const now = Date.now();
  const hit = fetched.get(url);
  if (hit && now - hit.at < FETCHED_MS) return hit.res;
  if (fetched.size >= 100) for (const [k, v] of fetched) if (now - v.at >= FETCHED_MS) fetched.delete(k);
  if (fetched.size >= 100) fetched.clear();
  const res = safeFetch(url, { maxBytes: 3_000_000, timeoutMs: 8000 });
  fetched.set(url, { at: now, res });
  res.catch(() => fetched.delete(url));
  return res;
}

export async function probePage(site: Site, path: string): Promise<PageProbe> {
  const url = pageUrl(site, path);
  try {
    const res = await fetchPage(url);
    return {
      url: res.url,
      status: res.status,
      frameable: allowsFraming(res.headers),
      words: await countWords(res.text),
    };
  } catch (e) {
    return { url, status: 0, frameable: true, words: 0, error: (e as Error).message };
  }
}

async function countWords(html: string): Promise<number> {
  let text = '';
  let skip = 0;
  await new HTMLRewriter()
    .on('script,style,noscript,template', {
      element: (e) => {
        skip++;
        e.onEndTag(() => void skip--);
      },
    })
    .on('body', {
      text: (t) => {
        if (!skip) text += t.text + ' ';
      },
    })
    .transform(new Response(html))
    .text();
  return text.split(/\s+/).filter(Boolean).length;
}

const LIVE_DROP =
  'iframe,frame,frameset,object,embed,applet,base,portal,meta[http-equiv],link[rel=dns-prefetch],link[rel=prefetch],link[rel=manifest]';
const DROP =
  'script,noscript,iframe,frame,frameset,object,embed,applet,base,template,portal,meta[http-equiv],link[rel=preload],link[rel=modulepreload],link[rel=prefetch],link[rel=dns-prefetch],link[rel=manifest],link[rel=serviceworker]';

interface PageCopy {
  html: string;
  nonce: string;
  csp: string;
}

/**
 * Public script hosts a page may load from when it runs in the sandbox. Everything else (analytics, ads,
 * chat) stays out.
 */
const SCRIPT_CDNS = [
  'https://cdn.jsdelivr.net',
  'https://cdnjs.cloudflare.com',
  'https://unpkg.com',
  'https://ajax.googleapis.com',
  'https://code.jquery.com',
  'https://cdn.shopify.com',
  'https://cdn.tailwindcss.com',
  'https://esm.sh',
];

/** What a page needs to run in a sandbox, where it has no storage, no cookies and no address of its own. */
const liveShim = (path: string) => `(function(){
function mem(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(x){}}});
try{document.cookie}catch(e){try{Object.defineProperty(document,'cookie',{get:function(){return''},set:function(){},configurable:true})}catch(x){}}
try{history.replaceState(null,'',location.origin+${JSON.stringify(path)})}catch(e){}
['pushState','replaceState'].forEach(function(m){var o=history[m];history[m]=function(){try{return o.apply(history,arguments)}catch(e){}}});
try{navigator.sendBeacon=function(){return true}}catch(e){}
})();`;

function scriptAllowed(src: URL, site: Site): boolean {
  if (/\/js\/rt\.js$|\/(?:tape|s)\.js$/.test(src.pathname)) return false;
  return hostAllowed(site, src.hostname) || SCRIPT_CDNS.includes(src.origin);
}

/**
 * Turns the customer's page into something safe to show under our address. live: the page runs its own
 * scripts inside a sandbox, so images, animations and menus work like the real thing.
 *        Scripts come only from the site itself and a few public libraries, so analytics and ads never fire.
 * copy: nothing runs except our drawing script (the fallback when a page doesn't work in the sandbox). Either
 * way the response itself says "sandbox", so the page has no origin of its own: no access to our cookies or
 * API, no storage, no popups, no forms, no leaving the frame.
 */
export async function rewritePage(
  input: string,
  finalUrl: string,
  site: Site,
  path: string,
  viewToken: string,
  api: string,
  live: boolean,
  sprites: Map<string, string> = new Map(),
): Promise<PageCopy> {
  const appOrigin = new URL(api).origin;
  const pageOrigin = new URL(finalUrl).origin;
  const nonce = randomToken(12);
  const overlay = `<script${live ? '' : ` nonce="${nonce}"`} src="${appOrigin}/js/view.js" data-copy="1" data-api="${api}" data-token="${viewToken}" data-path="${path.replace(/"/g, '%22')}" data-host="${new URL(finalUrl).host}"></script>`;
  const head = `<base href="${finalUrl.replace(/"/g, '%22')}"><meta name="robots" content="noindex">${live ? `<script>${liveShim(path)}</script>` : ''}`;
  let baseAdded = false;
  const rewriter = new HTMLRewriter().on('head', {
    element: (el) => {
      if (baseAdded) return;
      baseAdded = true;
      el.prepend(head, { html: true });
    },
  });
  if (live) {
    rewriter
      .on(LIVE_DROP, { element: (e) => void e.remove() })
      .on('script[src]', {
        element: (e) => {
          let src: URL | null = null;
          try {
            src = new URL(e.getAttribute('src') ?? '', finalUrl);
          } catch {
            src = null;
          }
          if (!src || src.protocol !== 'https:' || !scriptAllowed(src, site)) e.remove();
        },
      })
      .on('*', {
        element: (e) => {
          // The address changed, so these checks would fail on files that are fine.
          e.removeAttribute('integrity');
          e.removeAttribute('crossorigin');
        },
      });
  } else {
    rewriter.on(DROP, { element: (e) => void e.remove() }).on('*', {
      element: (e) => {
        const remove: string[] = [];
        for (const [name, value] of e.attributes) {
          if (
            /^on/i.test(name) ||
            (/^(href|src|action|formaction|xlink:href)$/i.test(name) &&
              /^\s*(javascript|data:text\/html)/i.test(value)) ||
            name === 'srcdoc' ||
            name === 'integrity'
          )
            remove.push(name);
        }
        for (const n of remove) e.removeAttribute(n);
      },
    });
  }
  // Browsers won't use an icon file from another address, so the icons travel inside the page.
  rewriter.on('use', {
    element: (e) => {
      const attr = e.getAttribute('href') !== null ? 'href' : 'xlink:href';
      const [file, id] = (e.getAttribute(attr) ?? '').split('#');
      if (!file || !id) return;
      try {
        if (sprites.has(new URL(file, finalUrl).href)) e.setAttribute(attr, `#${id}`);
      } catch {}
    },
  });
  const icons = sprites.size
    ? `<div aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${[...sprites.values()].join('')}</div>`
    : '';
  const html = await rewriter
    .on('body', {
      element: (e) => {
        if (icons) e.prepend(icons, { html: true });
        e.append(overlay, { html: true });
      },
    })
    .transform(new Response(input))
    .text();
  const clicks = `${appOrigin}/api/view/`;
  const root = site.domain.replace(/^www\./, '');
  const csp = [
    "default-src 'none'",
    live
      ? [
          "script-src 'unsafe-inline' 'unsafe-eval'",
          pageOrigin,
          `https://${root}`,
          `https://*.${root}`,
          ...SCRIPT_CDNS,
          `${appOrigin}/js/view.js`,
        ].join(' ')
      : `script-src 'nonce-${nonce}'`,
    "style-src * 'unsafe-inline' data:",
    'img-src * data: blob:',
    'font-src * data:',
    'media-src * blob:',
    live ? `connect-src ${pageOrigin} ${clicks}` : `connect-src ${clicks}`,
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    'base-uri *',
    'sandbox allow-scripts',
  ].join('; ');
  return { html: baseAdded ? html : `<head>${head}</head>${html}`, nonce, csp };
}

/** The icon files the page points at (<use href="/icons.svg#x">), from the site itself and of a sensible size. */
async function iconFiles(html: string, finalUrl: string, site: Site): Promise<Map<string, string>> {
  const wanted = new Set<string>();
  for (const m of html.matchAll(/<use\b[^>]*?href=["']([^"'#]+)#[^"']+["']/gi)) {
    try {
      const u = new URL(m[1]!, finalUrl);
      if (u.pathname.endsWith('.svg') && hostAllowed(site, u.hostname)) wanted.add(u.href);
    } catch {}
  }
  const out = new Map<string, string>();
  await Promise.all(
    [...wanted].slice(0, 3).map(async (href) => {
      const r = await safeFetch(href, { maxBytes: 500_000, timeoutMs: 4000 }).catch(
        orElse(null, '[watch] fetching a picture of the page', href),
      );
      if (r && r.status === 200 && !r.truncated && r.text.includes('<svg'))
        out.set(href, r.text.replace(/<\?xml[^>]*\?>|<!doctype[^>]*>/gi, ''));
    }),
  );
  return out;
}

/** The customer's public page, ready to show. */
export async function pageCopy(
  site: Site,
  path: string,
  viewToken: string,
  api: string,
  live = false,
): Promise<PageCopy> {
  const url = pageUrl(site, path);
  const res = await fetchPage(url);
  const finalHost = new URL(res.url).hostname;
  // A redirect to some other website is not this customer's page.
  if (!hostAllowed(site, finalHost) && !site.domain.endsWith('.local'))
    throw new Error('This page redirects to another website.');
  if (res.status >= 400) throw new Error(`The page answered with an error (${res.status}).`);
  return rewritePage(res.text, res.url, site, path, viewToken, api, live, await iconFiles(res.text, res.url, site));
}
