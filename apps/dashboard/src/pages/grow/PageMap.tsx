import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { shortDate, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { GoogleNote } from '../../components/GoogleNote';
import { ToGoogle } from '../../components/ToGoogle';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { OrgIcon } from '../../components/logos';
import { Sign } from '../../components/Sign';
import { InfoTip, Spinner } from '../../components/ui';
import { AskGoogle } from './AskGoogle';
import { stopOf, tileOf, type AskData, type Stage } from './askSay';
import { CopyPrompt } from './shared';

/**
 * Where every page of the site is, in Google (server: getfound/map.ts). Each page is a tile standing on a
 * tape with four stops: found by us, known to Google, read by it, and in it. A page that moved on this week
 * glides there from the stop it left when the card opens. One that something stops is a hollow tile, at the
 * stop where it is held.
 */
interface MapPageView {
  path: string;
  stage: Stage | null;
  from: Stage | null;
  people: number;
  since: number;
}
export interface MapData {
  count: number;
  out: number;
  url: string | null;
  at: number | null;
  google: {
    state: 'sent' | 'own_list' | 'trouble' | 'waiting' | 'no_google';
    can: boolean;
    read: number | null;
    says: string;
  };
  stages: Record<Stage | 'unasked', number>;
  pages: MapPageView[];
  held: Array<{ says: string; fix: string; stage: Stage; pages: string[]; n: number }>;
  left: Array<{
    path: string;
    at: number;
    from: number;
    why: string;
    fix: string;
    release: { says: string; at: number } | null;
  }>;
  joined: number;
  ask: AskData | null;
  gate: {
    what: 'links' | 'own' | 'words' | 'near';
    with: { kept: number; of: number };
    without: { kept: number; of: number };
    says: string;
    sides: [string, string];
    pages: Array<{ path: string; has: number | null; from?: string[]; twin?: { path: string; share: number } }>;
    job: string;
  } | null;
}

const STOPS = ['Found', 'Known', 'Read', 'In Google'] as const;
const GAP = 2;
const TALL = 188;

/** Tiles as large as they can be while the fullest stop still fits: a site of ten pages gets ten real tiles. */
function sizeFor(wide: number, most: number): { size: number; across: number } {
  for (let size = wide < 120 ? 22 : 32; size > 4; size--) {
    const across = Math.max(1, Math.floor((wide + GAP) / (size + GAP)));
    if (Math.ceil(most / across) * (size + GAP) <= TALL) return { size, across };
  }
  return { size: 4, across: Math.max(1, Math.floor((wide + GAP) / (4 + GAP))) };
}

function Tape({ d, picked, onPick }: { d: MapData; picked: string | null; onPick: (p: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    // Out of sight on a phone (Panes) it has no width: it keeps the last one, or every tile would go and
    // flash on the way back.
    const read = () => el.clientWidth && setWide(el.clientWidth);
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  // First where they were, then where they are: the glide is the news.
  const [there, setThere] = useState(false);
  useEffect(() => {
    if (!wide) return;
    const t = setTimeout(() => setThere(true), 420);
    return () => clearTimeout(t);
  }, [Boolean(wide)]);

  const cell = wide / 4;
  const inner = Math.max(24, cell - (wide < 520 ? 10 : 36));
  const { tiles, size, tall } = useMemo(() => {
    const at = [0, 0, 0, 0];
    const counts = [0, 0, 0, 0];
    for (const p of d.pages) counts[stopOf(p.stage)]!++;
    const { size, across } = sizeFor(inner, Math.max(1, ...counts));
    // As tall as its tallest stop: no empty sky over a small site.
    const tall = Math.min(TALL, Math.max(2, Math.ceil(Math.max(1, ...counts) / across)) * (size + GAP));
    const place = (stop: number, i: number) => ({
      x: stop * cell + (i % across) * (size + GAP),
      y: tall - size - Math.floor(i / across) * (size + GAP),
    });
    // Held pages stand on top of their stop, where they are seen first.
    const order = [...d.pages].sort((a, b) => Number(a.stage === 'stopped') - Number(b.stage === 'stopped'));
    const tiles = order.map((p) => {
      const stop = stopOf(p.stage);
      const now = place(stop, at[stop]!++);
      const was = p.from && stopOf(p.from) !== stop ? place(stopOf(p.from), counts[stopOf(p.from)]!) : null;
      return { p, now, was };
    });
    return { tiles, size, tall };
  }, [d.pages, inner, cell]);
  const numbers = [
    d.stages.unasked + d.stages.unknown,
    d.stages.known,
    d.stages.read + d.stages.stopped,
    d.stages.kept,
  ];
  const linked = d.google.state !== 'no_google';

  return (
    <div>
      <div
        ref={box}
        data-guide="page-squares"
        className="relative"
        style={{ height: tall }}
        onMouseLeave={() => onPick(null)}
      >
        {wide > 0 &&
          tiles.map(({ p, now, was }, i) => {
            const at = !there && was ? was : now;
            return (
              <button
                key={p.path}
                type="button"
                tabIndex={i < 60 ? 0 : -1}
                aria-label={`${p.path}: ${p.stage === 'stopped' ? 'held back' : STOPS[stopOf(p.stage)]}`}
                onMouseEnter={() => onPick(p.path)}
                onFocus={() => onPick(p.path)}
                onClick={() => onPick(p.path)}
                className={`map-tile ${was ? 'is-fresh' : ''} ${picked === p.path ? 'is-picked' : ''}`}
                data-stop={tileOf(p.stage)}
                style={
                  {
                    width: size,
                    height: size,
                    transform: `translate(${at.x}px, ${at.y}px)`,
                    '--d': `${Math.min(i, 240) * 2}ms`,
                  } as React.CSSProperties
                }
              />
            );
          })}
      </div>
      <div className="map-tape" aria-hidden="true" />
      <ol className="mt-2.5 grid grid-cols-4">
        {STOPS.map((name, i) => (
          <li key={name} className={linked || i === 0 ? '' : 'opacity-45'}>
            <span className="num block text-[24px] leading-none">
              {linked || i === 0 ? numbers[i]!.toLocaleString('en-US') : '–'}
            </span>
            <span className="mt-1 block text-[15px] text-muted">{name}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const some = (paths: string[], n: number): string =>
  (paths.length < n ? paths.concat(`and ${(n - paths.length).toLocaleString('en-US')} more`) : paths)
    .map((p) => `- ${p}`)
    .join('\n');

const WEEK = 7 * 86_400_000;
type Left = MapData['left'][number];
type Held = MapData['held'][number];

/**
 * Where its pages are in Google, which to ask for today, and what holds the rest back: a card each. Nothing
 * before we have looked.
 */
export function usePageMap(): { has: boolean | undefined; map: ReactNode; ask: ReactNode; fix: ReactNode } {
  const { me, base, isAdmin, canEdit, isDemo } = useApp();
  const q = useData<MapData | null>(`${base}/found/map`);
  const [fresh, setFresh] = useState<MapData | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = fresh ?? q.data;
  useEffect(() => {
    if (q.data) setFresh(null);
  }, [q.data]);
  useLiveEvent<{ type: string }>(isDemo ? null : base, 'grow', (m) => {
    if (m.type === 'map') q.reload();
  });
  const has = q.data === undefined ? undefined : Boolean(d?.count);
  if (!d?.count) return { has, map: null, ask: null, fix: null };

  const g = d.google;
  const asked = d.count - d.stages.unasked;
  const page = picked ? d.pages.find((p) => p.path === picked) : null;
  const again = async () => {
    setBusy(true);
    try {
      setFresh(await send<MapData>('POST', `${base}/found/map`));
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  const yes = `${base}/found/google${g.state === 'no_google' ? '' : '?again=1'}`;
  const asks =
    isAdmin && !isDemo && g.can && (g.state === 'no_google' || (g.state !== 'sent' && /your yes/.test(g.says)));
  // Something to do or to wait for is said out loud; that all is well is one press away.
  const fine = g.state === 'sent' || g.state === 'own_list';
  const out = d.left.filter((l) => Date.now() - l.at < WEEK).length;

  const map = (
    <section className="card rise p-4 sm:p-6" aria-label="Your pages in Google">
      <header className="flex min-h-9 items-center gap-1">
        <h2 className="card-h">Pages in Google</h2>
        <InfoTip>
          A square is a page: found by us, known to Google, read by it, and in it. Green came in this week, and a red
          ring is held back. {fine && g.says}
        </InfoTip>
        <span className="flex-1" />
        {d.url && g.state !== 'own_list' && (
          <a
            href={d.url}
            target="_blank"
            rel="noopener"
            aria-label="See the map"
            title="See the map"
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            <Icon name="external" size={17} />
          </a>
        )}
        {canEdit && !isDemo && !asks && (
          <button
            type="button"
            onClick={() => void again()}
            disabled={busy}
            aria-label="Look again"
            title={d.at ? `Look again. Looked ${timeAgo(d.at)}` : 'Look again'}
            className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
          >
            {busy ? <Spinner size={16} /> : <Icon name="refresh" size={17} />}
          </button>
        )}
      </header>
      <div className="stand">
        <span className="stand-now">
          <span className="num">{(asked > 0 ? d.stages.kept : d.count).toLocaleString('en-US')}</span>
          <span className="text-[20px] font-medium text-muted">
            {asked > 0 ? `of ${d.count.toLocaleString('en-US')}` : 'found'}
          </span>
          {asked > 0 && d.joined > 0 && <Sign now={d.stages.kept} before={0} as={d.joined} than="came in this week" />}
          {asked > 0 && out > 0 && <Sign now={0} before={out} as={-out} than="left this week" />}
        </span>
        {asks && (
          <span className="stand-end">
            <ToGoogle
              checking={me?.features.googleChecking}
              href={yes}
              className="press inline-flex h-10 items-center gap-2 rounded-xl bg-s1 px-4 text-[16px] font-semibold text-on-s1 hover:opacity-90"
            >
              <OrgIcon org="Google" size={16} /> {g.state === 'no_google' ? 'Connect Google' : 'Say yes'}
            </ToGoogle>
          </span>
        )}
      </div>
      {!fine && <p className="-mt-1 mb-4 text-[16px] text-muted">{g.says}</p>}
      {asks && <GoogleNote className="-mt-2 mb-4" />}
      <div className={d.gate ? 'grid grid-cols-1 gap-x-12 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]' : ''}>
        <div className="min-w-0">
          <Tape d={d} picked={picked} onPick={setPicked} />
          <p className="mt-2 flex min-h-6 min-w-0 items-center gap-2 text-[15px] text-muted" role="status">
            {page && (
              <>
                <span className="truncate font-medium text-ink">{page.path}</span>
                {page.people > 0 && (
                  <span className="tnum shrink-0">
                    {page.people.toLocaleString('en-US')} {page.people === 1 ? 'person' : 'people'}
                  </span>
                )}
              </>
            )}
          </p>
        </div>
        {d.gate && <Gate g={d.gate} />}
      </div>
    </section>
  );
  return {
    has,
    map,
    ask: d.ask && (d.ask.now.length > 0 || d.ask.asked.length > 0) ? <AskGoogle d={d.ask} onAsked={setFresh} /> : null,
    fix: d.left.length + d.held.length > 0 ? <ToFix d={d} /> : null,
  };
}

/**
 * The pages that left Google, and what keeps the others out: a line each, and the owner's AI takes one in a
 * press.
 */
function ToFix({ d }: { d: MapData }) {
  const { site } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const flip = (k: string) => setOpen(open === k ? null : k);
  const lost = (l: Left) =>
    `${l.path} on ${site.domain} was in Google and is not any more: ${l.why || 'Google let it go'}.${l.release ? ` The release "${l.release.says}" (${shortDate(l.release.at)}) came in between.` : ''}${l.fix ? `\n${l.fix}` : ''}\n\nCompare the page with the version before ${l.release ? 'that release' : shortDate(l.at)}, find what changed for Google (its words, canonical, noindex, status, links to it), and put it right. Keep my design as it is. Work on a branch and don't deploy.`;
  const held = (h: Held) =>
    `On ${site.domain}, this holds pages back from Google: ${h.says}.\n${h.fix}\n\nPages:\n${some(h.pages, h.n)}\n\nKeep my design as it is. Work on a branch and don't deploy.`;
  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="What holds pages back"
    >
      {d.left.length > 0 && (
        <>
          <h2 className="card-h flex min-h-9 items-center">Left Google</h2>
          <Lines
            rows={d.left}
            id={(l) => l.path}
            icon={(l) => (
              <span
                className="map-tile is-key"
                data-stop={tileOf(d.pages.find((p) => p.path === l.path)?.stage ?? null)}
              />
            )}
            name={(l) => l.path}
            first={4}
            cols={[{ key: 'at', w: 62, get: (l) => shortDate(l.at).replace(/ \d{4}$/, '') }]}
            onOpen={(l) => flip(l.path)}
            isOpen={(l) => open === l.path}
            side={(l) => <CopyPrompt icon id={l.path} text={lost(l)} label="Put it right" />}
            body={(l) => (
              <p className="fade-in px-1.5 pb-4 pt-1 text-[16px] leading-relaxed text-ink-2 sm:px-2.5">
                {l.why || 'Google let it go'}
                {l.release
                  ? `. Right after your release “${l.release.says}”, ${shortDate(l.release.at)}.`
                  : `, between ${shortDate(l.from)} and ${shortDate(l.at)}.`}
              </p>
            )}
          />
        </>
      )}
      {d.held.length > 0 && (
        <>
          <h2 className={`card-h flex min-h-9 items-center ${d.left.length ? 'mt-3' : ''}`}>Held back</h2>
          <Lines
            rows={d.held}
            id={(h) => h.says}
            icon={(h) => <span className="map-tile is-key" data-stop={tileOf(h.stage)} />}
            name={(h) => h.says}
            wrap
            first={5}
            cols={[
              {
                key: 'n',
                w: 40,
                strong: true,
                get: (h) => h.n.toLocaleString('en-US'),
                title: (h) => (h.n === 1 ? '1 page' : `${h.n} pages`),
              },
            ]}
            onOpen={(h) => flip(h.says)}
            isOpen={(h) => open === h.says}
            side={(h) => <CopyPrompt icon id={h.says} text={held(h)} label="Put it right" />}
            body={(h) => (
              <ul className="fade-in space-y-1 px-1.5 pb-4 pt-1 text-[15px] text-ink-2 sm:px-2.5">
                {h.pages.slice(0, 12).map((p) => (
                  <li key={p} className="truncate">
                    {p}
                  </li>
                ))}
                {h.n > 12 && <li className="text-muted">and {(h.n - 12).toLocaleString('en-US')} more</li>}
              </ul>
            )}
          />
        </>
      )}
    </section>
  );
}

/**
 * What the pages Google kept have that the others don't, on this site (server: getfound/gate.ts): two rows of
 * the same tiles, the kept ones filled, so the difference is seen before it is read.
 */
function Gate({ g }: { g: NonNullable<MapData['gate']> }) {
  const [open, setOpen] = useState(false);
  const need = (p: (typeof g.pages)[number]) =>
    p.from?.length ? (
      <>link from {p.from.join(', ')}</>
    ) : p.twin ? (
      <>
        {p.twin.share}% is also on {p.twin.path}
      </>
    ) : g.what === 'words' && p.has !== null ? (
      <>{p.has.toLocaleString('en-US')} words</>
    ) : null;
  const more = g.pages.some((p) => need(p));
  return (
    <div
      className="min-w-0 max-lg:border-t max-lg:border-[var(--border)] max-lg:pt-4 lg:border-l lg:border-[var(--border)] lg:pl-10"
      data-gate={g.what}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 text-[16px] font-semibold leading-snug">
          {g.says}{' '}
          <span className="inline-flex align-middle">
            <InfoTip>From your own pages so far. It isn't a rule of Google's.</InfoTip>
          </span>
        </h3>
        {g.pages.length > 0 && <CopyPrompt icon id="gate" text={g.job} label="Put them right" className="-mt-2" />}
      </div>
      <dl className="mt-3 space-y-3">
        {([g.with, g.without] as const).map((side, i) => {
          // Up to 40 tiles a row; past that each stands for several, and the numbers say how many.
          const per = Math.max(1, Math.ceil(Math.max(g.with.of, g.without.of) / 40));
          const all = Math.max(1, Math.round(side.of / per));
          const kept = Math.round(side.kept / per);
          return (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5">
              <dt className="text-[15px]">{g.sides[i]}</dt>
              <dd className="tnum text-[15px]">
                <span className="font-semibold">{side.kept.toLocaleString('en-US')}</span>{' '}
                <span className="text-muted">of {side.of.toLocaleString('en-US')}</span>
              </dd>
              <dd className="col-span-2 flex flex-wrap gap-[3px]" aria-hidden="true">
                {Array.from({ length: all }, (_, k) => (
                  <span key={k} className="map-tile is-key" data-stop={k < kept ? 3 : 'out'} />
                ))}
              </dd>
            </div>
          );
        })}
      </dl>
      {more && (
        <>
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="press mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg text-[15px] font-medium text-muted hover:text-ink"
          >
            {g.pages.length === 1 ? 'The page to fix' : `The ${g.pages.length} pages to fix`}{' '}
            <Icon
              name="chevronDown"
              size={15}
              className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
            />
          </button>
          {open && (
            <ul className="fade-in mt-1 space-y-2 border-l-2 border-[var(--hover)] pl-4 text-[15px]">
              {g.pages.slice(0, 12).map((p) => (
                <li key={p.path} className="break-words">
                  <span className="font-medium">{p.path}</span> <span className="text-muted">{need(p)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
