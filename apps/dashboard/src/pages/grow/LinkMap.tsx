import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { mapMonths } from '@ranktape/shared/src/domain';
import { useData } from '../../api';
import { CountUp } from '../../components/kit';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { Button, InfoTip } from '../../components/ui';
import { useApp } from '../../context';
import { compact } from '../../format';
import { useLiveEvent } from '../../live';
import { setParams } from '../../router';
import { dotsOf, type DotKind } from './linkDots';
import { Item, type OnItem } from './TrafficOutside';
import { BTN, MAPS_OFF, ShowAll } from './trafficKit';
import type { TrafficView } from './trafficTypes';

/**
 * Who links to your rivals and not to you. The disc is every one of those sites: you are its coloured heart,
 * and the crowd around you links only to them. Under it, the ones worth writing to first. One place done is
 * one dot won over.
 */

/** What GET /:site/grow/linkmap answers (apps/server/src/linkmap/linkmap.ts). */
interface LinkMapView {
  state: 'off' | 'no-rivals' | 'waiting' | 'reading' | 'ready';
  rivals: Array<{ name: string; host: string }>;
  next: number | null;
  share: number | null;
  soon: boolean;
  sites: number | null;
  read: {
    map: string;
    at: number;
    own: string;
    rivals: string[];
    names: Record<string, string>;
    sites: number;
    links: Record<string, number | null>;
    theirs: number;
    both: number;
    yours: number;
  } | null;
  added: string[];
}

const HUE: Record<DotKind, string> = {
  you: 'var(--d1)',
  both: 'color-mix(in srgb, var(--d1) 48%, var(--surface))',
  them: 'var(--c-direct)',
};
/** Before there is anything to draw: the same disc, still empty. */
const EMPTY = { yours: 0, both: 0, theirs: 180 };

function Disc({
  yours,
  both,
  theirs,
  share,
  label,
}: {
  yours: number;
  both: number;
  theirs: number;
  share?: number | null;
  label: string;
}) {
  const { dots, size } = useMemo(() => dotsOf({ yours, both, theirs }), [yours, both, theirs]);
  // While the map is read, the dots fill from the heart outward, as far as the reading is.
  const upTo = share === undefined ? dots.length : Math.round(dots.length * (share ?? 0));
  return (
    <svg viewBox="-1 -1 2 2" role="img" aria-label={label} className="mx-auto block aspect-square w-full max-w-[250px]">
      {dots.map((d, i) =>
        i < upTo ? (
          <circle
            key={i}
            className="seed"
            cx={d.x}
            cy={d.y}
            r={size}
            fill={HUE[d.kind]}
            style={{ '--i': i } as CSSProperties}
          />
        ) : (
          <circle
            key={i}
            cx={d.x}
            cy={d.y}
            r={size * 0.86}
            fill="none"
            stroke="var(--axis)"
            strokeWidth={size * 0.28}
          />
        ),
      )}
    </svg>
  );
}

/** "126 million" */
const millions = (n: number) =>
  n >= 1e6 ? `${Math.round(n / 1e6).toLocaleString('en-US')} million` : n.toLocaleString('en-US');
const count = (n: number | null | undefined) => (n === null || n === undefined ? '–' : compact(n));

/** How many sites link to each, you first by colour and all by size. */
function Linkers({ m }: { m: LinkMapView }) {
  const { site } = useApp();
  const read = m.read!;
  const name = (host: string) => m.rivals.find((r) => r.host === host)?.name ?? read.names[host] ?? host;
  const rows = [{ host: read.own, you: true }, ...read.rivals.map((host) => ({ host, you: false }))]
    .map((r) => ({ ...r, n: read.links[r.host] ?? null }))
    .sort((a, b) => (b.n ?? -1) - (a.n ?? -1));
  const max = Math.max(...rows.map((r) => r.n ?? 0), 1);
  return (
    <Lines
      rows={rows}
      id={(r) => r.host}
      icon={(r) => <SiteIcon domain={r.you ? site.domain : r.host} size={24} />}
      name={(r) => (r.you ? 'You' : name(r.host))}
      bar={(r) => ((r.n ?? 0) / max) * 100}
      hue={(r) => (r.you ? 'var(--d1)' : 'var(--c-direct)')}
      title={(r) =>
        r.n === null ? "The map hasn't met this site" : `${r.n.toLocaleString('en-US')} sites link to ${r.host}`
      }
      cols={[{ key: 'n', w: 56, strong: true, get: (r) => count(r.n) }]}
      first={6}
    />
  );
}

const clock = (at: number) =>
  new Date(at).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' });

/** The disc with its numbers, and the places worth writing to: two parts of Links. */
export function useLinkMap({ v, canEdit, onItem }: { v: TrafficView; canEdit: boolean; onItem: OnItem }): {
  map: ReactNode;
  write: ReactNode;
} {
  const { base } = useApp();
  const q = useData<LinkMapView>(`${base}/grow/linkmap`);
  const [more, setMore] = useState(false);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'linkmap' || m.type === 'race') q.reload();
  });
  const reload = q.reload;
  const reading = q.data?.state === 'reading';
  const soon = q.data?.soon ?? false;
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(reload, soon ? 2500 : 6000);
    return () => clearInterval(t);
  }, [reading, soon, reload]);

  const m = q.data;
  if (!m) return { map: null, write: null };
  const places = v.recommend.filter((r) => r.kind === 'map');
  const list = more ? places : places.slice(0, 6);
  const read = m.read;
  const ready = m.state === 'ready' && read !== null;
  const picture = ready ? { yours: read.yours, both: read.both, theirs: read.theirs } : EMPTY;
  const per = dotsOf(picture).per;
  const nobody = ready && read.theirs + read.both === 0;
  const said = nobody
    ? {
        title: 'Nobody links to your rivals yet',
        says: `The public map of ${millions(read.sites)} sites has no link to them. Add a bigger rival.`,
      }
    : m.state === 'off'
      ? MAPS_OFF
      : m.state === 'reading'
        ? {
            title: `Reading ${m.sites ? millions(m.sites) : 'millions of'} sites`,
            says: soon ? 'A few seconds.' : 'It takes 10 to 30 minutes, and you can leave.',
          }
        : m.state === 'waiting'
          ? {
              title: 'Who links to your rivals?',
              says: soon
                ? 'That took too long just now. We try again in ten minutes.'
                : `We read the web's link map once a day. Yours is next${m.next && m.next > Date.now() + 60_000 ? `, after ${clock(m.next)}` : ', in a few minutes'}.`,
            }
          : {
              title: 'Who links to your rivals?',
              says: 'Name them, and we look through a public map of the web for the sites that do.',
            };

  return {
    map: (
      <section
        className="card rise p-4 sm:p-6"
        aria-label="Who links to your rivals and not to you"
        data-linkmap={m.state}
      >
        <div className="grid grid-cols-1 items-center gap-x-12 gap-y-4 sm:grid-cols-[230px_minmax(0,1fr)]">
          <div className="max-sm:order-2 max-sm:mx-auto max-sm:w-[190px]">
            <Disc
              {...picture}
              share={ready || (reading && soon) ? undefined : reading ? m.share : 0}
              label={
                ready
                  ? `${read.theirs.toLocaleString('en-US')} sites link only to your rivals, ${read.both.toLocaleString('en-US')} to both, ${read.yours.toLocaleString('en-US')} only to you`
                  : 'Not read yet'
              }
            />
          </div>
          <div className="min-w-0 max-sm:contents">
            {ready && !nobody ? (
              <>
                <div className="max-sm:order-1">
                  <header className="flex h-9 items-center gap-1">
                    <h2 className="card-h">Links you miss</h2>
                    <InfoTip>
                      Sites that link to your rivals and not to you.{' '}
                      {per > 1 ? `A dot is ${per.toLocaleString('en-US')} of them. ` : ''}From the public map of{' '}
                      {millions(read.sites)} sites, {mapMonths(read.map)}: a link may have come or gone since, and very
                      small sites are missing.
                      {read.links[read.own] === null
                        ? " It hasn't met yours yet: a new site takes a month or two."
                        : ''}
                    </InfoTip>
                  </header>
                  <div className="stand one">
                    <span className="stand-now">
                      <span className="num">
                        <CountUp value={read.theirs} format={(n) => Math.round(n).toLocaleString('en-US')} />
                      </span>
                      <span className="text-[16px] text-muted">{read.theirs === 1 ? 'site' : 'sites'}</span>
                    </span>
                  </div>
                </div>
                <div className="max-w-[520px] max-sm:order-3">
                  <Linkers m={m} />
                  {m.added.length > 0 && m.next && (
                    <p className="mt-2 text-[15px] text-muted">
                      {m.added.join(', ')}: in the next reading, after {clock(m.next)}.
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div>
                <h2 className="text-[22px] font-semibold tracking-tight">{said.title}</h2>
                <p className="mt-1.5 max-w-[46ch] text-[16px] text-muted">{said.says}</p>
                {canEdit && (nobody || m.state === 'no-rivals') && (
                  <Button
                    variant="primary"
                    onClick={() => setParams({ tab: 'rivals', section: null })}
                    className={`${BTN} mt-4`}
                  >
                    {nobody ? 'Add a rival' : 'Name my rivals'}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    ),
    write:
      ready && places.length > 0 ? (
        <section
          className="card rise min-w-0 p-4 sm:p-6"
          style={{ '--i': 1 } as CSSProperties}
          aria-label="Write to these first"
        >
          <h2 className="card-h flex h-9 items-center">Write to these first</h2>
          <ul>
            {list.map((r) => (
              <Item key={r.id} r={r} canEdit={canEdit} onItem={onItem} tail={<Faces names={r.rivals ?? []} m={m} />} />
            ))}
          </ul>
          {!more && places.length > list.length && <ShowAll n={places.length} onClick={() => setMore(true)} />}
        </section>
      ) : null,
  };
}

/** Which of your rivals it links to, as their own marks. */
function Faces({ names, m }: { names: string[]; m: LinkMapView }) {
  const host = (name: string) =>
    m.rivals.find((r) => r.name === name)?.host ??
    Object.entries(m.read?.names ?? {}).find(([, n]) => n === name)?.[0] ??
    name;
  return (
    <span className="flex gap-1.5" title={`Links to ${names.join(', ')}`}>
      {names.slice(0, 3).map((n) => (
        <SiteIcon key={n} domain={host(n)} size={20} />
      ))}
    </span>
  );
}
