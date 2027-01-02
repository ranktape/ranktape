import { Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useData, type Checklist, type Crawler, type Insight, type Overview as OverviewData, type Row } from '../api';
import { useApp } from '../context';
import { compact, money, plural, visitShare, goalBy } from '../format';
import { navigate, statsQuery, type View } from '../router';
import { rowLabel } from '../components/Breakdown';
import { LineButton, useLine } from '../components/nothing';
import {
  AllRows,
  BarRows,
  CountUp,
  HeaderButton,
  KindWord,
  PathChip,
  SeeAll,
  StepRing,
  TabCard,
  type RankRow,
  type SortBy,
} from '../components/kit';
import { BrandIcon, DeviceIcon, DimIcon, Flag, LogoTile, OrgIcon } from '../components/logos';
import { Deck } from '../components/Deck';
import { Panes } from '../components/Panes';
import { Hero, type HeroTile } from '../components/Hero';
import { ForecastCard } from '../components/ForecastCard';
import { HomeEarth } from '../components/HomeEarth';
import { JourneyCard } from '../components/Journey';
import { RingsCard } from '../components/RingsCard';
import { Checked, NormalBand } from '../components/Noticed';
import { CONE_MIN_DAYS } from '@ranktape/shared';
import { useAgent } from '../components/agent';
import { AskAiButton, type SetupStatus } from '../components/setup';
import { ClimbCard, PlatformsCard } from '../components/standing';
import { AddressStrip } from '../components/Addresses';
import { SearchAlarm } from '../components/SearchAlarm';
import { NewDoor, OldYear } from '../components/OldNumbers';
import { FirstLook, useLook } from '../components/FirstLook';
import { MoneyPath, pathDone } from '../components/MoneyPath';
import { Icon } from '../components/icons';
import { Simple } from './Simple';
import { Button, Drawer, LiveDot, Spinner } from '../components/ui';
import { openGroup, openPayments, PAYMENT_DIMS } from '../components/open';
import { PaymentGlance, PersonGlance, type Payment, type Visit } from '../components/visit';
import { page } from '../motion';
import { useLiveEvent } from '../live';
import { usePhone } from '../media';
import { inFirstMonth, newerThan } from '../newsite';
import { useOnscreen, type Onscreen } from '../onscreen';

const FirstStep = page(() => import('../components/FirstStep'));

/**
 * The dashboard: one page, read in seconds and without words. The top (components/Hero.tsx) is five numbers
 * with their signs and one picture. Under it what matters now: what we noticed, the climb on Google, who AI
 * sends, where people come from, what they look at, who they are, and the Earth. Everything else waits behind
 * one round key, and stays open for whoever opened it. Every card works the same way: tabs that open at once,
 * rows over slim bars with a sign, "See all" for the whole list. Pressing a row, a country on the Earth or a
 * face shows the people behind it at the side, each visit in one sentence (people.tsx); from there one press
 * narrows the whole page to it.
 */
export default function Home() {
  return useApp().pro ? <Everything /> : <Simple />;
}

const MORE_KEY = 'rt_dash_more';

/** Pro: every card we have. */
function Everything() {
  const { isShare, canEdit, base, qs, site } = useApp();
  const phone = usePhone();
  const first = useData<OverviewData>(`${base}/overview?${qs}`);
  const dayOne = first.data?.first_visit_at === null;
  // Until we know which it is, the cards wait: they never flash up and vanish.
  const known = first.data !== null || Boolean(first.error);
  const [more, setMore] = useState(() => localStorage.getItem(MORE_KEY) === '1');
  const key = useRef<HTMLButtonElement>(null);
  const flip = () => {
    localStorage.setItem(MORE_KEY, more ? '0' : '1');
    setMore(!more);
    // Folding up from far down the page: the key stays where the thumb is.
    if (more) requestAnimationFrame(() => key.current?.scrollIntoView({ block: 'center' }));
  };
  const full = known && !dayOne;
  const sources = (
    <ListCard
      i={2}
      tabs={[
        { key: 'source', label: 'Sources', dim: 'source' },
        { key: 'channel', label: 'Channels', dim: 'channel' },
        {
          key: 'utm_campaign',
          label: 'Campaigns',
          dim: 'utm_campaign',
          empty: 'Links with a campaign name show up here.',
        },
      ]}
      right={
        <HeaderButton icon="arrowRight" label="Every source and link" onClick={() => navigate({ view: 'sources' })} />
      }
    />
  );
  const pages = (
    <ListCard
      i={3}
      tabs={[
        { key: 'page', label: 'Pages', dim: 'page' },
        { key: 'entry_path', label: 'Entry pages', dim: 'entry_path' },
      ]}
    />
  );
  const world = (fill: boolean) => (
    <ListCard
      i={4}
      wide
      tabs={[
        { key: 'map', label: 'Earth', render: () => <HomeEarth fill={fill} /> },
        { key: 'country', label: 'Countries', dim: 'country' },
        { key: 'city', label: 'Cities', dim: 'city' },
      ]}
    />
  );
  const rest = (
    <>
      <ForecastCard waiting={newerThan(first.data?.first_visit_at, CONE_MIN_DAYS)} />
      <AiReadersCard />
      <DevicesCard wide />
      {!isShare && <JourneyCard />}
      {!isShare && !inFirstMonth(first.data?.first_visit_at, site.timezone) && <RingsCard />}
      {!isShare && <Shortcuts />}
    </>
  );
  const roundKey = (
    <div className="flex justify-center">
      <button
        ref={key}
        type="button"
        onClick={flip}
        aria-expanded={more}
        aria-label={more ? 'Show less' : 'Show more'}
        title={more ? 'Show less' : 'Show more'}
        className="round-more press"
        data-tour="more"
      >
        <Icon
          name="chevronDown"
          size={22}
          strokeWidth={2.25}
          className={`transition-transform duration-200 ${more ? 'rotate-180' : ''}`}
        />
      </button>
    </div>
  );

  /**
   * A phone: under the numbers stands only what belongs to the one that is pressed, so the page is never
   * long.
   */
  const under = (at: HeroTile) => {
    if (!full) return null;
    if (at === 'google') return <ClimbCard key="road" part="road" />;
    if (at === 'ai')
      return (
        <>
          <PlatformsCard key="platforms" />
          <AiReadersCard key="readers" />
        </>
      );
    if (at === 'domain')
      return (
        <>
          <ClimbCard key="rings" part="rings" />
          <Story key="story" />
        </>
      );
    if (at === 'money')
      return (
        <>
          {!isShare && canEdit && <PeopleCard key="paid" only="paid" />}
          <GoalsCard key="goals" wide={isShare} />
        </>
      );
    return (
      <>
        <Story key="story" />
        <Deck
          key="deck"
          id="home"
          cards={[
            { key: 'sources', label: 'Where they come from', icon: 'links', card: sources },
            { key: 'pages', label: 'What they look at', icon: 'note', card: pages },
            ...(isShare
              ? []
              : [{ key: 'people', label: 'Who they are', icon: 'visitors', card: <PeopleCard only="people" /> }]),
            { key: 'goals', label: 'What they do', icon: 'goals', card: <GoalsCard wide={isShare} /> },
            { key: 'world', label: 'Where they are', icon: 'globe', card: world(true) },
          ]}
        />
        {more && (
          <div key="rest" className="grid grid-cols-1 gap-4">
            {rest}
          </div>
        )}
        {roundKey}
      </>
    );
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {!isShare && canEdit && <TrackingAlarm />}
      {!isShare && canEdit && <AddressStrip />}
      {!isShare && <SearchAlarm />}
      {!isShare && canEdit && <SetupStrip />}
      {dayOne ? isShare ? <FirstVisit /> : <DayOne /> : <Hero>{phone ? under : undefined}</Hero>}
      {dayOne && !isShare && <OldYear />}
      {full && !phone && (
        <>
          <Story />
          <ClimbCard />
          <PlatformsCard />
          <div className="dash-grid grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-2">
            {sources}
            {pages}
            {!isShare && <PeopleCard />}
            <GoalsCard wide={isShare} />
            {world(false)}
            {more && rest}
          </div>
          {roundKey}
        </>
      )}
    </div>
  );
}

// day one: nobody has come yet

/**
 * Instead of ten empty cards, what we already know: what Google and ChatGPT see on the site
 * (components/FirstLook.tsx), the one line that starts the counting, and the one thing to fix first. It all
 * gives way the second the first visit lands.
 */
export function DayOne() {
  const { base, site, canEdit, isOwner } = useApp();
  const { look, now, reload } = useLook(base);
  const phone = usePhone();
  const read = !site.domain.endsWith('.local');
  const seen = read && (
    <FirstLook
      base={base}
      domain={site.domain}
      look={look}
      now={now}
      onAsk={reload}
      title={look?.unreachable ? `We couldn't open ${site.domain}` : 'What Google and ChatGPT see'}
      mayEdit={canEdit}
    />
  );
  const next = read && (
    <div className="grid content-start gap-4 lg:gap-5">
      {look?.first && look.score !== null && (
        <button
          type="button"
          onClick={() => navigate({ view: 'grow', params: { tab: 'fixes' } })}
          className="card press step-in group flex w-full items-start gap-3 p-5 text-left hover:bg-hover sm:p-6"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] text-muted">Fix this first</span>
            <span className="mt-1.5 block text-[20px] font-semibold leading-snug tracking-[-0.015em] [overflow-wrap:anywhere]">
              {look.first.what}
            </span>
          </span>
          {look.fixes > 1 && (
            <span
              className="tnum mt-0.5 shrink-0 text-[16px] font-medium text-muted"
              title={`${look.fixes - 1} more after it`}
            >
              +{look.fixes - 1}
            </span>
          )}
          <Icon
            name="chevronRight"
            size={18}
            className="mt-1 shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
          />
        </button>
      )}
      <Suspense fallback={null}>
        <div className="rise" style={{ '--i': 2 } as CSSProperties}>
          <FirstStep />
        </div>
      </Suspense>
      {isOwner && <NewDoor />}
    </div>
  );
  // A phone: three short screens beside each other. The one thing to do is the first.
  if (phone)
    return (
      <Panes
        id="day-one"
        panes={[
          { key: 'start', label: 'Start', icon: 'play', body: <FirstVisit /> },
          seen ? { key: 'seen', label: 'Google and AI', icon: 'eye', body: seen } : null,
          next ? { key: 'next', label: 'Next', icon: 'grow', body: next } : null,
        ]}
      />
    );
  return (
    <div
      className={`grid grid-cols-1 gap-5 ${read ? 'lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] lg:grid-rows-[auto_1fr]' : ''}`}
    >
      <div className={read ? 'lg:col-start-2 lg:row-start-1' : ''}>
        <FirstVisit />
      </div>
      {seen && (
        <div className="rise min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1" style={{ '--i': 1 } as CSSProperties}>
          {seen}
        </div>
      )}
      {next && <div className="lg:col-start-2 lg:row-start-2">{next}</div>}
    </div>
  );
}

function FirstVisit() {
  const { site, canEdit } = useApp();
  const line = useLine();
  const { looked, installed, blocked } = line;
  return (
    <section className="card rise p-5 sm:p-6">
      <div className="flex items-center gap-2 text-[16px] text-muted">
        <LiveDot on={!blocked} /> {blocked ? 'Nothing can arrive yet' : 'Waiting for your first visitor'}
      </div>
      <h2 className="mt-3 text-[26px] font-semibold leading-[1.15] tracking-[-0.03em]">
        {blocked
          ? 'Your website is blocking RankTape'
          : installed
            ? 'The script is on your site'
            : looked
              ? 'One line, and you see every visitor'
              : '\u00a0'}
      </h2>
      {canEdit && (
        <div className="mt-5 flex flex-wrap gap-2">
          <LineButton line={line} />
          <a
            href={`https://${site.domain}`}
            target="_blank"
            rel="noreferrer"
            className="press inline-flex h-11 items-center rounded-xl px-4 text-[16px] font-medium hover:bg-hover"
          >
            Open my site
          </a>
        </div>
      )}
      {!blocked && (
        <div className="mt-6 border-t border-line pt-5">
          <MoneyPath done={NOTHING_YET} />
        </div>
      )}
    </section>
  );
}

const NOTHING_YET = [false, false, false, false];

// setup progress (compact; disappears when done)

const STEPS: Array<{ key: keyof Checklist; label: string; view: View; params?: Record<string, string> }> = [
  { key: 'tracking', label: 'Install the script', view: 'settings', params: { tab: 'install' } },
  { key: 'payments', label: 'Connect payments', view: 'revenue', params: { tab: 'connect' } },
  { key: 'goals', label: 'Add a goal', view: 'goals' },
  { key: 'links', label: 'Make a tracked link', view: 'links' },
  { key: 'search', label: 'Connect Google', view: 'grow', params: { tab: 'connect' } },
  { key: 'ai', label: 'Connect your AI', view: 'settings', params: { tab: 'ai' } },
];
STEPS.filter((s) => s.key !== 'links');

/** What is left of setting up: how far it is, and the next step with the way there. null: all of it is done. */
export function nextStep(c: Checklist, basic: boolean): { label: string; ring: ReactNode; go: () => void } | null {
  const steps = STEPS;
  const next = steps.find((s) => !c[s.key]);
  if (!next) return null;
  return {
    label: next.label,
    ring: <StepRing done={steps.filter((s) => c[s.key]).length} total={steps.length} />,
    go: () => navigate({ view: next.view, params: next.params ?? {} }),
  };
}

/**
 * Tracking that worked and then broke (the tag left the site, or its security header now shuts RankTape out):
 * said first, in red, with who fixes it. A connected AI already has the job on its list; otherwise one tap
 * hands it over.
 */
export function TrackingAlarm() {
  const { base, site } = useApp();
  const q = useData<SetupStatus>(`${base}/setup`, 60_000);
  const { name } = useAgent();
  const lost = q.data?.tracking.broken ? q.data.todo?.find((t) => t.key === 'lost') : undefined;
  if (!lost) return null;
  return (
    <div className="rise flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[16px] bg-surface px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1">
        <div className="text-[17px] font-semibold tracking-[-0.01em] text-down-bad">
          {site.domain} stopped sending visits
        </div>
        <div className="mt-0.5 text-[15px] text-muted">
          RankTape's tag isn't on the site any more.{name ? ` ${name} puts it back the next time you talk to it.` : ''}
        </div>
      </div>
      {!name && <AskAiButton request={lost.ai ?? lost.text} quiet />}
    </div>
  );
}

function SetupStrip() {
  const { base, site } = useApp();
  const steps = STEPS;
  const key = `rt_setup_hidden_${site.id}`;
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1');
  const list = useData<Checklist>(hidden ? null : `${base}/checklist`);
  // The first sign-up, the first checkout: their goal has just made itself, and the stop on the way fills.
  useLiveEvent<{ type: string }>(hidden ? null : base, 'setup', (m) => m.type === 'found' && list.reload());
  const c = list.data;
  const done = c ? steps.filter((s) => c[s.key]).length : 0;
  // Until the first visit, the big card below already says this.
  const stands = c ? done < steps.length && c.tracking : null;
  // Whether it stood here last time is kept, so its room is there before it is and nothing under it jumps.
  const stood = `rt_setup_stood_${site.id}`;
  useEffect(() => {
    if (stands !== null) localStorage.setItem(stood, stands ? '1' : '0');
  }, [stood, stands]);
  if (!hidden && !c && !list.error && localStorage.getItem(stood) === '1')
    return <div className="h-[72px]" aria-hidden />;
  if (!c || hidden || !stands) return null;
  const next = steps.find((s) => !c[s.key])!;
  return (
    <div className="rise flex flex-wrap items-center gap-4 rounded-[16px] bg-surface px-4 py-3 sm:px-5">
      <StepRing done={done} total={steps.length} />
      <button
        type="button"
        onClick={() => navigate({ view: next.view, params: next.params ?? {} })}
        className="press group flex min-w-0 flex-1 items-center gap-2 text-left text-[17px] font-semibold tracking-[-0.01em]"
      >
        <span className="truncate">{next.label}</span>
        <Icon
          name="chevronRight"
          size={16}
          className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
        />
      </button>
      <button
        type="button"
        onClick={() => navigate({ view: 'funnels' })}
        className="press hidden rounded-xl px-1 py-1 hover:bg-hover md:block"
        title="Who came, signed up, opened the checkout and paid. It finds itself."
      >
        <MoneyPath done={pathDone(c)} className="w-[380px]" />
      </button>
      <button
        type="button"
        className="press grid h-7 w-7 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
        aria-label="Hide setup"
        title="Hide"
        onClick={() => {
          localStorage.setItem(key, '1');
          setHidden(true);
        }}
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

// 2. What's happening

export function SubjectIcon({ subject, size = 34 }: { subject?: Insight['subject']; size?: number }) {
  // Never an empty place: a finding about the whole site, or about one page, has a picture too.
  const inner = !subject ? (
    <Icon name="bolt" size={17} />
  ) : subject.dim === 'page' ? (
    <Icon name="note" size={17} />
  ) : subject.dim === 'country' ? (
    <Flag code={subject.value} size={18} />
  ) : subject.dim === 'device' ? (
    <DeviceIcon kind={subject.value} size={17} />
  ) : (
    <DimIcon dim={subject.dim} value={subject.value} size={17} />
  );
  return <LogoTile size={size}>{inner}</LogoTile>;
}

export function pickTiles(items: Insight[]): Insight[] {
  // Problems first (biggest money at stake), but always celebrate one win if there is one.
  const problems = items.filter((i) => i.kind !== 'win');
  const wins = items.filter((i) => i.kind === 'win');
  const out = [...problems.slice(0, wins.length ? 3 : 4), ...wins.slice(0, 1)];
  for (const i of items) if (out.length < 4 && !out.includes(i)) out.push(i);
  return out;
}

/**
 * What we noticed, four at a time: whose, what, and the number that proves it. Pressed, one says why and what
 * to do.
 */
function Story() {
  const { base, qs, site } = useApp();
  const insights = useData<Insight[]>(`${base}/insights?${qs}`);
  const [open, setOpen] = useState<Insight | null>(null);
  const [all, setAll] = useState(false);
  const items = insights.data ?? [];
  const phone = usePhone();
  const tiles = pickTiles(items).slice(0, phone ? 2 : 4);
  if (!insights.data) return <div className="h-[152px]" />;
  if (!tiles.length) return null;
  const left = items.length - tiles.length;
  return (
    <section
      className="card rise noted"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="What we noticed"
      data-tour="job"
      data-guide="noticed"
    >
      {tiles.map((it) => (
        <Found key={it.id} it={it} onOpen={() => setOpen(it)} />
      ))}
      {left > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="noted-more press tnum"
          aria-label={`${left} more ${left === 1 ? 'finding' : 'findings'}`}
        >
          +{left}
        </button>
      )}
      <InsightDrawer it={open} onClose={() => setOpen(null)} currency={site.currency} />
      <Drawer open={all} onClose={() => setAll(false)} title="Everything we found" width={560}>
        <div className="grid gap-1">
          {items.map((it) => (
            <Found
              key={it.id}
              it={it}
              onOpen={() => {
                setAll(false);
                setOpen(it);
              }}
            />
          ))}
        </div>
      </Drawer>
    </section>
  );
}

/** Red: something to fix. Green: going well. Blue: an idea. The sign on its picture says it too. */
const KIND = { warning: ['!', 'Fix'], win: ['✓', 'Going well'], opportunity: ['+', 'Idea'] } as const;

function Found({ it, onOpen }: { it: Insight; onOpen: () => void }) {
  const [sign, word] = KIND[it.kind];
  return (
    <button type="button" onClick={onOpen} className="noted-row press group" data-kind={it.kind}>
      <span className="noted-pic">
        <SubjectIcon subject={it.subject} size={42} />
        <i aria-hidden>{sign}</i>
        <span className="sr-only">{word}. </span>
      </span>
      <span className="min-w-0 flex-1 text-[17px] font-semibold leading-snug tracking-[-0.012em] line-clamp-2">
        {it.short ?? it.title}
      </span>
      {it.stat?.value && (
        <b className="num shrink-0 text-[24px]" title={it.stat.label}>
          {it.stat.value}
        </b>
      )}
    </button>
  );
}

export function InsightDrawer({
  it,
  onClose,
  currency,
}: {
  it: Insight | null;
  onClose: () => void;
  currency: string;
}) {
  const { site, canEdit } = useApp();
  return (
    <Drawer open={!!it} onClose={onClose} title={it ? (it.short ?? 'Finding') : ''} width={520}>
      {it && (
        <div className="space-y-5">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-3">
              <SubjectIcon subject={it.subject} size={44} />
              {it.subject?.dim === 'page' && <PathChip path={it.subject.value} />}
            </span>
            <KindWord kind={it.kind} />
          </div>
          <div>
            <div className="num text-[52px]">{it.stat?.value}</div>
            <div className="mt-2 text-sm text-ink-2">{it.stat?.label}</div>
          </div>
          {it.band && <NormalBand band={it.band} kind={it.kind} />}
          <p className="text-[17px] leading-relaxed">
            {it.title}. <span className="text-ink-2">{it.detail}</span>
          </p>
          {it.checks && <Checked checks={it.checks} />}
          {it.fix && (
            <div className="rounded-2xl bg-hover p-4">
              <div className="mb-1.5 text-[15px] font-medium text-muted">Do this</div>
              <p className="text-[16px] leading-relaxed">{it.fix}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2 empty:hidden">
            {it.fix && it.kind !== 'win' && canEdit && (
              <AskAiButton short request={`On ${site.domain}: ${it.title}. ${it.detail} ${it.fix}`} />
            )}
            {it.action && (
              <Button
                onClick={() => {
                  onClose();
                  navigate({
                    view: it.action!.view as View,
                    filters: it.action!.filters ?? {},
                    params: it.action!.params ?? {},
                  });
                }}
              >
                {it.action.label} →
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-muted empty:hidden">
            {it.impact ? (
              <span>If they bought as often as everyone else: {money(it.impact, currency)} more a month</span>
            ) : null}
            {it.confidence && (
              <span>
                {it.confidence === 'high'
                  ? 'Very likely real'
                  : it.confidence === 'medium'
                    ? 'Likely real'
                    : 'Worth a look'}
              </span>
            )}
          </div>
          {it.principle && <p className="text-[15px] text-muted">{it.principle}</p>}
        </div>
      )}
    </Drawer>
  );
}

// 3. Cards

function useLinkLabels(enabled: boolean) {
  const { base } = useApp();
  const links = useData<Array<{ id: string; label: string }>>(enabled ? `${base}/links?period=90d` : null);
  return useMemo(() => new Map((links.data ?? []).map((l) => [l.id, l.label])), [links.data]);
}

function useRows(dim: string | null, near?: Onscreen) {
  const { base, route } = useApp();
  // Every country fits in 250, and the Earth beside it asks exactly that: one trip for both.
  const q = dim ? statsQuery(route, { dim, limit: dim === 'country' ? '250' : '100', compare: '1' }) : null;
  const data = useData<Row[]>(q ? `${base}/breakdown?${q}` : null, undefined, near);
  const linkLabels = useLinkLabels(dim === 'link_id');
  const rows: RankRow[] = useMemo(() => {
    if (!dim) return [];
    return (data.data ?? [])
      .filter((r) => !(dim === 'link_id' && !r.name))
      .map((r) => {
        const label = rowLabel(dim, r.name, linkLabels);
        const text = typeof label === 'string' ? label : r.name;
        const isPath = dim === 'page' || dim === 'entry_path';
        return {
          key: r.name,
          label: isPath ? (
            <span className="font-mono text-[15px]">
              {r.name}
              {r.missing && <span className="ml-2 font-sans text-muted">not found</span>}
            </span>
          ) : (
            label
          ),
          icon: isPath || dim === 'utm_campaign' ? null : <DimIcon dim={dim} value={r.name} size={18} />,
          visitors: r.visitors,
          revenue: r.revenue,
          conversion: r.conversion_rate,
          before: r.before,
          text: `${text} ${r.name}`,
        };
      });
  }, [data.data, dim, linkLabels]);
  return { rows, loading: data.loading, ready: data.data !== null };
}

/**
 * Press a row (a source, a page, a country…): the people behind it open at the side. A share link can't see
 * people, so there it narrows the whole dashboard to that row instead.
 */
function useFocus() {
  const { route, isShare } = useApp();
  return (dim: string, value: string) =>
    isShare ? navigate({ filters: { ...route.filters, [dim]: value } }) : openGroup(dim, value);
}

interface CardTab {
  key: string;
  label: string;
  /** a ranked list of this dimension… */
  dim?: string;
  /** …or a picture of its own (kept alive once opened, so the Earth doesn't start over) */
  render?: () => ReactNode;
  empty?: ReactNode;
}

/**
 * Every card on the page works the same way: a few tabs, each ready the moment it's pressed, rows over soft
 * bars (press one to see only that), and "See all" for the whole list with more numbers.
 */
function ListCard({ tabs, i, wide = false, right }: { tabs: CardTab[]; i: number; wide?: boolean; right?: ReactNode }) {
  const { site, isShare, canEdit } = useApp();
  const focus = useFocus();
  const near = useOnscreen<HTMLElement>(tabs[0]!.key);
  const [tab, setTab] = useState(tabs[0]!.key);
  const [opened, setOpened] = useState(() => new Set([tabs[0]!.key]));
  const [sort, setSort] = useState<SortBy>('visitors');
  const [all, setAll] = useState(false);
  // A tab nobody has looked at costs nothing. Its list starts loading when the pointer or a finger reaches
  // the tabs, a moment before the press, so switching still doesn't wait.
  const [aiming, setAiming] = useState(false);
  const dims = tabs.flatMap((t) => (t.dim ? [t.dim] : []));
  const wanted = (dim: string | undefined) => {
    const k = tabs.find((x) => x.dim === dim)?.key;
    return dim && k && (aiming || k === tab || opened.has(k)) ? dim : null;
  };
  const l0 = useRows(wanted(dims[0]), near.where);
  const l1 = useRows(wanted(dims[1]), near.where);
  const l2 = useRows(wanted(dims[2]), near.where);
  const t = tabs.find((x) => x.key === tab) ?? tabs[0]!;
  const list = t.dim ? [l0, l1, l2][dims.indexOf(t.dim)] : undefined;
  const limit = 6;
  const hasMoney = (list?.rows ?? []).some((r) => (r.revenue ?? 0) > 0);
  // A row with money but no visits in these dates (a payment we couldn't tie to a visit, or one whose visit
  // came earlier) opens those payments: the people behind it would be an empty list.
  const press = (v: string) => {
    const r = list?.rows.find((x) => x.key === v);
    if (!isShare && canEdit && r && !r.visitors && r.revenue && PAYMENT_DIMS.has(t.dim!)) openPayments(t.dim, v);
    else focus(t.dim!, v);
  };
  const pick = (k: string) => {
    setTab(k);
    setOpened((o) => (o.has(k) ? o : new Set([...o, k])));
  };
  return (
    <TabCard
      tabs={tabs.map((x) => [x.key, x.label] as [string, ReactNode])}
      tab={tab}
      onTab={pick}
      near={near}
      onIntent={tabs.length > 1 && !aiming ? () => setAiming(true) : undefined}
      style={{ '--i': i } as CSSProperties}
      className={`${wide ? 'lg:col-span-2' : ''} ${list?.loading ? '[&_ul]:opacity-60' : ''}`}
      right={
        list && hasMoney ? (
          <>
            <HeaderButton
              icon="revenue"
              label={sort === 'revenue' ? 'Sorted by revenue' : 'Sort by revenue'}
              active={sort === 'revenue'}
              onClick={() => setSort(sort === 'revenue' ? 'visitors' : 'revenue')}
            />
            {right}
          </>
        ) : (
          right
        )
      }
    >
      {tabs.map((x) =>
        x.render && opened.has(x.key) ? (
          <div key={x.key} className={x.key === tab ? 'contents' : 'hidden'}>
            {x.render()}
          </div>
        ) : null,
      )}
      {list &&
        (!list.ready ? (
          <Loading />
        ) : (
          <>
            <BarRows
              rows={list.rows}
              currency={site.currency}
              sortBy={sort}
              limit={limit}
              onSelect={press}
              empty={t.empty}
            />
            {list.rows.length > 0 && <SeeAll n={list.rows.length} shown={limit} onClick={() => setAll(true)} />}
            <AllRows
              open={all}
              onClose={() => setAll(false)}
              title={t.label}
              rows={list.rows}
              currency={site.currency}
              onSelect={(v) => {
                press(v);
                // A share link narrows the page instead of opening people: nothing to come back to.
                if (isShare) setAll(false);
              }}
            />
          </>
        ))}
    </TabCard>
  );
}

// people: the last few visitors, each visit in one sentence

/**
 * Who came and what they did, and who paid and where from: press one to see their whole story right here.
 * `only`: one of the two, alone.
 */
function PeopleCard({ only }: { only?: 'people' | 'paid' }) {
  const { base, route, site, qs, canEdit } = useApp();
  const [tab, setTab] = useState<'people' | 'paid'>(only ?? 'people');
  // Only when there was money in these dates, and only for the team's members (single payments are theirs).
  const money_ = useData<OverviewData>(canEdit ? `${base}/overview?${qs}` : null).data?.current.revenue;
  const paidToo = canEdit && Boolean(money_) && only !== 'people';
  const showing = only ?? (paidToo ? tab : 'people');
  const near = useOnscreen<HTMLElement>(only === 'paid' ? 'paid' : 'people');
  const d = useData<{ total: number; sessions: Visit[] }>(
    only === 'paid' ? null : `${base}/sessions?${statsQuery(route, { sort: 'recent', limit: '6' })}`,
    30_000,
    near.where,
  );
  const pays = useData<{ payments: Payment[] }>(
    showing === 'paid' ? `${base}/payments?${statsQuery(route, { limit: '6' })}` : null,
    30_000,
    near.where,
  );
  const rows = d.data?.sessions ?? [];
  const paid = pays.data?.payments ?? [];
  return (
    <TabCard
      tabs={
        only === 'paid'
          ? [['paid', 'Who paid']]
          : paidToo
            ? [
                ['people', 'People'],
                ['paid', 'Who paid'],
              ]
            : [['people', 'People']]
      }
      tab={showing}
      onTab={setTab}
      near={near}
      style={{ '--i': 5 } as CSSProperties}
      right={
        showing === 'paid' ? (
          <HeaderButton icon="arrowRight" label="Every payment" onClick={() => openPayments()} />
        ) : (
          <HeaderButton icon="arrowRight" label="Every visit" onClick={() => navigate({ view: 'visitors' })} />
        )
      }
    >
      {showing === 'paid' ? (
        !pays.data ? (
          <Loading />
        ) : !paid.length ? (
          <Calm text="No payments in these dates." />
        ) : (
          <ul className="space-y-0.5">
            {paid.map((p) => (
              <li key={p.provider + p.tx_id}>
                <PaymentGlance p={p} currency={site.currency} />
              </li>
            ))}
          </ul>
        )
      ) : !d.data ? (
        <Loading />
      ) : !rows.length ? (
        <Calm text="No visits in these dates." />
      ) : (
        <ul className={`flex flex-1 flex-col ${rows.length > 4 ? 'justify-between' : ''}`}>
          {rows.map((s) => (
            <li key={s.session_id}>
              <PersonGlance s={s} currency={site.currency} />
            </li>
          ))}
        </ul>
      )}
    </TabCard>
  );
}

// AI companies: who reads the site, and how often

/**
 * Which AI companies read the site, most first. The people AI sends are above, in the platforms
 * (components/standing.tsx).
 */
function AiReadersCard({ wide = false }: { wide?: boolean }) {
  const { base, qs } = useApp();
  const near = useOnscreen<HTMLElement>('readers');
  const crawlers = useData<Crawler[]>(
    `${base}/ai-crawlers?${qs
      .split('&')
      .filter((p) => /^(period|from|to)=/.test(p))
      .join('&')}`,
    undefined,
    near.where,
  );
  const orgs = new Map<string, number>();
  for (const c of crawlers.data ?? []) orgs.set(c.org, (orgs.get(c.org) ?? 0) + c.hits);
  const rows: RankRow[] = [...orgs]
    .sort((a, b) => b[1] - a[1])
    .map(([org, hits]) => ({
      key: org,
      label: org,
      icon: <OrgIcon org={org} size={18} />,
      visitors: hits,
      hue: 'var(--c-ai)',
    }));
  return (
    <TabCard
      tabs={[['ai', 'AI readers']]}
      tab="ai"
      onTab={() => undefined}
      near={near}
      style={{ '--i': 6 } as CSSProperties}
      className={wide ? 'lg:col-span-2' : ''}
      right={<HeaderButton icon="arrowRight" label="What each one read" onClick={() => navigate({ view: 'crawls' })} />}
    >
      {!crawlers.data ? (
        <Loading />
      ) : !rows.length ? (
        <Calm text="No AI company has read your site in these dates." />
      ) : (
        <>
          <BarRows rows={rows} currency="" showMoney={false} limit={6} unit="reads" />
        </>
      )}
    </TabCard>
  );
}

// devices: phone or computer as one strip; then the systems and browsers, by their logos

function DevicesCard({ wide }: { wide: boolean }) {
  return (
    <ListCard
      i={5}
      // Forecast and the AI readers pair up above, so devices take a row; without the forecast they stand
      // beside the readers.
      wide={wide}
      tabs={[
        { key: 'device', label: 'Devices', render: () => <DeviceTab /> },
        { key: 'browser', label: 'Browsers', dim: 'browser' },
        { key: 'os', label: 'Systems', dim: 'os' },
      ]}
    />
  );
}

function DeviceTab() {
  const focus = useFocus();
  const dev = useRows('device');
  // Shares of visitors: money with no visit behind it has no device, and would only read "0% Unknown".
  const rows = dev.rows.filter((r) => r.visitors > 0);
  if (!dev.ready) return <Loading />;
  if (!rows.length) return <Calm text="No visits in these dates." />;
  return (
    <div className="flex flex-1 flex-col pb-1">
      <DeviceSplit rows={rows} onSelect={(k) => focus('device', k)} />
    </div>
  );
}

const DEVICE_SHADES = ['var(--q7)', 'var(--q5)', 'var(--q3)', 'var(--q2)'];

/** Phones, computers and tablets: one strip for how many, and under it what each is worth to you. */
function DeviceSplit({ rows, onSelect }: { rows: RankRow[]; onSelect: (key: string) => void }) {
  const total = rows.reduce((n, r) => n + r.visitors, 0) || 1;
  const top = rows.slice(0, 4);
  const sold = rows.some((r) => (r.conversion ?? 0) > 0);
  return (
    <div className="flex flex-1 flex-col gap-4 px-1 pt-1">
      <div className="flex h-5 gap-[3px] overflow-hidden rounded-full">
        {top.map((r, i) => (
          <button
            key={r.key}
            type="button"
            title={`${r.key}: ${Math.round((r.visitors / total) * 100)}%`}
            onClick={() => onSelect(r.key)}
            className="rt-part h-full min-w-[6px] rounded-[4px] hover:opacity-85"
            style={{ flexGrow: r.visitors, flexBasis: 0, background: DEVICE_SHADES[i] }}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {top.slice(0, 3).map((r, i) => (
          <button
            key={r.key}
            type="button"
            onClick={() => onSelect(r.key)}
            className="press group flex flex-col rounded-xl p-2 text-left hover:bg-hover"
          >
            <span className="flex items-center gap-2 text-[16px] font-medium">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DEVICE_SHADES[i] }} />
              <span className="shrink-0 text-ink-2">
                <DeviceIcon kind={r.key} size={16} />
              </span>
              <span className="truncate">{r.label}</span>
            </span>
            <span className="num mt-3 block text-[30px]">
              <CountUp value={Math.round((r.visitors / total) * 100)} format={(v) => `${v}%`} />
            </span>
            <span className="tnum mt-1.5 block text-[15px] text-muted">{plural(r.visitors, 'person', 'people')}</span>
            {sold && (
              <span className="tnum block text-[15px] text-muted">
                {r.conversion ? (
                  <>
                    <b className="font-semibold text-ink">{r.conversion}%</b> bought
                  </>
                ) : (
                  'nobody bought'
                )}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

// 4. Goals and events

interface GoalStat {
  id: string;
  name: string;
  completions: number;
  visitors: number;
  conversion_rate: number;
  total_value: number;
  before?: number | null;
}

function GoalsCard({ wide = false }: { wide?: boolean }) {
  const { site, base, qs } = useApp();
  const focus = useFocus();
  const [tab, setTab] = useState<'goals' | 'events'>('goals');
  const near = useOnscreen<HTMLElement>('goals');
  const goals = useData<{ visitors: number; goals: GoalStat[]; suggestions?: GoalIdea[] }>(
    tab === 'goals' ? `${base}/goals?compare=1&${qs}` : null,
    undefined,
    near.where,
  );
  const events = useData<Row[]>(
    tab === 'events' ? `${base}/breakdown?dim=event&limit=30&${qs}` : null,
    undefined,
    near.where,
  );
  const goalRows: RankRow[] = (goals.data?.goals ?? []).map((g) => ({
    key: g.id,
    label: g.name,
    note: g.conversion_rate > 0 ? `${g.conversion_rate}%` : undefined,
    visitors: g.completions,
    revenue: g.total_value,
    before: g.before,
    hint: `${g.completions.toLocaleString('en-US')} ${goalBy(g.completions, g.visitors, g.conversion_rate)}`,
  }));
  const eventRows: RankRow[] = (events.data ?? []).map((r) => ({
    key: r.name,
    label: r.name,
    visitors: r.pageviews,
    revenue: r.revenue,
  }));
  return (
    <TabCard
      tabs={[
        ['goals', 'Goals'],
        ['events', 'Events'],
      ]}
      near={near}
      tab={tab}
      onTab={setTab}
      className={wide ? 'lg:col-span-2' : ''}
      style={{ '--i': 7 } as CSSProperties}
      right={<HeaderButton icon="arrowRight" label="Open goals" onClick={() => navigate({ view: 'goals' })} />}
    >
      {tab === 'goals' &&
        (goals.data ? (
          <BarRows
            rows={goalRows}
            currency={site.currency}
            onSelect={(id) => focus('goal', id)}
            empty={<FirstGoal ideas={goals.data.suggestions ?? []} />}
          />
        ) : (
          <Loading />
        ))}
      {tab === 'events' &&
        (events.data ? (
          <BarRows
            rows={eventRows}
            currency={site.currency}
            onSelect={(n) => focus('event', n)}
            empty="No custom events yet."
          />
        ) : (
          <Loading />
        ))}
    </TabCard>
  );
}

interface GoalIdea {
  name: string;
  count: number;
  kind?: 'event' | 'page';
}

/** No goal yet: the question a goal answers, and what people already do here that could be one. */
function FirstGoal({ ideas }: { ideas: GoalIdea[] }) {
  const seen = ideas.filter((s) => !/^(pageview|Outbound)/i.test(s.name)).slice(0, 2);
  const go = () => navigate({ view: 'goals' });
  return (
    <div>
      <p className="text-[17px] font-semibold tracking-[-0.01em] text-ink">What counts as a win here?</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {seen.map((s) => (
          <button
            key={`${s.kind}:${s.name}`}
            type="button"
            onClick={go}
            className="press inline-flex h-10 max-w-[220px] items-center gap-2 rounded-full bg-hover px-4 text-[16px] font-medium text-ink"
          >
            <span className="truncate">{s.name}</span>
            <span className="tnum font-normal text-muted">{compact(s.count)}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={go}
          className="press inline-flex h-10 items-center gap-2 rounded-full bg-hover px-4 text-[16px] font-medium text-ink"
        >
          <Icon name="plus" size={15} /> Add a goal
        </button>
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="grid flex-1 place-items-center py-10 text-muted">
      <Spinner />
    </div>
  );
}

// 5. Money

interface RevenueData {
  currency: string;
  net: number;
  new: { n: number; amount: number };
  renewals: { n: number; amount: number };
  refunds: { n: number; amount: number };
  bySource: Array<{ channel: string; source: string; payments: number; amount: number }>;
  byProduct: Array<{ name: string; payments: number; renewals?: number; refunded?: number; amount: number }>;
  recent: Array<{
    provider: string;
    kind: string;
    name: string;
    amount_site: number;
    at: number;
    channel: string;
    source: string;
  }>;
  connected: Array<{ provider: string }>;
}

// 6. Friction (behavior)

interface BehaviorData {
  scores: {
    sessions: number;
    few_visits: boolean;
    frustrated: number;
    frustrated_pct: number;
    hesitating: number;
    hesitating_pct: number;
    high_intent: number;
    high_intent_pct: number;
  };
  pages: Array<{
    path: string;
    views: number;
    rage: number;
    dead: number;
    errors: number;
    friction_per_100: number;
    avg_scroll: number;
    avg_time_s: number;
  }>;
  vitals: Array<{ path: string; lcp_p75: number; samples: number }>;
  reading: Array<{ path: string; views: number; engaged: number; avg_scroll: number; avg_time_s: number }>;
}

function Calm({ text }: { text: string }) {
  return <div className="grid flex-1 place-items-center text-sm text-muted">{text}</div>;
}

// 8. Google Search and the site check

interface GscSummary {
  connected: boolean;
  available: boolean;
  service_email?: string | null;
  one_click?: boolean;
  property?: string | null;
  insights: {
    available: boolean;
    totals?: {
      clicks: number;
      impressions: number;
      ctr: number;
      position: number;
      previous: { clicks: number; impressions: number; ctr: number; position: number };
    };
    topQueries?: Array<{ query: string; clicks: number; position: number; impressions: number }>;
  } | null;
}

interface AuditSummary {
  score: number;
  pages: number;
  errors: number;
  warnings: number;
  notices: number;
  issues: Array<{ type: string; severity: 'error' | 'warning' | 'notice'; title: string; count: number }>;
}

// 5. Everything else, one press away

/**
 * One row instead of four more cards: what sells, how many got stuck, Google and the errors on your pages,
 * each one big number. Pressing one opens its own page, where the whole story is. What has no number yet is
 * not here: the page has asked for it further up, and once is enough.
 */
function Shortcuts() {
  const { site, base, qs } = useApp();
  // The last row of the page: four reports (behaviour alone is many questions), asked only when it comes
  // near.
  const near = useOnscreen<HTMLDivElement>();
  const rev = useData<RevenueData>(`${base}/revenue?${qs}`, undefined, near.where);
  const beh = useData<BehaviorData>(`${base}/behavior?${qs}`, undefined, near.where);
  const gsc = useData<GscSummary>(`${base}/gsc?${qs}&limit=1`, undefined, near.where);
  const audit = useData<{
    latest: { status: string; finished_at: number | null; summary: Partial<AuditSummary> | null } | null;
  }>(`${base}/audits`, 20_000, near.where);
  const product = rev.data ? [...rev.data.byProduct].sort((a, b) => b.amount - a.amount)[0] : undefined;
  const sc = beh.data?.scores;
  const g = gsc.data;
  const clicks = g?.connected && g.property ? g.insights?.totals?.clicks : undefined;
  const latest = audit.data?.latest;
  const broken = latest?.status === 'done' && typeof latest.summary?.errors === 'number' ? latest.summary.errors : null;
  const asked = [rev, beh, gsc, audit].every((x) => x.data || x.error);
  const tiles: Array<{
    key: string;
    icon: ReactNode;
    value: string;
    label: string;
    go: Parameters<typeof navigate>[0];
  }> = [
    ...(product
      ? [
          {
            key: 'money',
            icon: <Icon name="money" size={18} />,
            value: money(product.amount, site.currency, { compact: true }),
            label: `${product.name} sells most`,
            go: { view: 'revenue' as const },
          },
        ]
      : []),
    ...(sc?.sessions
      ? [
          {
            key: 'stuck',
            icon: <Icon name="behaviour" size={18} />,
            value: visitShare(sc.frustrated, sc.frustrated_pct, sc.sessions, sc.few_visits),
            label: 'got stuck or annoyed',
            go: { view: 'behaviour' as const },
          },
        ]
      : []),
    ...(clicks !== undefined
      ? [
          {
            key: 'google',
            icon: <BrandIcon name="Google" size={17} />,
            value: compact(clicks),
            label: 'clicks from Google',
            go: { view: 'seo' as const },
          },
        ]
      : []),
    ...(broken !== null
      ? [
          {
            key: 'errors',
            icon: <Icon name="audit" size={18} />,
            value: compact(broken),
            label: `${broken === 1 ? 'error' : 'errors'} on your pages`,
            go: { view: 'audit' as const },
          },
        ]
      : []),
  ];
  // One alone would be a wide box with little in it.
  if (asked && tiles.length < 2) return <div ref={near.ref} className="hidden" />;
  return (
    // Up to four across, and two on a phone: an odd one out takes the whole row, so no gap is left beside it.
    <div
      ref={near.ref}
      className={`grid min-h-[136px] grid-cols-2 gap-4 lg:col-span-2 max-xl:[&>*:last-child:nth-child(odd)]:col-span-2 ${tiles.length > 3 ? 'xl:grid-cols-4' : tiles.length === 3 ? 'xl:grid-cols-3' : ''}`}
    >
      {asked &&
        tiles.map((t) => (
          <Shortcut key={t.key} icon={t.icon} value={t.value} label={t.label} onClick={() => navigate(t.go)} />
        ))}
    </div>
  );
}

function Shortcut({
  icon,
  value,
  label,
  onClick,
}: {
  icon: ReactNode;
  value: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="card tile rise group flex min-h-[136px] min-w-0 flex-col p-4 text-left sm:p-5"
    >
      <span className="flex items-center justify-between">
        <LogoTile size={34}>
          <span className="text-ink-2">{icon}</span>
        </LogoTile>
        <Icon
          name="arrowRight"
          size={16}
          className="text-faint transition group-hover:translate-x-0.5 group-hover:text-ink"
        />
      </span>
      <span className="mt-auto block min-w-0 pt-4">
        <span className="num block truncate text-[30px]">{value}</span>
        <span className="mt-1 block truncate text-[15px] text-muted">{label}</span>
      </span>
    </button>
  );
}
