import type { MapPlace } from '@ranktape/engine/traffic';
import { onSharedHost, rootDomain } from '../proxy/proxy';
import type { KeptLinkMap } from './linkmap';

export const mapName = (host: string): string => {
  const h = host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return onSharedHost(h) || h.endsWith('.local') ? h : rootDomain(h);
};

const OFFERED = 40;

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
