import { useMemo, type CSSProperties } from 'react';
import type { OwnRoad, Stop } from '@ranktape/shared/src/road';
import { useData } from '../../api';
import { BrandIcon, SiteIcon } from '../../components/logos';
import { InfoTip } from '../../components/ui';

/**
 * The road from Hacker News to this website, link by link (server: linkmap/roads.ts). Over a link that could
 * be had next, it shows the road that link would make.
 */
const HN = 'ycombinator.com';
const links = (n: number) => `${n} ${n === 1 ? 'link' : 'links'}`;

export function RoadCard({ base, own, look }: { base: string; own: string; look: string | null }) {
  const { data } = useData<OwnRoad | null>(`${base}/grow/domain/road`);
  const would = data && look && data.near.includes(look) ? look : null;
  const now = data?.road.stops ?? null;
  const stops = useMemo<Array<Pick<Stop, 'host' | 'place'>> | null>(
    () =>
      would
        ? [
            { host: HN, place: null },
            { host: would, place: null },
            { host: own, place: null },
          ]
        : now,
    [would, now, own],
  );
  if (!data || (!stops && !data.near.length)) return null;
  const far = stops ? stops.length - 1 : 0;
  const proof = would ? undefined : data.road.proof;
  return (
    <section className="card rise p-4 sm:p-6" aria-label="The road from Hacker News" data-road={far}>
      <div className="flex h-9 items-center gap-1">
        <h2 className="card-h">
          {!stops
            ? 'No road from Hacker News yet'
            : would
              ? `${links(far)} from Hacker News, with ${would}`
              : `${data.road.sure ? '' : 'At most '}${links(far)} from Hacker News`}
        </h2>
        <InfoTip>
          The shortest way from Hacker News to you along links between websites, on the public map ({data.road.map}) and
          the new ones we found since. Free hosts and link lists are left out.
        </InfoTip>
      </div>
      {stops ? (
        <ol
          key={stops.map((s) => s.host).join()}
          className={`road-line${would ? ' would' : ''}`}
          style={{ '--n': stops.length } as CSSProperties}
        >
          {stops.map((s, i) => {
            const you = i === far;
            return (
              <li
                key={s.host}
                className={`${you ? 'you' : ''}${s.host === data.fresh ? ' fresh' : ''}`}
                style={{ '--i': i } as CSSProperties}
              >
                <span className="road-dot">
                  {s.host === HN ? <BrandIcon name="Hacker News" size={22} /> : <SiteIcon domain={s.host} size={22} />}
                </span>
                <span className="road-name">
                  <b title={s.host}>{s.host === HN ? 'Hacker News' : you ? 'You' : s.host}</b>
                  {i === 1 && proof && (
                    <a href={proof.url} target="_blank" rel="noreferrer" title={proof.says}>
                      {proof.says}
                    </a>
                  )}
                  {s.host === data.fresh && <span className="badge badge-good">New link</span>}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="mt-1 text-[16px] text-muted">
          One link from any of these {data.near.length} makes the first one.
        </p>
      )}
    </section>
  );
}
