import type { MapPlace } from '@ranktape/engine/traffic';
import { onSharedHost, rootDomain } from '../proxy/proxy';
import type { KeptLinkMap } from './linkmap';

/**
 * The name a host goes by on the link map, which knows whole domains only: app.rival.com is rival.com there.
 * A free address stays as it is (mine.vercel.app): the map would only know vercel.app, and its links aren't
 * yours. So does one on somebody's own computer (shop.local), which is on no map.
 */
export const mapName = (host: string): string => {
  const h = host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return onSharedHost(h) || h.endsWith('.local') ? h : rootDomain(h);
};

/** Places offered at once. The rest move up as these are done or put aside. */
const OFFERED = 40;

/**
 * The places worth offering now: alive, not selling their links, and not linking to the site already as far
 * as we know. The map is weeks old; a page that sent a visitor, or a link the owner showed us, is newer.
 */
export function openPlaces(doc: KeptLinkMap | null, linking: string[]): MapPlace[] {
  if (!doc) return [];
  const already = new Set(linking.map(mapName));
  return doc.places
    .filter((p) => !p.gone && !p.paid && !already.has(mapName(p.host)))
    .slice(0, OFFERED)
    .map((p) => ({
      host: p.host,
      ...(p.name ? { name: p.name } : {}),
      ...(p.line ? { line: p.line } : {}),
      ...(p.page ? { page: p.page } : {}),
      rivals: p.rivals.map((h) => doc.names[h] ?? h),
    }));
}
