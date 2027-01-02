import { market } from '@ranktape/shared/src/markets';
import { cleanWatch } from '../areas/areas';
import type { Site, SiteSettings } from '../db/app';
import { MOST_AREAS, cleanPrivatePath } from '../private/private';
import { cleanRecPatch } from '../rec/rec';
import { cleanSettings } from '../sites/settings';
import { cleanWidgetSettings, type WidgetPatch } from '../widget/widget';

/**
 * A website's settings as another server wrote them. Each goes through the same check as when its owner
 * presses it here, and what a server can only say of itself stays out: the addresses it had before, who may
 * look at it, what it is connected to.
 */
export function settingsFrom(given: Record<string, unknown>, site: Site): SiteSettings {
  const out: SiteSettings = {};
  const take = (name: string, work: () => void) => {
    if (given[name] === undefined || given[name] === null) return;
    try {
      work();
    } catch (e) {
      console.warn(`[move] ${site.domain}: the setting "${name}" stays out:`, (e as Error).message);
    }
  };
  for (const k of [
    'allowedHosts',
    'trackLocalhost',
    'excludePaths',
    'excludeIps',
    'keyPages',
    'revenueSource',
  ] as const)
    take(k, () => Object.assign(out, cleanSettings({ [k]: given[k] }, {})));
  take('privatePaths', () => {
    const paths = (given.privatePaths as unknown[]).map(cleanPrivatePath).filter((p): p is string => Boolean(p));
    if (paths.length) out.privatePaths = [...new Set(paths)].slice(0, MOST_AREAS);
  });
  take('watch', () => (out.watch = cleanWatch(given.watch, site)));
  take('widget', () => (out.widget = cleanWidgetSettings(given.widget as WidgetPatch) as SiteSettings['widget']));
  take('rec', () => {
    const since = Number((given.rec as { keySince?: unknown }).keySince);
    out.rec = {
      ...cleanRecPatch(given.rec, undefined),
      keySince: Number.isFinite(since) && since > 0 ? Math.min(since, Date.now()) : Date.now(),
    };
  });
  for (const k of ['market', 'look'] as const)
    take(k, () => {
      const g = given[k] as { country?: unknown; language?: unknown };
      const m = market(String(g.country ?? ''), g.language ? String(g.language) : undefined);
      if (m) out[k] = { country: m.country, language: m.language };
    });
  return out;
}
