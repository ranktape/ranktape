import type { User } from '../auth/accounts';
import type { Site } from '../db/app';
import { googleUser, type GoogleTokens } from '../lib/google';
import { HttpError } from '../lib/http';
import { orElse, tell } from '../lib/fellback';
import { integrationFor, saveIntegration } from '../revenue/integrations';
import { addSiteFor, placesFor } from '../setup/routes';
import { parseDomain } from '../setup/check';
import {
  GSC_WRITE_SCOPE,
  cacheAccessToken,
  clicksLately,
  googleWhy,
  keepPick,
  leaveOther,
  listProperties,
  matchProperty,
  shareKey,
  syncGsc,
  type GscProperty,
} from './gsc';
import { SOON, again } from './patience';
import { analyticsToo } from '../connect/connect';

export function domainsFromProperties(props: GscProperty[]): Array<{ domain: string; property: string }> {
  const found = new Map<string, { domain: string; property: string; owner: boolean }>();
  for (const p of props) {
    let host: string;
    if (p.siteUrl.startsWith('sc-domain:')) host = p.siteUrl.slice('sc-domain:'.length);
    else {
      try {
        const u = new URL(p.siteUrl);
        if (u.pathname !== '/' || (u.protocol !== 'https:' && u.protocol !== 'http:')) continue;
        host = u.hostname;
      } catch {
        continue;
      }
    }
    const parsed = parseDomain(host);
    if (parsed.problem || !parsed.domain) continue;
    const owner = p.permissionLevel === 'siteOwner';
    const seen = found.get(parsed.domain);
    if (seen) {
      seen.owner ||= owner;
      continue;
    }
    found.set(parsed.domain, {
      domain: parsed.domain,
      property: matchProperty(parsed.domain, props) ?? p.siteUrl,
      owner,
    });
  }
  return [...found.values()]
    .sort((a, b) => Number(b.owner) - Number(a.owner))
    .map(({ domain, property }) => ({ domain, property }));
}

const ASKED = 30;
const WAIT_MS = 5_000;

async function busiestFirst<T extends { domain: string; property: string }>(wanted: T[], token: string): Promise<T[]> {
  const clicks = new Map<string, number>();
  const asked = wanted
    .slice(0, ASKED)
    .map(
      async (w) =>
        void clicks.set(
          w.domain,
          await clicksLately(token, w.property).catch(orElse(0, '[gsc] the clicks of a site to bring', w.domain)),
        ),
    );
  await Promise.race([Promise.all(asked), Bun.sleep(WAIT_MS)]);
  return [...wanted].sort((a, b) => (clicks.get(b.domain) ?? 0) - (clicks.get(a.domain) ?? 0));
}

export async function connectSearchConsole(
  site: Site,
  tokens: GoogleTokens,
  props: GscProperty[],
  property: string | null,
  account: string | null,
  userId: string | null,
): Promise<void> {
  const canSubmit = (tokens.scope ?? '').split(/\s+/).includes(GSC_WRITE_SCOPE);
  await leaveOther(site, property);
  const i = await saveIntegration(site.id, 'gsc', {
    secret: tokens.refresh_token,
    config: {
      via: 'oauth',
      property,
      properties: props.map((x) => x.siteUrl).slice(0, 100),
      account,
      connectedBy: userId,
      initialSyncDone: false,
      lastSyncAt: 0,
      canSubmit,
    },
  });
  cacheAccessToken(i.id, tokens.access_token, tokens.expires_in);
}

export type Skipped = { plan: number; taken: number; proof: number; other: number };

export function landing(added: string[], skipped: Skipped): string {
  const left = Object.entries(skipped)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `&${k}=${n}`)
    .join('');
  if (!added.length) return `/?brought=0${left}`;
  return `/?site=${encodeURIComponent(added[0]!)}&view=seo&brought=${added.length}${left}`;
}

export async function bringSites(user: User, tokens: GoogleTokens, data: Record<string, unknown>): Promise<string> {
  if (!tokens.scope?.includes('webmasters')) return '/?brought=permission';
  if (!tokens.refresh_token) return '/?brought=retry';
  let props: GscProperty[];
  try {
    props = await again(() => listProperties(tokens.access_token), SOON);
  } catch (e) {
    tell('[gsc] listing the Search Console properties to bring', user.id, e);
    return `/?brought=failed&why=${googleWhy(e)}`;
  }
  let wanted = domainsFromProperties(props);
  if (!wanted.length) return '/?brought=none';
  const account = await googleUser(tokens.access_token)
    .then((u) => u.email)
    .catch(orElse(null, "[gsc] the Google account's address", user.id));
  const timezone = typeof data.tz === 'string' ? data.tz : undefined;
  const principal = { kind: 'user' as const, user, token: '' };
  const places = await placesFor(principal);
  if (wanted.filter((w) => !places.has.has(w.domain)).length > places.left)
    wanted = await busiestFirst(wanted, tokens.access_token);
  const added: Site[] = [];
  const skipped: Skipped = { plan: 0, taken: 0, proof: 0, other: 0 };
  for (const w of wanted) {
    let site: Site;
    try {
      site = await addSiteFor(principal, { domain: w.domain, timezone });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 0;
      if (status === 402) skipped.plan++;
      else if (status === 409) skipped.taken++;
      else if (status === 403) skipped.proof++;
      else {
        skipped.other++;
        tell('[gsc] adding a site brought from Google', w.domain, e);
      }
      continue;
    }
    await connectSearchConsole(
      site,
      tokens,
      props,
      keepPick(w.property, await integrationFor(site.id, 'gsc'), props),
      account,
      user.id,
    );
    added.push(site);
  }
  void (async () => {
    if (added[0])
      await shareKey(added[0], account, tokens).catch(
        orElse(0, '[gsc] the newest key for the account’s other websites', added[0].domain),
      );
    for (const s of added)
      await syncGsc(s, { days: 90 }).catch(orElse(undefined, '[gsc] first sync of a brought site', s.domain));
    await analyticsToo(added, tokens, { account, userId: user.id });
  })();
  return landing(
    added.map((s) => s.domain),
    skipped,
  );
}
