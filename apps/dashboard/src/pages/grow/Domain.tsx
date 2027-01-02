import { useEffect, useState, type FormEvent } from 'react';
import { mapMonths, type DomainView, type KeptDomain, type NextLink, type OneLink } from '@ranktape/shared/src/domain';
import { strengthAt } from '@ranktape/shared/src/tape';
import type { Recommend } from '@ranktape/engine/traffic';
import { getJSON, useData } from '../../api';
import { useApp } from '../../context';
import { compact, money, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { setParams } from '../../router';
import { Icon } from '../../components/icons';
import { CountUp } from '../../components/kit';
import { Lines } from '../../components/Lines';
import { SiteIcon } from '../../components/logos';
import { Panes, type PaneDef } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { Button, InfoTip, Spinner } from '../../components/ui';
import { PerformanceCard } from './Performance';
import { Tape, type OnTape } from './Tape';
import { RoadCard } from './RoadCard';
import { reach } from './tapeMarks';
import { Item, useItems } from './TrafficOutside';
import { BTN, ShowAll } from './trafficKit';

/**
 * The domain: how many people it brings (Performance.tsx), and how strong it is. One tape measure of the
 * whole web says where it stands and what each next link would do; under it the next links to get, and by
 * name who makes it strong today.
 */

type Next = NextLink & { item: Recommend };

const at = (place: number) => `#${place.toLocaleString('en-US')}`;
const websites = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'website links' : 'websites link'}`;
/** wikipedia.org goes by its name. */
const KNOWN: Record<string, string> = {
  'wikipedia.org': 'Wikipedia',
  'producthunt.com': 'Product Hunt',
  'indiehackers.com': 'Indie Hackers',
};

function What({ d }: { d: KeptDomain }) {
  return (
    <InfoTip>
      Your place among all websites, from the public map of who links to whom ({mapMonths(d.map)}). A link from a strong
      website that links to few others counts most. New links are looked for every day, last {timeAgo(d.at)}. Google
      uses no such number.
    </InfoTip>
  );
}

/**
 * How many places it gained or lost: in a week, or by what came after the map while it has been watched for
 * less.
 */
function Moved({ d, week }: { d: KeptDomain; week: number | null }) {
  const now = d.now.place;
  if (now === null) return null;
  const places = (from: number, than: string) => (
    <Sign now={from} before={now} as={from - now} than={from === now ? 'the same as a week ago' : than} />
  );
  if (week !== null) return places(week, 'places in a week');
  const young = d.found.filter((f) => f.state === 'there' && f.share > 0).length;
  if (young && d.base.place === null) return <span className="badge badge-good">Your first place</span>;
  if (young && d.base.place !== null && d.base.place > now)
    return places(d.base.place, young === 1 ? 'places, from 1 new link' : `places, from ${young} new links`);
  // Every website moves a little when the map is drawn again: only more than the others did is said.
  const map = d.past.find((p) => p.place !== null);
  return map && (d.move === 'up' || d.move === 'down') ? places(map.place!, 'places since the last map') : null;
}

interface Maker {
  host: string;
  part: number;
  place: number | null;
  gives?: number;
  since?: number;
  gone?: boolean;
}
/** Who gives it its strength: each one's part, and who came from there. */
function Makers({ d, currency }: { d: KeptDomain; currency: string }) {
  const { from, rest } = d.now;
  const rows: Maker[] = [
    ...d.found.filter((f) => f.state === 'gone').map((f) => ({ host: f.host, part: 0, place: f.place, gone: true })),
    ...from,
  ];
  const max = Math.max(...from.map((f) => f.part), 1);
  const few = (n: number) => (n < 1 ? '<1%' : `${Math.round(n)}%`);
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="Who makes you strong">
      <header className="mb-2 flex h-9 items-center gap-1">
        <h2 className="card-h">Who makes you strong</h2>
        {rest.many > 0 && (
          <InfoTip>
            {rest.many.toLocaleString('en-US')} more give {rest.part < 1 ? 'less than 1' : Math.round(rest.part)}%
            together.
          </InfoTip>
        )}
      </header>
      <Lines
        rows={rows}
        id={(r) => r.host}
        name={(r) => (r.gone ? <s className="text-muted">{r.host}</s> : r.host)}
        icon={(r) => <SiteIcon domain={r.host} size={22} />}
        bar={(r) => (r.part / max) * 100}
        first={7}
        title={(r) =>
          r.place === null
            ? undefined
            : `${at(r.place)} of all websites${r.gives ? `. It links to ${r.gives.toLocaleString('en-US')} websites` : ''}`
        }
        onOpen={(r) => window.open(`https://${r.host}/`, '_blank', 'noreferrer')}
        cols={[
          {
            key: 'people',
            w: 62,
            get: (r) =>
              d.sent[r.host]?.people ? (
                <span className="inline-flex items-center gap-1">
                  <Icon name="visitors" size={15} className="text-muted" />
                  {compact(d.sent[r.host]!.people)}
                </span>
              ) : (
                ''
              ),
            title: (r) =>
              d.sent[r.host]
                ? `People it sent in 28 days${d.sent[r.host]!.money > 0 ? `, and ${money(d.sent[r.host]!.money, currency, { compact: true })} from them` : ''}`
                : undefined,
          },
          {
            key: 'part',
            w: 48,
            strong: true,
            get: (r) =>
              r.gone ? (
                <span className="badge badge-bad">Gone</span>
              ) : r.since ? (
                <span className="text-up-good" title="A new link">
                  {few(r.part)}
                </span>
              ) : (
                few(r.part)
              ),
          },
        ]}
        empty="Your first link shows up here."
      />
    </section>
  );
}

/** What the tape is told about a link that was asked about, and what is said of it here. */
function verdict(l: OneLink): string {
  if (l.is === 'new') return `It would bring you to ${at(l.then!.place)}.`;
  if (l.is === 'there')
    return `It links to you already: ${l.part! < 1 ? 'less than 1' : Math.round(l.part!)}% of your strength.${l.then ? ` Without it you'd be ${at(l.then.place)}.` : ''}`;
  if (l.is === 'hides')
    return "The map can't see links posted there, so nobody can say what one is worth. Go there for the people.";
  return "The map hasn't met this website, so its link would change nothing we could count.";
}

/**
 * Somebody offers a link, or the owner wonders: the website is typed, and the tape goes to where its link
 * would bring them.
 */
function AnyLink({ base, onAnswer }: { base: string; onAnswer: (l: OneLink | null) => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [says, setSays] = useState<{ text: string; bad?: boolean } | null>(null);
  const phone = usePhone();
  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!typed.trim() || busy) return;
    setBusy(true);
    try {
      const l = await getJSON<OneLink>(`${base}/grow/domain/link?from=${encodeURIComponent(typed.trim())}`);
      setSays({ text: verdict(l) });
      onAnswer(l);
    } catch (err) {
      setSays({ text: (err as Error).message, bad: true });
      onAnswer(null);
    }
    setBusy(false);
  };
  return (
    <form onSubmit={ask} className="mt-3" aria-label="What a link is worth">
      <div className="flex items-center gap-2.5 rounded-[14px] bg-[var(--sunken)] p-1.5 pl-3.5 focus-within:shadow-[0_0_0_2px_var(--ink)]">
        <Icon name="links" size={18} className="shrink-0 text-muted" />
        <input
          id="any-link"
          aria-label="A website that offers you a link"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          maxLength={200}
          placeholder={phone ? 'What is a link worth?' : 'What is a link worth? theirsite.com'}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          className="bare-input min-w-0 flex-1 bg-transparent text-[16px] outline-none"
        />
        <button
          type="submit"
          disabled={!typed.trim() || busy}
          aria-label="See what it's worth"
          title="See what it's worth"
          className="press grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-s1 text-on-s1 disabled:opacity-25"
        >
          {busy ? <Spinner /> : <Icon name="arrowRight" size={18} />}
        </button>
      </div>
      <p className={`text-[16px] ${says ? 'mt-2.5' : ''} ${says?.bad ? 'text-down-bad' : 'text-ink-2'}`} role="status">
        {says?.text}
      </p>
    </form>
  );
}

/** What to get next. Each row pulls the tape out to where its link would bring this domain. */
function GetNext({
  v,
  base,
  canEdit,
  onLook,
  onItem,
  onAnswer,
}: {
  v: DomainView<Next>;
  base: string | null;
  canEdit: boolean;
  onLook: (key: string | null) => void;
  onItem: ReturnType<typeof useItems>;
  onAnswer: (l: OneLink | null) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? v.next : v.next.slice(0, 6);
  const now = v.domain?.now.place ?? null;
  return (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="Links to get next">
      <header className="mb-2 flex h-9 items-center gap-1">
        <h2 className="card-h">Get these next</h2>
        {v.next.length > 0 && (
          <InfoTip>
            They link to your rivals and not to you. Each number is how many places that one link would bring you.
          </InfoTip>
        )}
      </header>
      {v.noRivals ? (
        <div className="grid justify-items-center gap-4 py-6">
          <Icon name="user" size={34} className="text-faint" />
          {canEdit ? (
            <Button
              variant="primary"
              onClick={() => setParams({ tab: 'rivals', section: null })}
              className={BTN}
              title="Name a rival, and we find who links to them and not to you"
            >
              Name my rivals
            </Button>
          ) : (
            <p className="text-[16px] text-muted">No rivals named yet.</p>
          )}
        </div>
      ) : !v.next.length ? (
        <p className="flex items-center justify-center gap-3 py-8 text-[16px] text-muted">
          {v.looking || v.state === 'working' ? (
            <>
              <Spinner /> Looking through your rivals' links
            </>
          ) : (
            'Nothing left to ask for. Name a bigger rival.'
          )}
        </p>
      ) : (
        <>
          <ul onMouseLeave={() => onLook(null)}>
            {shown.map((n) => (
              <Item
                key={n.host}
                r={n.item}
                canEdit={canEdit}
                onItem={onItem}
                onLook={(on) => onLook(on ? n.host : null)}
                tail={
                  now === null ? (
                    <b className="num text-[16px]">{at(n.then.place)}</b>
                  ) : (
                    <Sign
                      now={now}
                      before={n.then.place}
                      as={now - n.then.place}
                      than={`places: you'd be at ${at(n.then.place)}`}
                    />
                  )
                }
              />
            ))}
          </ul>
          {!all && v.next.length > shown.length && <ShowAll n={v.next.length} onClick={() => setAll(true)} />}
        </>
      )}
      {base && <AnyLink base={base} onAnswer={onAnswer} />}
    </section>
  );
}

/**
 * `linksFirst`: somebody who pressed "Backlinks" on the price page came for the links, and the growth stands
 * under them.
 */
export function DomainTab({ linksFirst = false }: { linksFirst?: boolean }) {
  const place = usePlace();
  const people: PaneDef = { key: 'people', label: 'Performance', icon: 'lineChart', body: <PerformanceCard /> };
  return (
    <div className="space-y-4">
      <Panes id="domain" panes={linksFirst ? [...place, people] : [people, ...place]} />
    </div>
  );
}

/**
 * Its place among all websites, and the links that make it: one part on a computer, three beside each other
 * on a phone.
 */
function usePlace(): PaneDef[] {
  const { base, site, canEdit, isDemo } = useApp();
  const phone = usePhone();
  const q = useData<DomainView<Next>>(`${base}/grow/domain`);
  const reload = q.reload;
  const [look, setLook] = useState<string | null>(null);
  const [asked, setAsked] = useState<OneLink | null>(null);
  // A fresh answer is what the tape says next, whatever was pressed on it before: a finger never leaves a
  // mark as a mouse does.
  const answered = (l: OneLink | null) => {
    setLook(null);
    setAsked(l);
  };
  const onItem = useItems(reload);
  const v = q.data;
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'domain' || m.type === 'linkmap' || m.type === 'traffic') reload();
  });
  // Without the live stream (a proxy that buffers) it still arrives.
  const waiting = v?.state === 'working' || v?.looking;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [waiting, reload]);

  const only = (body: PaneDef['body']): PaneDef[] => [{ key: 'place', label: 'Place', icon: 'globe', body }];
  if (!v)
    return only(
      q.error ? (
        <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>
      ) : (
        <section className="card h-[330px]" aria-busy="true" />
      ),
    );
  const d = v.domain;
  if (!d)
    return only(
      <section className="card rise p-4 sm:p-6" aria-label="Domain" aria-busy={v.state === 'working'}>
        <h2 className="card-h">
          {v.state === 'working'
            ? 'Finding your place on the web'
            : v.state === 'none'
              ? 'Not a public address'
              : 'No map here'}
        </h2>
        <p className="mt-1.5 max-w-[52ch] text-[16px] text-muted">
          {v.state === 'working'
            ? 'Among 126 million websites. A few seconds.'
            : v.state === 'none'
              ? `${site.domain} is on nobody's map. Add the website people open.`
              : "This server doesn't hold the map of the web yet."}
        </p>
        {v.state === 'working' && (
          <div className="mt-8">
            <Tape
              of={126e6}
              to={60}
              you={null}
              marks={[]}
              ghost={null}
              looked={null}
              onLook={() => {}}
              busy
              label="Being worked out"
            />
          </div>
        )}
      </section>,
    );

  const { now } = d;
  const strength = (place: number) => strengthAt(place, d.of);
  const you = now.place === null ? null : strength(now.place);
  const rivals = d.rivals.filter((r): r is typeof r & { place: number } => r.place !== null);
  const facts = (r: { place: number; links: number }) => `${at(r.place)}, ${websites(r.links)} to it`;
  const marks: OnTape[] = [
    ...(you === null ? [] : [{ key: 'you', name: 'You', host: site.domain, at: you, you: true, says: '' }]),
    ...rivals.map((r) => ({
      key: `rival:${r.host}`,
      name: r.name,
      host: r.host,
      at: strength(r.place),
      says: facts(r),
    })),
    // With nobody named yet, three everybody knows say what a place means.
    ...(rivals.length < 2
      ? (d.known ?? []).map((k) => ({
          key: `known:${k.host}`,
          name: KNOWN[k.host] ?? k.host,
          host: k.host,
          at: strength(k.place),
          says: at(k.place),
        }))
      : []),
  ];
  const to = reach([
    ...marks.map((m) => m.at),
    v.together?.strength ?? 0,
    asked?.then?.strength ?? 0,
    ...v.next.slice(0, 6).map((n) => n.then.strength),
  ]);
  const one = v.next.find((n) => n.host === look);
  const first = v.together ?? (v.next[0] ? { ...v.next[0].then, many: 1 } : null);
  const ghost = one
    ? { at: strength(one.then.place), says: `${at(one.then.place)} with ${one.item.where ?? one.host}` }
    : asked?.is === 'new'
      ? { at: strength(asked.then!.place), says: `${at(asked.then!.place)} with ${asked.host}` }
      : first
        ? {
            at: strength(first.place),
            says: `${at(first.place)} with ${first.many === 1 ? 'the first of these' : `these ${first.many}`}`,
          }
        : null;
  const past = d.past.find((p) => p.strength !== null);
  const tape = (
    <section className="card dt-pin px-4 pb-3 pt-5 sm:px-6 sm:pb-4" aria-label="The tape measure of the web">
      <Tape
        of={d.of}
        to={to}
        you={you}
        was={past?.place ? strength(past.place) : null}
        marks={marks}
        ghost={ghost}
        looked={look}
        onLook={setLook}
        label={`${now.place === null ? 'No place yet' : `You at ${at(now.place)}, strength ${now.strength} of 100`}. ${rivals.map((r) => `${r.name} at ${at(r.place)}`).join(', ')}`}
      />
    </section>
  );
  const head = (
    <section
      className="card rise dt-head !mb-0 p-4 pb-0 sm:p-6 sm:pb-0"
      aria-label="Domain"
      data-domain={now.place ?? 'none'}
    >
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Place on the web</h2>
        <What d={d} />
      </header>
      {now.place === null ? (
        <div className="stand">
          <span className="stand-now">
            <span className="num text-faint">#–</span>
          </span>
          <span className="stand-end">
            <Button variant="primary" onClick={() => setParams({ tab: 'launch', section: null })} className={BTN}>
              Get my first links
            </Button>
          </span>
        </div>
      ) : (
        <div className="stand">
          <span className="stand-now">
            <span className="num">
              <CountUp value={now.place} format={(n) => at(Math.round(n))} />
            </span>
            <Moved d={d} week={v.week} />
          </span>
          <span className="text-[16px] text-muted">of {compact(d.of)}</span>
          <span className="stand-end">
            <span className="steps-fact" title={`Strength ${now.strength} of 100`}>
              <Icon name="bolt" size={18} className="text-muted" />
              <b className="num">{now.strength}</b>
            </span>
            <span className="steps-fact" title={`${websites(now.links)} to you`}>
              <Icon name="links" size={18} className="text-muted" />
              <b className="num">{compact(now.links)}</b>
            </span>
          </span>
        </div>
      )}
    </section>
  );
  const road = <RoadCard base={base} own={site.domain} look={look} />;
  const next = (
    <GetNext
      v={v}
      base={isDemo ? null : base}
      canEdit={canEdit && !isDemo}
      onLook={setLook}
      onItem={onItem}
      onAnswer={answered}
    />
  );
  const makers = <Makers d={d} currency={site.currency} />;
  if (phone)
    return [
      {
        key: 'place',
        label: 'Place',
        icon: 'globe',
        body: (
          <>
            {head}
            {tape}
            {road}
          </>
        ),
      },
      // The tape says what each of them would do, so it stands over them here too.
      {
        key: 'next',
        label: 'Get next',
        icon: 'plus',
        body: (
          <>
            <div className="dt-alone">{tape}</div>
            {next}
          </>
        ),
      },
      { key: 'links', label: 'Your links', icon: 'links', body: makers },
    ];
  return only(
    <>
      {head}
      {tape}
      {road}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        {next}
        {makers}
      </div>
    </>,
  );
}
