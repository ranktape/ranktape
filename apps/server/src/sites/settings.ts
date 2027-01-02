import type { SiteSettings } from '../db/app';
import { keyPagesProblem } from '../lib/glob';
import { HttpError } from '../lib/http';

const SETTING_KEYS: Array<keyof SiteSettings> = [
  'allowedHosts',
  'trackLocalhost',
  'excludePaths',
  'excludeIps',
  'keyPages',
  'revenueSource',
  'public',
  'share',
];

/** What an owner changes in Settings, checked. Throws with a sentence they can read. */
export function cleanSettings(input: Record<string, unknown>, current: SiteSettings): SiteSettings {
  const next: SiteSettings = { ...current };
  for (const k of SETTING_KEYS) {
    if (!(k in input)) continue;
    const v = input[k];
    if (k === 'allowedHosts' || k === 'excludePaths' || k === 'excludeIps') {
      if (!Array.isArray(v)) throw new HttpError(400, `${k} must be a list`);
      (next[k] as string[]) = v
        .map((x) => String(x).trim().toLowerCase().slice(0, 200))
        .filter(Boolean)
        .slice(0, 50);
    } else if (k === 'trackLocalhost' || k === 'public') {
      next[k] = Boolean(v);
    } else if (k === 'keyPages') {
      const s = String(v ?? '').trim();
      // Unchanged text is kept as it is, so saving another setting never fails on an older pattern.
      const problem = s === (current.keyPages ?? '') ? null : keyPagesProblem(s);
      if (problem) throw new HttpError(400, `Pages that show someone wants to buy: ${problem}`);
      next.keyPages = s || undefined;
    } else if (k === 'share') {
      const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      next.share = { live: Boolean(o.live ?? current.share?.live), money: Boolean(o.money ?? current.share?.money) };
    } else if (k === 'revenueSource') {
      if (v !== 'client' && v !== 'server') throw new HttpError(400, 'revenueSource is client or server');
      next.revenueSource = v;
    }
  }
  return next;
}
