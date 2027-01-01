import { parsePage } from './html';
import type { FetchResult } from './http';
import { pageHides } from './listing';
import type { PageFacts } from './types';

const pathOf = (u: string): string => {
  try {
    return new URL(u).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return u;
  }
};

export const PRIVATE_PAGE =
  /\/(login|log-in|signin|sign-in|signup|sign-up|register|account|accounts|dashboard|admin|app|checkout|cart|thank|thanks|thank-you|success|confirm|verify|reset|unsubscribe|license|licence|activate|activation|keyhelp|search|404)(\/|$)/i;
export const SMALL_PRINT =
  /\/(?:legal|policies)(?:\/|$)|\/(?:privacy|terms|eula|imprint|impressum|cookies?|gdpr|dpa|refunds?|returns?|shipping|disclaimer|acceptable-use|subprocessors|contact|support)(?:[-_](?:and|of|for|the|our|your|policy|policies|notice|statement|services?|use|usage|conditions|terms|privacy|refunds?|returns?|shipping|cookies?|dpa|agreement|us|settings))*(?:\.html?)?$/i;
export const LIST_PAGE =
  /\/(page|p)\/\d+$|\/\d{1,3}$|[?&](page|p)=\d+|\/(tags?|categor(y|ies)|authors?|archives?|topics?)(\/|$)|\/t\/[^/]+$/i;

export function secondWayIn(p: Pick<PageFacts, 'canonical' | 'finalUrl'>): boolean {
  if (!p.canonical) return false;
  try {
    const to = new URL(p.canonical, p.finalUrl);
    const at = new URL(p.finalUrl);
    return to.host.replace(/^www\./, '') === at.host.replace(/^www\./, '') && pathOf(to.href) !== pathOf(at.href);
  } catch {
    return false;
  }
}

export function meantToBeFound(p: Pick<PageFacts, 'canonical' | 'finalUrl' | 'url'>): boolean {
  const path = pathOf(p.finalUrl || p.url);
  return !secondWayIn(p) && !PRIVATE_PAGE.test(path) && !SMALL_PRINT.test(path) && !LIST_PAGE.test(path);
}

export const FILE_ADDRESS =
  /\.(?:xml|txt|json|ya?ml|env|log|sql|bak|ini|conf|map|ico|css|png|jpe?g|gif|svg|webp|avif|pdf|zip|gz|woff2?)$|\/\.(?!well-known)|\/wp-(?:login|admin|includes|content|json|config)|\/xmlrpc\.php$/i;

export function standsByItself(res: Pick<FetchResult, 'status' | 'url' | 'text' | 'headers'>, url: string): boolean {
  if (res.status !== 200 || pathOf(res.url) !== pathOf(url) || pageHides(res.text, res.headers)) return false;
  if (/<meta[^>]+http-equiv=["']?refresh["']?[^>]*url=/i.test(res.text)) return false;
  const facts = parsePage(res.text, url, {
    status: res.status,
    ms: 0,
    xRobots: '',
    contentType: 'text/html',
    finalUrl: res.url,
    depth: 0,
  });
  return !FILE_ADDRESS.test(pathOf(url)) && meantToBeFound(facts);
}

export function sameInAnotherLanguage(a: string, b: string): boolean {
  const bare = (p: string) => pathOf(p).replace(/^\/[a-z]{2}(-[a-zA-Z]{2,4})?(?=\/|$)/, '') || '/';
  return pathOf(a) !== pathOf(b) && bare(a) === bare(b);
}

const ONLY_IN_A_BROWSER = /\/cdn-cgi\/|\/api\/|\/auth\/|\/oauth/i;
export function surelyDead(url: string, status: number): boolean {
  if (ONLY_IN_A_BROWSER.test(url)) return false;
  return status === 404 || status === 410 || ([500, 502, 504].includes(status) && !PRIVATE_PAGE.test(pathOf(url)));
}
