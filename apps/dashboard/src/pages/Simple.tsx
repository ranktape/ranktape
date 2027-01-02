import { Fragment, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { useData, type Checklist, type Insight, type Overview, type Row } from '../api';
import { AddressStrip } from '../components/Addresses';
import { Columns } from '../components/Columns';
import { Deck } from '../components/Deck';
import { Hero, type HeroTile } from '../components/Hero';
import { HomeEarth } from '../components/HomeEarth';
import { Icon } from '../components/icons';
import { Sign } from '../components/Sign';
import { DimIcon } from '../components/logos';
import { openGroup, openPayments } from '../components/open';
import { SearchAlarm } from '../components/SearchAlarm';
import { AskAiButton } from '../components/setup';
import { ClimbCard, type Platforms } from '../components/standing';
import { Spinner } from '../components/ui';
import { useApp } from '../context';
import { THAN } from '../dayline';
import { compact, money } from '../format';
import { usePhone } from '../media';
import { useOnscreen, type Onscreen } from '../onscreen';
import { statsQuery } from '../router';
import { DayOne, InsightDrawer, nextStep, pickTiles, SubjectIcon, TrackingAlarm } from './Home';

/**
 * Simple: nearly no words (simple.ts). Five numbers, one picture, one job, and under them only what belongs
 * to the number that is pressed: where people come from, what they look at and the Earth; the stairs to first
 * place; the AIs; where the money came from. A picture or a logo stands where a word would: the word shows
 * when somebody points at it, and a screen reader always says it. Every number is the same one Pro shows,
 * from the same question to the server.
 */
export function Simple() {
  const { canEdit, base, qs, setPro } = useApp();
  const phone = usePhone();
  const first = useData<Overview>(`${base}/overview?${qs}`);
  const dayOne = first.data?.first_visit_at === null;
  const known = first.data !== null || Boolean(first.error);
  const world = (
    <section
      className={`card rise p-2.5 ${phone ? 'h-full' : ''}`}
      style={{ '--i': 4 } as CSSProperties}
      aria-label="Where they are"
    >
      <HomeEarth bare fill={phone} />
    </section>
  );
  const under = (at: HeroTile) => {
    if (!known || dayOne) return null;
    if (at === 'domain') return <ClimbCard key="rings" part="rings" />;
    if (at === 'google') return <ClimbCard key="road" part="road" bare />;
    if (at === 'ai') return <Helpers key="ai" />;
    if (at === 'money') return <Earned key="money" />;
    return phone ? (
      <Deck
        key="deck"
        id="simple"
        tall={372}
        cards={[
          { key: 'sources', label: 'Where they come from', icon: 'links', card: <Sources /> },
          { key: 'pages', label: 'What they look at', icon: 'note', card: <Pages /> },
          { key: 'world', label: 'Where they are', icon: 'globe', card: world },
        ]}
      />
    ) : (
      <Fragment key="all">
        <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-2">
          <Sources />
          <Pages />
        </div>
        {world}
      </Fragment>
    );
  };
  return (
    <div className="space-y-4 sm:space-y-5" data-simple>
      {canEdit && <TrackingAlarm />}
      {canEdit && <AddressStrip />}
      <SearchAlarm />
      {dayOne ? (
        <DayOne />
      ) : (
        <Hero>
          {(at) => (
            <>
              {known && <Next />}
              {under(at)}
            </>
          )}
        </Hero>
      )}
      {known && !dayOne && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setPro(true)}
            aria-label="Show everything"
            className="round-more press"
            data-name="Everything"
          >
            <Icon name="chevronDown" size={22} strokeWidth={2.25} />
          </button>
        </div>
      )}
    </div>
  );
}

/** The one job worth doing now, and beside it the next step of the setup while there is one. */
function Next() {
  const { base, qs, site, canEdit } = useApp();
  const phone = usePhone();
  const q = useData<Insight[]>(`${base}/insights?${qs}`);
  const [open, setOpen] = useState<Insight | null>(null);
  const key = `rt_setup_hidden_${site.id}`;
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1');
  const list = useData<Checklist>(hidden || !canEdit ? null : `${base}/checklist`);
  const step = list.data?.tracking ? nextStep(list.data, false) : null;
  const it = q.data ? pickTiles(q.data)[0] : undefined;
  const todo = it && it.kind !== 'win' && it.fix;
  if (!q.data && !q.error) return <div className="h-[92px]" aria-hidden />;
  if (!it && !step) return null;
  return (
    <div className={`grid grid-cols-1 gap-4 sm:gap-5 ${it && step ? 'lg:grid-cols-[1.9fr_1fr]' : ''}`}>
      {it && (
        <section
          className="card rise flex items-center gap-3 p-3 sm:p-4"
          style={{ '--i': 1 } as CSSProperties}
          data-guide="noticed"
          aria-label={todo ? 'Do this next' : 'Good news'}
        >
          <button
            type="button"
            onClick={() => setOpen(it)}
            className="press group flex min-w-0 flex-1 items-center gap-3.5 rounded-xl p-1 text-left"
            aria-label={`${it.title}. See why`}
          >
            <SubjectIcon subject={it.subject} size={48} />
            <span className="min-w-0 flex-1 text-[18px] font-semibold leading-tight tracking-[-0.015em] sm:text-[20px]">
              {it.short ?? it.title}
            </span>
          </button>
          {todo && canEdit && (
            <AskAiButton short icon={phone} request={`On ${site.domain}: ${it.title}. ${it.detail} ${it.fix}`} />
          )}
        </section>
      )}
      {step && (
        <section
          className="card rise flex items-center gap-2 p-3 sm:p-4"
          style={{ '--i': 2 } as CSSProperties}
          aria-label="Setting up"
        >
          <button
            type="button"
            onClick={step.go}
            className="press flex min-w-0 flex-1 items-center gap-3.5 rounded-xl p-1 text-left"
          >
            {step.ring}
            <span className="truncate text-[17px] font-semibold tracking-[-0.01em]">{step.label}</span>
          </button>
          <button
            type="button"
            aria-label="Hide setup"
            title="Hide"
            className="press grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
            onClick={() => {
              localStorage.setItem(key, '1');
              setHidden(true);
            }}
          >
            <Icon name="x" size={16} />
          </button>
        </section>
      )}
      <InsightDrawer it={open} onClose={() => setOpen(null)} currency={site.currency} />
    </div>
  );
}

/**
 * Cards beside each other are as tall as each other: on a computer two of them, on a phone the three of the
 * deck.
 */
const useHigh = () => (usePhone() ? 340 : 264);
const Waits = ({ h }: { h: number }) => (
  <div className="grid place-items-center text-muted" style={{ height: h }}>
    <Spinner />
  </div>
);
/**
 * A list of what there isn't: a picture of nothing says it without a word, and the word is there for who
 * can't see it.
 */
const Nothing = ({ h, icon }: { h: number; icon: string }) => (
  <div className="grid place-items-center text-faint" style={{ height: h }}>
    <Icon name={icon} size={34} />
    <span className="sr-only">Nothing in these dates</span>
  </div>
);

/** Logos in a row, a column over each, with what it gained and lost. */
function Logos({
  rows,
  label,
  icon,
  hue,
  format = compact,
  pic,
  onPick,
  near,
}: {
  rows: Array<{ key: string; now: number; before: number | null }> | null;
  label: string;
  icon: string;
  hue?: string;
  format?: (n: number) => string;
  pic: (key: string) => ReactNode;
  onPick?: (key: string) => void;
  near: Ref<HTMLElement>;
}) {
  const { route } = useApp();
  const high = useHigh();
  return (
    <section
      ref={near}
      className="card rise relative p-3 sm:p-4"
      style={{ '--i': 2 } as CSSProperties}
      aria-label={label}
    >
      {!rows ? (
        <Waits h={high} />
      ) : !rows.length ? (
        <Nothing h={high} icon={icon} />
      ) : (
        <Columns
          columns={rows.map((r) => ({ ...r, last: r.key, label: '', title: r.key, pic: pic(r.key) }))}
          height={high}
          hue={hue}
          format={format}
          name={label}
          than={THAN[route.period]}
          onPick={onPick}
        />
      )}
    </section>
  );
}

const useSources = (where: Onscreen | null) => {
  const { base, route } = useApp();
  return useData<Row[]>(
    `${base}/breakdown?${statsQuery(route, { dim: 'source', limit: '100', compare: '1' })}`,
    undefined,
    where,
  ).data;
};

/** Where people come from. */
function Sources() {
  const near = useOnscreen<HTMLElement>('sources');
  const rows = useSources(near.where);
  return (
    <Logos
      near={near.ref}
      label="Where they come from"
      icon="links"
      rows={
        rows &&
        rows
          .filter((r) => r.visitors > 0)
          .slice(0, 6)
          .map((r) => ({ key: r.name, now: r.visitors, before: r.before ?? null }))
      }
      pic={(source) => <DimIcon dim="source" value={source} size={22} />}
      onPick={(source) => openGroup('source', source)}
    />
  );
}

/** Where the money came from. */
function Earned() {
  const { site } = useApp();
  const near = useOnscreen<HTMLElement>('earned');
  const rows = useSources(near.where);
  return (
    <Logos
      near={near.ref}
      label="Where the money came from"
      icon="money"
      hue="var(--bar-money)"
      format={(n) => money(n, site.currency, { compact: true })}
      rows={
        rows &&
        rows
          .filter((r) => r.revenue > 0)
          .sort((a, b) => b.revenue - a.revenue)
          .slice(0, 6)
          .map((r) => ({ key: r.name, now: r.revenue, before: null }))
      }
      pic={(source) => <DimIcon dim="source" value={source} size={22} />}
      onPick={(source) => openPayments('source', source)}
    />
  );
}

/** Which AIs send people. */
function Helpers() {
  const { base, route } = useApp();
  const near = useOnscreen<HTMLElement>('helpers');
  const d = useData<Platforms>(`${base}/platforms?${statsQuery(route, {})}`, undefined, near.where).data;
  return (
    <Logos
      near={near.ref}
      label="Which AIs send people"
      icon="ai"
      rows={
        d &&
        d.each
          .filter((x) => x.people > 0)
          .slice(0, 6)
          .map((x) => ({ key: x.name, now: x.people, before: d.all.before > 0 ? x.before : null }))
      }
      pic={(name) => <DimIcon dim="ai_engine" value={name} size={22} />}
      onPick={(name) => openGroup('ai_engine', name)}
    />
  );
}

/** What they look at: each page on a bar as long as the people who opened it. */
function Pages() {
  const { base, route } = useApp();
  const high = useHigh();
  const near = useOnscreen<HTMLElement>('opened');
  const d = useData<Row[]>(
    `${base}/breakdown?${statsQuery(route, { dim: 'page', limit: '100', compare: '1' })}`,
    undefined,
    near.where,
  );
  const rows = (d.data ?? []).filter((r) => r.visitors > 0).slice(0, 5);
  const most = Math.max(1, ...rows.map((r) => r.visitors));
  return (
    <section
      ref={near.ref}
      className="card rise p-3 sm:p-4"
      style={{ '--i': 3 } as CSSProperties}
      aria-label="What they look at"
    >
      {!d.data ? (
        <Waits h={high} />
      ) : !rows.length ? (
        <Nothing h={high} icon="note" />
      ) : (
        <div className="flex flex-col justify-between" style={{ height: high }}>
          {rows.map((r, i) => (
            <button
              key={r.name}
              type="button"
              onClick={() => openGroup('page', r.name)}
              className="sp press"
              aria-label={`${r.name}: ${r.visitors} visitors`}
            >
              <span className="sp-bar">
                <i style={{ width: `${Math.max(3, (r.visitors / most) * 100)}%`, '--i': i } as CSSProperties} />
                <span className="truncate">{r.name}</span>
              </span>
              <b className="tnum">{compact(r.visitors)}</b>
              <span className="flex w-[52px] shrink-0 justify-end">
                {r.before !== undefined && r.before !== null && <Sign now={r.visitors} before={r.before} small />}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
