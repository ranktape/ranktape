import { Suspense, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { pulseValue, type NormalAnswer, type PulseMetric } from '@ranktape/shared';
import type { OldLine } from '@ranktape/shared/src/old/days';
import type { Performance } from '@ranktape/engine/performance';
import { useData, type Overview, type Row } from '../api';
import { useApp } from '../context';
import { averageMove, countMove, dayLine, moneyMove, shareMove, THAN } from '../dayline';
import { compact, countWhenFew, duration, money } from '../format';
import { useLiveEvent } from '../live';
import { usePhone } from '../media';
import { page } from '../motion';
import { stripsFit } from '../normal';
import { chooseOld, drawn, inDates, oldChoice, ownFrom, wantsOld } from '../old';
import { todayIn } from '../period';
import { around } from '../release';
import { navigate, statsQuery } from '../router';
import { DateKeys, FilterKey } from './controls';
import { DomainSteps } from './DomainSteps';
import { Gains } from './Gains';
import { GoogleMark } from './GoogleMark';
import { Icon } from './icons';
import { CountUp, HeaderButton } from './kit';
import { NormalStrip } from './NormalStrip';
import { OldKey } from './OldNumbers';
import { openGroup, openPayment, openPayments, openVisit } from './open';
import type { PulseData } from './PulseChart';
import { ReceiptButton } from './Receipt';
import { ShareKey } from './ShareKey';
import { Sign } from './Sign';
import type { Platforms } from './standing';
import { Spinner } from './ui';
import { WentLive } from './WentLive';

/**
 * The top of the dashboard, in Simple and in Pro: five big numbers, each with its sign, and under them one
 * picture. Press a number and the picture is its own; press it again and its whole screen opens. Every
 * picture speaks the same language (components/Columns.tsx): green was gained, an empty red outline was lost.
 * Simple leaves the names out: a picture stands for each. `children`: what stands under it, told which number
 * is pressed. On a phone, and in Simple, that is only what belongs to it.
 */
export type HeroTile = 'domain' | 'visitors' | 'google' | 'ai' | 'money' | 'views';

const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};
/**
 * How wide a number is, in its own font size: a figure takes 0.63 of it, a comma, a point or a space 0.29. So
 * "$9,999" on the smallest phone is drawn a little smaller instead of losing its last figure.
 */
const ems = (text: string) => [...text].reduce((n, c) => n + (/[.,\s\u00a0]/.test(c) ? 0.29 : 0.63), 0);
const TILE_KEY = 'rt-top';
const STYLE_KEY = 'rt-chart';
const MORE_KEY = 'rt-more';
/**
 * The line with everything on it (buyers, old numbers, both levels of a release) is drawn by a heavy library:
 * it comes when it is asked for.
 */
const PulseChart = page(() => import('./PulseChart'));
if (localStorage.getItem(STYLE_KEY) === 'line') void PulseChart.warm().catch(() => undefined);

/**
 * Ways in that are themselves a place people come from: with one of them on, "from Google" and "from AI"
 * would only repeat it.
 */
const WAYS_IN = [
  'source',
  'channel',
  'ai_engine',
  'referrer_host',
  'link_id',
  'utm_source',
  'utm_medium',
  'utm_campaign',
];

export function Hero({ children }: { children?: (at: HeroTile) => ReactNode }) {
  const { site, base, qs, route, isShare, canEdit, pro } = useApp();
  const phone = usePhone();
  const cur = site.currency;
  const filtered = Object.keys(route.filters).length > 0;
  const oneWay = WAYS_IN.some((k) => k in route.filters);

  const overview = useData<Overview>(`${base}/overview?${qs}`);
  const series = useData<PulseData>(`${base}/timeseries?${qs}&compare=1&spikes=1&buyers=1`);
  // The same questions the cards under this ask, so the numbers can't disagree and nothing is asked twice.
  const sources = useData<Row[]>(
    oneWay ? null : `${base}/breakdown?${statsQuery(route, { dim: 'source', limit: '100', compare: '1' })}`,
  );
  const ai = useData<Platforms>(oneWay ? null : `${base}/platforms?${statsQuery(route, {})}`);
  // The whole website's, whatever the dates: with a filter on it would be the one number here that isn't
  // about it.
  const domain = useData<Performance>(isShare || filtered ? null : `${base}/grow/performance`);

  const [kept, setKept] = useState<HeroTile>(() => (localStorage.getItem(TILE_KEY) as HeroTile | null) ?? 'visitors');
  const o = overview.data;
  const c = o?.current;
  const was = o?.previous;
  const sells = Boolean(c && was && (c.revenue || was.revenue || c.orders));

  // The site's first day. Days before it aren't days with nobody, so nothing is held against them.
  const since = o?.first_visit_at ? todayIn(site.timezone, new Date(o.first_visit_at)) : null;
  const held = Boolean(o) && o!.counted_before !== false;
  const than = THAN[route.period];
  const google = sources.data?.find((r) => r.name === 'Google');
  const asMoney = (v: number) => money(v, cur, { compact: true });

  const see = (go: () => void) => (isShare ? undefined : go);
  interface Shown {
    id: HeroTile;
    name: string;
    icon: ReactNode;
    value: number | undefined;
    format: (v: number) => string;
    sign: ReactNode;
    open?: () => void;
  }
  const sign = (now: number | undefined, before: number | undefined, sure: boolean, format = compact) =>
    held && <Sign now={now} before={before} sure={sure} format={format} than={than} />;
  const tiles: Shown[] = [
    ...(isShare || filtered
      ? []
      : [
          {
            id: 'domain' as const,
            name: 'Domain',
            icon: <Icon name="globe" size={19} />,
            value: domain.data?.dp,
            format: (v: number) => v.toFixed(1),
            sign: domain.data?.week && (
              <Sign
                now={domain.data.dp}
                before={domain.data.week.from}
                sure={domain.data.week.sure}
                points
                than={domain.data.week.days === 7 ? 'a week ago' : `${domain.data.week.days} days ago`}
              />
            ),
            open: () => navigate({ view: 'grow', params: { tab: 'domain' } }),
          },
        ]),
    {
      id: 'visitors',
      name: 'Visitors',
      icon: <Icon name="visitors" size={19} />,
      value: c?.visitors,
      format: compact,
      sign: c && was && sign(c.visitors, was.visitors, countMove(c.visitors, was.visitors) !== 'same'),
      open: see(() => navigate({ view: 'visitors' })),
    },
    ...(oneWay
      ? []
      : [
          {
            id: 'google' as const,
            name: 'Google',
            icon: <GoogleMark size={18} />,
            value: sources.data ? (google?.visitors ?? 0) : undefined,
            format: compact,
            sign:
              sources.data &&
              sign(
                google?.visitors ?? 0,
                google?.before ?? 0,
                countMove(google?.visitors ?? 0, google?.before ?? 0) !== 'same',
              ),
            open: see(() => navigate({ view: 'seo' })),
          },
          {
            id: 'ai' as const,
            name: 'AI',
            icon: <Icon name="ai" size={20} />,
            value: ai.data?.all.people,
            format: compact,
            sign:
              ai.data &&
              sign(
                ai.data.all.people,
                ai.data.all.before,
                countMove(ai.data.all.people, ai.data.all.before) !== 'same',
              ),
            open: see(() => navigate({ view: 'ai' })),
          },
        ]),
    sells
      ? {
          id: 'money',
          name: 'Money',
          icon: <Icon name="money" size={19} />,
          value: c?.revenue,
          format: asMoney,
          sign: c && was && sign(c.revenue, was.revenue, moneyMove(c, was) !== 'same', asMoney),
          open: see(() => (canEdit ? openPayments() : navigate({ view: 'revenue' }))),
        }
      : {
          id: 'views',
          name: 'Pages',
          icon: <Icon name="note" size={19} />,
          value: c?.pageviews,
          format: compact,
          sign: c && was && sign(c.pageviews, was.pageviews, countMove(c.visitors, was.visitors) !== 'same'),
          open: see(() => openGroup('sort', 'pages')),
        },
  ];
  // Somebody's own choice, as long as it is here: money until something is sold is how many pages were
  // opened.
  const wanted = kept === 'money' || kept === 'views' ? (sells ? 'money' : 'views') : kept;
  const at = tiles.some((t) => t.id === wanted) ? wanted : 'visitors';
  const press = (t: Shown) => {
    if (t.id === at) return t.open?.();
    setKept(t.id);
    keep(TILE_KEY, t.id);
  };

  const only: Record<string, string> | null =
    at === 'google' ? { source: 'Google' } : at === 'ai' ? { channel: 'ai_search' } : null;
  const part = useData<PulseData>(
    only
      ? `${base}/timeseries?${statsQuery({ ...route, filters: { ...route.filters, ...only } })}&compare=1&spikes=1`
      : null,
  );

  // the line, for whoever wants buyers, releases and old numbers on one chart
  const oldWanted = pro && !isShare && wantsOld(route, site.timezone);
  const olds = useData<{ old: OldLine[] }>(oldWanted ? `${base}/old?${qs}` : null);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => m.type === 'connect' && olds.reload());
  // Kept for each website in this browser, and read each time: this screen stays when the website above it
  // changes.
  const [, look] = useState('');
  const days = series.data?.points.map((p) => p.bucket) ?? [];
  const lines = oldWanted && at === 'visitors' ? inDates(olds.data?.old ?? []) : [];
  const old = lines.length
    ? drawn(lines, days, ownFrom(days, o?.first_visit_at, site.timezone), oldChoice(site.id))
    : null;
  const [style, setStyle] = useState(() => localStorage.getItem(STYLE_KEY));
  const canLine = pro && (at === 'visitors' || at === 'money');
  // What another tool counted has no day to be held against: it is a line, until somebody says otherwise.
  const line = canLine && (style ? style === 'line' : Boolean(old));
  const flip = () => {
    const next = line ? 'columns' : 'line';
    keep(STYLE_KEY, next);
    setStyle(next);
  };

  // what went live in these dates, and the days around it (release.ts)
  const releases = pro && at === 'visitors' && series.data?.interval === 'day' ? series.data.releases : undefined;
  const dayOf = (t: number) => todayIn(site.timezone, new Date(t));
  const [picked, setPicked] = useState<string | null>(null);
  const newest = releases?.length ? dayOf(releases.at(-1)!.at) : null;
  const went = releases?.length
    ? ((picked && releases.some((r) => dayOf(r.at) === picked) ? picked : null) ?? newest)
    : null;
  const split = useMemo(() => {
    const points = series.data?.points;
    if (!went || !points) return null;
    return around(
      points,
      went,
      todayIn(site.timezone),
      since
        ? Math.max(
            0,
            points.findIndex((p) => p.bucket >= since),
          )
        : 0,
    );
  }, [went, series.data, since, site.timezone]);

  // A phone's top line is for the dates: the other keys come out under it.
  const [tray, setTray] = useState(false);
  const [more, setMore] = useState(() => localStorage.getItem(MORE_KEY) === '1');
  const flipMore = () => {
    keep(MORE_KEY, more ? '0' : '1');
    setMore(!more);
  };

  const height = phone ? 208 : 268;
  const oneDay = route.period === 'custom' && route.from === route.to;
  const pickDay = oneDay ? undefined : (day: string) => navigate({ period: 'custom', from: day, to: day });
  const empty = Boolean(c && !overview.loading && c.visitors === 0 && !filtered && !old);
  const waits = (
    <div className="grid place-items-center text-muted" style={{ height }}>
      <Spinner />
    </div>
  );

  const picture = () => {
    if (at === 'domain')
      return domain.data ? (
        <DomainSteps v={domain.data} height={height} />
      ) : domain.error ? (
        <Nothing h={height} />
      ) : (
        waits
      );
    const data = only ? part.data : series.data;
    if (!data || (line && oldWanted && !olds.data && !olds.error))
      return (only ? part.error : series.error) ? <Nothing h={height} /> : waits;
    if (line)
      return (
        <Suspense fallback={waits}>
          <PulseChart
            data={data}
            show={at === 'money' ? { visitors: false, revenue: true } : { visitors: true, revenue: sells }}
            currency={cur}
            tz={site.timezone}
            since={o?.first_visit_at}
            old={old}
            height={height}
            onPickDay={pickDay}
            release={picked ? went : null}
            split={picked ? split : null}
            onRelease={
              data.interval === 'day'
                ? (day) => setPicked(picked === day ? null : day)
                : () => navigate({ view: 'grow', params: { tab: 'compare' } })
            }
            onBuyer={
              isShare
                ? undefined
                : (b) =>
                    b.p && b.tx && canEdit
                      ? openPayment(b.p, b.tx)
                      : b.s
                        ? openVisit({ session_id: b.s, started: b.at })
                        : undefined
            }
          />
        </Suspense>
      );
    return (
      <Gains
        // Another number or other dates are another picture: it grows again.
        key={`${at}:${qs}`}
        data={data}
        what={at === 'money' ? 'revenue' : at === 'views' ? 'pageviews' : 'visitors'}
        name={tiles.find((t) => t.id === at)!.name}
        height={height}
        hue={at === 'money' ? 'var(--bar-money)' : undefined}
        format={at === 'money' ? asMoney : undefined}
        first={o?.first_visit_at}
        onPickDay={pickDay}
      />
    );
  };

  const keys = pro && (
    <div className="hero-keys">
      {!isShare && <FilterKey />}
      <ReceiptButton robots={o?.robot_hits_kept_out} waiting={!o && !overview.error} />
      {canLine && (
        <HeaderButton icon={line ? 'barChart' : 'lineChart'} label={line ? 'Columns' : 'Line'} onClick={flip} />
      )}
      <ShareKey />
      <HeaderButton
        icon={more ? 'minus' : 'plus'}
        label={more ? 'Fewer numbers' : 'More numbers'}
        active={more}
        onClick={flipMore}
      />
    </div>
  );

  return (
    <>
      <section
        className="card rise hero"
        style={{ '--i': 0 } as CSSProperties}
        aria-busy={!o && !overview.error}
        data-hero={at}
      >
        <h1 className="sr-only">{(c && was && dayLine(c, was, route.period)) ?? site.domain}</h1>
        <div className="hero-head">
          <DateKeys />
          {phone
            ? pro && (
                <HeaderButton
                  icon="more"
                  label={tray ? 'Fewer keys' : 'Filter, share and more'}
                  active={tray}
                  onClick={() => setTray(!tray)}
                />
              )
            : keys}
        </div>
        {phone && tray && <div className="hero-tray open-in">{keys}</div>}
        <div className="hero-tiles" role="group" aria-label="Numbers" data-tour="numbers">
          {tiles.map((t) => {
            const on = t.id === at;
            return (
              <button
                key={t.id}
                type="button"
                className="hero-tile press"
                data-tile={t.id}
                aria-pressed={on}
                onClick={() => press(t)}
                data-name={pro ? undefined : t.name}
              >
                <span className="hero-name">
                  <span className="hero-icon" aria-hidden>
                    {t.icon}
                  </span>
                  <span className={pro ? 'truncate' : 'sr-only'}>{t.name}</span>
                  {on && t.open && <Icon name="chevronRight" size={15} className="hero-go" />}
                </span>
                <span
                  className="hero-n num"
                  style={{ '--ems': ems(t.value === undefined ? '–' : t.format(t.value)).toFixed(2) } as CSSProperties}
                >
                  {t.value === undefined ? (
                    <span className="text-faint">–</span>
                  ) : (
                    <CountUp value={t.value} format={t.format} />
                  )}
                </span>
                <span className="hero-sign">{t.sign}</span>
                {on && t.open && <span className="sr-only">Open it</span>}
              </button>
            );
          })}
        </div>
        {pro && more && o && <Minis o={o} held={held} than={than} sells={sells} />}
        <div className="hero-picture">
          {lines.length > 0 && line && (
            <div className="absolute left-3 top-1.5 z-[2] flex max-w-[calc(100%-180px)] items-center gap-1 overflow-x-auto [scrollbar-width:none] sm:max-w-[60%]">
              <OldKey
                lines={lines}
                on={old}
                onPick={(id) => {
                  chooseOld(site.id, id);
                  // It was a line for the sake of the old numbers: taken off, the days stay a line, or its key
                  // would go with it.
                  if (!style) {
                    keep(STYLE_KEY, 'line');
                    setStyle('line');
                  }
                  look(id);
                }}
              />
            </div>
          )}
          {empty && at !== 'domain' ? <Nothing h={height} again={route.period !== '30d'} /> : picture()}
        </div>
        {went && releases && (
          <WentLive
            day={went}
            list={releases.filter((r) => dayOf(r.at) === went)}
            split={split}
            open={picked === went}
            onToggle={() => setPicked(picked === went ? null : went)}
          />
        )}
      </section>
      {children?.(at)}
    </>
  );
}

/** Nobody in these dates: a picture of nothing, and the way to dates that have somebody. */
function Nothing({ h, again = false }: { h: number; again?: boolean }) {
  return (
    <div className="grid place-items-center text-faint" style={{ height: h }}>
      <div className="grid justify-items-center gap-3">
        <Icon name="barChart" size={34} />
        <span className="sr-only">No visits in these dates</span>
        {again && (
          <button
            type="button"
            onClick={() => navigate({ period: '30d', from: undefined, to: undefined })}
            className="press inline-flex h-11 items-center rounded-full bg-hover px-5 text-[16px] font-medium text-ink"
          >
            30 days
          </button>
        )}
      </div>
    </div>
  );
}

const perVisit = (t: { pageviews: number; sessions: number }) =>
  t.sessions ? Math.round((t.pageviews / t.sessions) * 10) / 10 : 0;

/**
 * The numbers behind the five, for whoever asks for them, each with where it stands among the site's usual
 * days.
 */
function Minis({ o, held, than, sells }: { o: Overview; held: boolean; than: string; sells: boolean }) {
  const { site, base, qs, route, isShare, canEdit } = useApp();
  const { current: c, previous: w } = o;
  // Is today normal? Each number against the same one in the site's last comparable periods (api/normal.ts).
  const fits = stripsFit(route.period, route.from, route.to);
  const normal = useData<NormalAnswer>(fits ? `${base}/normal?${qs}` : null).data;
  const soFar = route.period === 'today' || route.period === '24h' || route.period === '7d';
  const pct = (v: number) => `${v.toFixed(1)}%`;
  const whole = (v: number) => `${Math.round(v)}%`;
  const cash = (v: number) => money(v, site.currency);
  const share = (now: number, before: number, k: 'visitors' | 'sessions') =>
    shareMove(now, c[k], before, w[k]) !== 'same';
  const average = (now: number, before: number) => averageMove(now, c.sessions, before, w.sessions) !== 'same';
  // Under 20 visitors a share claims more than it knows (1 of 3 people is "33%"): the count instead, with no
  // sign.
  const few = (n: number | undefined, of: number) => countWhenFew(n, of, c.visitors);
  const see = (go: () => void) => (isShare ? undefined : go);
  interface Mini {
    name: string;
    m: PulseMetric;
    now: number;
    before: number;
    format: (v: number) => string;
    sure: boolean;
    hint?: string;
    text?: string;
    upIsGood?: boolean;
    /** a share of people: it moves by points, or "+36%" of 2% would be read as 38% */
    points?: boolean;
    open?: () => void;
  }
  const list: Mini[] = [
    ...(fits
      ? [
          {
            name: 'Visitors',
            m: 'visitors' as const,
            now: c.visitors,
            before: w.visitors,
            format: compact,
            sure: countMove(c.visitors, w.visitors) !== 'same',
            open: see(() => navigate({ view: 'visitors' })),
          },
        ]
      : []),
    ...(sells
      ? [
          ...(fits
            ? [
                {
                  name: 'Revenue',
                  m: 'revenue' as const,
                  now: c.revenue,
                  before: w.revenue,
                  format: (v: number) => money(v, site.currency, { compact: true }),
                  sure: moneyMove(c, w) !== 'same',
                  open: canEdit ? see(() => openPayments()) : undefined,
                },
              ]
            : []),
          {
            name: 'Who bought',
            m: 'conversion_rate' as const,
            now: c.conversion_rate,
            before: w.conversion_rate,
            format: pct,
            sure: share(c.conversion_rate, w.conversion_rate, 'visitors'),
            text: few(c.converted, c.visitors),
            points: true,
            hint: 'Conversion rate: visitors who paid ÷ all visitors',
            open: canEdit ? see(() => openPayments()) : undefined,
          },
          {
            name: 'Each visitor',
            m: 'revenue_per_visitor' as const,
            now: c.revenue_per_visitor,
            before: w.revenue_per_visitor,
            format: cash,
            sure:
              moneyMove({ ...c, revenue: c.revenue_per_visitor }, { ...w, revenue: w.revenue_per_visitor }) !== 'same',
            hint: 'What one visitor brings: revenue ÷ visitors',
            open: canEdit ? see(() => openPayments()) : undefined,
          },
        ]
      : []),
    ...(c.has_goals
      ? [
          {
            name: 'Reached a goal',
            m: 'goal_conversion_rate' as const,
            now: c.goal_conversion_rate ?? 0,
            before: w.goal_conversion_rate ?? 0,
            format: pct,
            sure: share(c.goal_conversion_rate ?? 0, w.goal_conversion_rate ?? 0, 'visitors'),
            text: few(c.goal_converted ?? 0, c.visitors),
            points: true,
            hint: 'Goal rate: visitors who completed any goal ÷ all visitors',
          },
        ]
      : []),
    {
      name: 'Pages a visit',
      m: 'pages_per_visit',
      now: perVisit(c),
      before: perVisit(w),
      format: (v) => v.toFixed(1),
      sure: average(perVisit(c), perVisit(w)),
      hint: 'Pages seen ÷ visits',
      open: see(() => openGroup('sort', 'pages')),
    },
    {
      name: 'Left right away',
      m: 'bounce_rate',
      now: c.bounce_rate,
      before: w.bounce_rate,
      format: whole,
      sure: share(c.bounce_rate, w.bounce_rate, 'sessions'),
      text: few(Math.round((c.bounce_rate * c.sessions) / 100), c.sessions),
      upIsGood: false,
      points: true,
      hint: 'Bounce rate: one page, under 10 seconds, nothing done',
      open: see(() => openGroup('has', 'bounced')),
    },
    {
      name: 'Time on site',
      m: 'avg_engaged_s',
      now: c.avg_engaged_s,
      before: w.avg_engaged_s,
      format: duration,
      sure: average(c.avg_engaged_s, w.avg_engaged_s),
      hint: 'Average time people actually spent looking',
      open: see(() => openGroup('sort', 'duration')),
    },
  ];
  return (
    <div className="minis open-in">
      {list.map((x) => {
        const Tag = x.open ? 'button' : 'div';
        return (
          <Tag
            key={x.name}
            type={x.open ? 'button' : undefined}
            onClick={x.open}
            title={x.hint}
            className={`mini ${x.open ? 'press' : ''}`}
          >
            <span className="truncate text-[15px] text-muted">{x.name}</span>
            <span className="flex min-w-0 items-center gap-2">
              <b className="num text-[24px]">{x.text ?? x.format(x.now)}</b>
              {held && !x.text && w.visitors > 0 && (
                <Sign
                  now={x.now}
                  before={x.before}
                  sure={x.sure}
                  format={x.format}
                  than={than}
                  upIsGood={x.upIsGood}
                  points={x.points}
                  small
                />
              )}
            </span>
            {fits &&
              (normal ? (
                normal.like && (
                  <NormalStrip
                    a={normal}
                    m={x.m}
                    value={pulseValue({ ...c, goal_conversion_rate: c.goal_conversion_rate ?? 0 }, x.m)}
                    format={x.format}
                    soFar={soFar}
                  />
                )
              ) : (
                <span className="h-5" aria-hidden />
              ))}
          </Tag>
        );
      })}
    </div>
  );
}
