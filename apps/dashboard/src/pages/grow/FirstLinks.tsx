import { useMemo, useState } from 'react';
import type { Recommend } from '@ranktape/engine/traffic';
import { FIRST_COUNT, type FirstKind, type FirstLinks } from '@ranktape/shared/src/first-links';
import { useData } from '../../api';
import { compact } from '../../format';
import { useApp } from '../../context';
import { SiteIcon } from '../../components/logos';
import { InfoTip, Tabs } from '../../components/ui';
import { ShowAll } from './trafficKit';
import { CopyPrompt } from './shared';
import { Item, useItems } from './TrafficOutside';

type Place = FirstLinks['places'][number];
const AIMS = { any: 'Any', ai: 'AI', dev: 'Code', play: 'Games & Mac' } as const;
type Aim = keyof typeof AIMS;
const aimOf = (k: FirstKind): Aim => (k === 'any' || k === 'ai' ? k : k === 'game' || k === 'mac' ? 'play' : 'dev');
const COST = {
  free: 'It is free.',
  back: 'Free if you link back to them. Google counts such a swap for little, so take it last.',
} as const;

const asItem = (p: Place): Recommend => ({
  id: `map:${p.host}`,
  kind: 'map',
  title: p.name,
  where: p.name,
  why: `It linked to ${p.since.toLocaleString('en-US')} new websites since July.`,
  how: p.cost ? COST[p.cost] : 'Its page didn’t say what it costs. Don’t pay for a link.',
  act: 'Add yourself',
  href: p.add,
  state: p.state ?? 'open',
});

/** One small door for each place. A green one is open: that place links to you. */
function Doors({ places }: { places: Place[] }) {
  return (
    <div
      className="flex flex-wrap gap-[5px]"
      role="img"
      aria-label={`${places.filter((p) => p.there).length} of ${places.length} places link to you`}
    >
      {places.map((p, i) => (
        <i
          key={p.host}
          title={`${p.name}${p.there ? ': links to you' : p.state === 'done' ? ': asked' : ''}`}
          className="rise h-[18px] w-[13px] rounded-[4px]"
          style={{
            background: p.there ? 'var(--ring-good)' : p.state === 'done' ? 'var(--d1)' : 'var(--s1-bar)',
            animationDelay: `${i * 5}ms`,
          }}
        />
      ))}
    </div>
  );
}

/**
 * The places that link to new websites first, counted on the map of the web, and the ones that don't link
 * here yet. A place turns green by itself: the next map has the link, somebody comes from there, or the owner
 * shows the page and we see it.
 */
export function FirstLinksCard() {
  const { base, site, canEdit } = useApp();
  const q = useData<FirstLinks | null>(`${base}/grow/first-links`);
  const onItem = useItems(q.reload);
  const [aim, setAim] = useState<Aim>('any');
  const [all, setAll] = useState(false);
  const v = q.data;
  const there = useMemo(() => v?.places.filter((p) => p.there) ?? [], [v]);
  if (!v)
    return q.error || q.data === null ? null : <section className="card h-[640px] max-lg:h-[677px]" aria-busy="true" />;
  const open = v.places.filter((p) => !p.there && p.state !== 'skip' && aimOf(p.for) === aim);
  const shown = all ? open : open.slice(0, 6);
  const free = v.places.filter((p) => !p.there && !p.state && p.cost === 'free');
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="First links" data-first-links={there.length}>
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">First links</h2>
        <InfoTip>
          Places where new websites get their first links, counted on {FIRST_COUNT.launches.toLocaleString('en-US')}{' '}
          launches. A green door links to you. The number beside a place is how many new websites it linked to since
          July.
        </InfoTip>
        <span className="flex-1" />
        {canEdit && free.length > 0 && (
          <CopyPrompt
            icon
            id="first-links"
            label="Let my AI prepare five"
            text={[
              `Help me get ${site.domain} its first links. These places list new products and said on their own page that it is free:`,
              free
                .slice(0, 20)
                .map((p) => `- ${p.name}: ${p.add}`)
                .join('\n'),
              'Pick the five that fit my product best and say why. For each, write its own name, one-line pitch and description from what my website really says, never the same text twice. Read the place’s rules first and leave it out if mine doesn’t belong there. I press submit myself, with my own account. Never pay for a listing, and never add a link back to them.',
            ].join('\n\n')}
          />
        )}
      </header>
      <div className="stand one">
        <span className="stand-now">
          <span className="num">{there.length}</span>
          <span className="text-[20px] font-medium text-muted">of {v.places.length}</span>
        </span>
        {there.length > 0 && (
          <ul className="stand-end !gap-2.5">
            {there.slice(0, 6).map((p) => (
              <li
                key={p.host}
                title={`${p.name} links to you${p.people ? `, ${compact(p.people)} came` : ''}`}
                aria-label={`${p.name} links to you`}
              >
                <SiteIcon domain={p.host} size={22} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <Doors places={v.places} />
      <div className="mt-4">
        <Tabs
          value={aim}
          onChange={(a) => {
            setAim(a);
            setAll(false);
          }}
          options={(Object.keys(AIMS) as Aim[]).map((a) => [a, AIMS[a]])}
        />
      </div>
      <ul className="mt-1">
        {shown.map((p) => (
          <Item
            key={p.host}
            r={asItem(p)}
            canEdit={canEdit}
            onItem={onItem}
            tail={
              <span
                className="flex items-baseline gap-4"
                title={`${p.since.toLocaleString('en-US')} new websites since July`}
              >
                {p.cost === 'free' && <span className="text-[15px] text-muted">Free</span>}
                <span className="tnum min-w-[44px] text-right text-[16px] font-semibold">
                  {p.since.toLocaleString('en-US')}
                </span>
              </span>
            }
          />
        ))}
      </ul>
      {!open.length && <p className="py-4 text-center text-[16px] text-muted">All of these are done.</p>}
      {!all && open.length > shown.length && <ShowAll n={open.length} onClick={() => setAll(true)} />}
    </section>
  );
}
