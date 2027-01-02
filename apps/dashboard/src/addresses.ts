/**
 * What GET /:site/copies answers (apps/server/src/copies/routes.ts): the site's other addresses, by what they
 * are.
 */
export interface OtherAddress {
  host: string;
  page: string;
  first_seen: number;
  last_seen: number;
  /** pages opened there */
  hits: number;
  /** of those, by people who came from a search or an AI answer */
  found: number;
  tells: '' | 'points' | 'hidden' | 'open';
}
export interface Addresses {
  copies: OtherAddress[];
  mine: OtherAddress[];
  moved: Array<OtherAddress & { main: boolean }>;
  maybe: OtherAddress[];
  spare: OtherAddress[];
  unproven: number;
}

const visits = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'visit' : 'visits'}`;

/**
 * What a spare address does for the main one, in a few words. `ok` when there is nothing to do; '' when we
 * don't know.
 */
export function spareSays(domain: string, a: Pick<OtherAddress, 'tells' | 'found'>): { says: string; ok: boolean } {
  if (a.tells === 'points') return { says: `Tells Google to list ${domain}`, ok: true };
  if (a.tells === 'hidden') return { says: 'Stays out of Google, as it should', ok: true };
  if (a.found > 0) return { says: `${visits(a.found)} from Google or AI came here, not to ${domain}`, ok: false };
  if (a.tells === 'open') return { says: `Google may list this one instead of ${domain}`, ok: false };
  return { says: '', ok: true };
}

/** The job for the owner's AI: one site, one address in Google. */
export function jobForSpare(domain: string, host: string): string {
  return [
    `My site answers at two addresses: ${domain}, which is the real one, and ${host}, the free address its host gave it. Both show the same pages, so Google can list the wrong one.`,
    `1. On every public page, put <link rel="canonical" href="https://${domain}/the-same-path"> in the HTML that is sent. Take ${domain} from the project's settings, never from the address of the request.`,
    `2. Look whether the host can send ${host} to ${domain} for good (a permanent redirect, often on its domain page). If only I can press that, tell me where. Leave preview addresses alone.`,
    `3. Then open the home page and two other pages at ${host}, and show me the canonical each one sends.`,
    'Show me what changed before you deploy.',
  ].join('\n\n');
}
