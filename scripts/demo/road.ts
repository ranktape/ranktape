import { mapMonths, type KeptDomain } from '../../packages/shared/src/domain';
import type { OwnRoad } from '../../packages/shared/src/road';

/** The demo shop's road from Hacker News (linkmap/roads.ts). */
export function demoRoad(kept: KeptDomain, shop: string): OwnRoad {
  const stop = (host: string, place: number, gives: number) => ({ host, place, gives });
  return {
    road: {
      from: 'ycombinator.com',
      to: shop,
      of: kept.of,
      map: mapMonths(kept.map),
      sure: true,
      ways: 2,
      stops: [
        stop('ycombinator.com', 702, 98_400),
        stop('freelancetools.example', 48_200, 212),
        stop('opentemplates.example', 214_000, 88),
        stop(shop, kept.now.place!, 3),
      ],
    },
    near: kept.next.filter((_, i) => i % 3 === 0).map((n) => n.host),
  };
}
