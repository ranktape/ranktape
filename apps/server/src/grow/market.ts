import { market, US, type Market } from '@ranktape/shared/src/markets';
import { breakdown, readFilters } from '../api/stats';
import { resolvePeriod } from '../api/period';
import { updateSite, type Site } from '../db/app';
import { homeOf } from './zones';

export interface SiteMarket extends Market {
  from: 'you' | 'visitors' | 'start';
}

const DAY = 86_400_000;
const ENOUGH = 20;
const SHARE = 0.4;

const kept = new Map<string, { at: number; m: SiteMarket }>();

export async function marketOf(
  site: Pick<Site, 'id' | 'domain' | 'timezone' | 'settings'>,
  now = Date.now(),
): Promise<SiteMarket> {
  const own = site.settings.market;
  const chosen = own ? market(own.country, own.language) : null;
  if (chosen) return { ...chosen, from: 'you' };
  const had = kept.get(site.id);
  if (had && now - had.at < DAY) return had.m;
  let m: SiteMarket = { ...US, from: 'start' };
  try {
    const rows = await breakdown(
      site as Site,
      resolvePeriod('90d', site.timezone),
      readFilters({ 'f.channel': 'organic_search' }),
      'country',
      30,
    );
    const all = rows.reduce((s, r) => s + Number(r.visitors ?? 0), 0);
    const top = rows[0];
    const there = top ? market(String(top.name ?? '')) : null;
    if (there && all >= ENOUGH && Number(top!.visitors) / all >= SHARE) m = { ...there, from: 'visitors' };
  } catch (e) {
    console.error(
      '[market] where visitors come from could not be read, asking Google in the United States',
      site.domain,
      (e as Error).message,
    );
    return m;
  }
  if (kept.size > 5000) kept.clear();
  kept.set(site.id, { at: now, m });
  return m;
}

export async function chooseMarket(site: Site, country: string, language?: string): Promise<SiteMarket | null> {
  const m = market(country, language);
  if (!m) return null;
  await updateSite(site.id, { settings: { ...site.settings, market: { country: m.country, language: m.language } } });
  return { ...m, from: 'you' };
}

export const forgetMarkets = (siteId?: string): void => {
  if (siteId) kept.delete(siteId);
  else kept.clear();
};

export interface LookMarket extends Market {
  from: SiteMarket['from'] | 'home';
}

export async function lookMarket(
  site: Pick<Site, 'id' | 'domain' | 'timezone' | 'settings'>,
  now = Date.now(),
): Promise<LookMarket> {
  const own = site.settings.look;
  const chosen = own ? market(own.country, own.language) : null;
  if (chosen) return { ...chosen, from: 'you' };
  const m = await marketOf(site, now);
  const home = m.from === 'start' ? homeOf(site.timezone) : null;
  return home ? { ...home, from: 'home' } : m;
}

export async function chooseLookMarket(site: Site, country: string, language?: string): Promise<LookMarket> {
  const m = market(country, language);
  if (!m) throw new Error('Google can’t be opened from there. Pick another country.');
  await updateSite(site.id, { settings: { ...site.settings, look: { country: m.country, language: m.language } } });
  return { ...m, from: 'you' };
}
