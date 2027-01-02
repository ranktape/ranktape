import { useState, type CSSProperties, type ReactNode } from 'react';
import { useData, type Behavior, type Element } from '../api';
import { Icon } from '../components/icons';
import { CountUp } from '../components/kit';
import { Lines } from '../components/Lines';
import { ChannelIcon } from '../components/logos';
import { NoVisits } from '../components/nothing';
import { Panes } from '../components/Panes';
import { Sign } from '../components/Sign';
import { ErrorNote, InfoTip, Spinner, Status } from '../components/ui';
import { verdictLook, type Verdict } from '../components/verdict';
import { useApp } from '../context';
import { countMove, THAN } from '../dayline';
import { channelLabel, compact, duration } from '../format';
import { channelHue } from '../hues';
import { usePhone } from '../media';
import { toneOf, type Heap } from '../mix';
import { navigate } from '../router';

/**
 * How people felt on the site, in pictures you can press: what every visit came to (it went well, they looked
 * around, it went wrong), the buttons that let people down, what they came to each page for, how each page
 * did, and which places send people who mean to buy. One line for one thing; why, and what to do about it,
 * opens under it.
 */

const card = (i: number, extra = '') => ({
  className: `card rise min-w-0 p-3 ${extra}`,
  style: { '--i': i } as CSSProperties,
});
function Head({ children, tip, side }: { children: ReactNode; tip?: string; side?: 'left' | 'right' }) {
  return (
    <h3 className="card-h mb-1 flex min-h-8 items-center gap-1 px-2">
      {children}
      {tip && <InfoTip side={side}>{tip}</InfoTip>}
    </h3>
  );
}

// what every visit came to

interface Mix {
  total: number;
  before: number | null;
  mix: Array<{ verdict: Verdict; n: number; before: number | null }>;
}
/** What makes money first, then attention, then trouble. */
const HEAPS: Array<{ key: Heap; name: string; words: Verdict[] }> = [
  { key: 'good', name: 'went well', words: ['bought', 'acted', 'close'] },
  { key: 'look', name: 'looked around', words: ['explored', 'read', 'looked', 'away', 'here'] },
  { key: 'bad', name: 'went wrong', words: ['stuck', 'unsure', 'left'] },
];
const TONE: Record<Verdict, string> = {
  bought: 'var(--ring-good)',
  acted: 'var(--q7)',
  close: 'var(--q6)',
  explored: 'var(--q5)',
  read: 'var(--q4)',
  looked: 'var(--q3)',
  away: 'var(--q2)',
  here: 'var(--q2)',
  stuck: 'var(--ring-bad)',
  unsure: 'var(--ring-doubt)',
  left: 'var(--ring-gone)',
};
const visitsOf = (verdict: Verdict) => navigate({ view: 'visitors', params: { verdict } });

function Visits({ d }: { d: Mix }) {
  const { route } = useApp();
  const phone = usePhone();
  const [hot, setHot] = useState<Verdict | null>(null);
  const [heap, setHeap] = useState<Heap>('good');
  const of = new Map(d.mix.map((m) => [m.verdict, m]));
  const heaps = HEAPS.map((h) => ({
    ...h,
    rows: h.words.flatMap((v) => of.get(v) ?? []).filter((m) => m.n > 0 || (m.before ?? 0) > 0),
  }));
  const most = Math.max(1, ...d.mix.map((m) => m.n));
  const than = THAN[route.period];
  const part = (rows: Mix['mix']) => (d.total ? Math.round((rows.reduce((n, m) => n + m.n, 0) / d.total) * 100) : 0);
  const lines = (h: (typeof heaps)[number]) => (
    <Lines
      rows={h.rows}
      id={(m) => m.verdict}
      icon={(m) => (
        <Icon
          name={verdictLook(m.verdict).icon}
          size={17}
          className={m.verdict === 'stuck' ? 'text-down-bad' : 'text-ink-2'}
        />
      )}
      name={(m) => verdictLook(m.verdict).word}
      bar={(m) => (m.n / most) * 100}
      hue={(m) => TONE[m.verdict]}
      title={(m) =>
        `${Math.round((m.n / Math.max(1, d.total)) * 1000) / 10}% of visits${m.before === null ? '' : `. ${compact(m.before)} ${than}`}`
      }
      onOpen={(m) => visitsOf(m.verdict)}
      cols={[
        { key: 'n', w: 52, strong: true, get: (m) => compact(m.n) },
        {
          key: 'sign',
          w: 58,
          get: (m) =>
            m.before !== null && (
              <Sign
                small
                now={m.n}
                before={m.before}
                {...toneOf(h.key, { n: m.n, of: d.total }, { n: m.before, of: d.before ?? 0 })}
              />
            ),
        },
      ]}
    />
  );
  return (
    <section {...card(0, 'sm:p-5')}>
      <div className="flex flex-wrap items-center gap-x-3 px-2 sm:px-0">
        <span className="num text-[44px] sm:text-[52px]">
          <CountUp value={d.total} format={compact} />
        </span>
        <span className="text-[17px] text-muted">visits</span>
        <Sign now={d.total} before={d.before} sure={countMove(d.total, d.before ?? 0) !== 'same'} than={than} />
      </div>
      <div
        className="mx-2 mt-4 flex h-5 gap-[3px] overflow-hidden rounded-full sm:mx-0"
        role="list"
        aria-label="What visits came to"
      >
        {heaps.flatMap((h) =>
          h.rows
            .filter((m) => m.n > 0)
            .map((m) => (
              <button
                key={m.verdict}
                type="button"
                role="listitem"
                onClick={() => visitsOf(m.verdict)}
                onPointerEnter={() => setHot(m.verdict)}
                onPointerLeave={() => setHot(null)}
                aria-label={`${verdictLook(m.verdict).word}: ${m.n} visits`}
                className="press h-full min-w-[5px] transition-[flex-grow,opacity] duration-700 first:rounded-l-full last:rounded-r-full"
                style={{
                  flexGrow: m.n,
                  flexBasis: 0,
                  background: TONE[m.verdict],
                  opacity: hot && hot !== m.verdict ? 0.35 : 1,
                }}
              />
            )),
        )}
        {!d.total && <div className="h-full flex-1 rounded-full bg-hover" />}
      </div>
      {phone ? (
        <>
          <div className="heaps" role="tablist" aria-label="What visits came to">
            {heaps.map((h) => (
              <button
                key={h.key}
                type="button"
                role="tab"
                aria-selected={heap === h.key}
                onClick={() => setHeap(h.key)}
                className="heap press"
              >
                <b className="num">{part(h.rows)}%</b>
                <span>{h.name}</span>
              </button>
            ))}
          </div>
          {lines(heaps.find((h) => h.key === heap)!)}
        </>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-x-10 gap-y-4 lg:grid-cols-3">
          {heaps.map((h) => (
            <div key={h.key} className="min-w-0">
              <p className="flex items-baseline gap-2">
                <b className="num text-[26px] leading-none">{part(h.rows)}%</b>
                <span className="text-[16px] text-muted">{h.name}</span>
              </p>
              <div className="-mx-2.5 mt-1">{lines(h)}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// where people struggle

type Kind = 'rage' | 'dead' | 'hesitate' | 'error';
/**
 * What broke for people, what let them down, and what made them doubt: a picture each, named once under the
 * list.
 */
const KINDS: Array<{ key: Kind; word: string; icon: string; help: string; bad: boolean }> = [
  {
    key: 'rage',
    word: 'Angry clicks',
    icon: 'click',
    help: 'pressed again and again, and the page didn’t answer',
    bad: true,
  },
  { key: 'dead', word: 'Did nothing', icon: 'x', help: 'looks like a button, and nothing happened', bad: true },
  {
    key: 'hesitate',
    word: 'Paused on',
    icon: 'pause',
    help: 'rested on it for 1.5 seconds or more, then left it',
    bad: false,
  },
  { key: 'error', word: 'Error', icon: 'code', help: 'the page’s own script failed', bad: true },
];
interface Snag {
  kind: Kind;
  name: string;
  path: string;
  n: number;
  /** a message every browser throws that breaks nothing */
  harmless?: boolean;
}
const HARMLESS = /ResizeObserver loop|^Script error/;

function snagsOf(data: Behavior): Snag[] {
  const pressed = (['rage', 'dead', 'hesitate'] as const).flatMap((kind) =>
    (data[kind] as Element[]).map((r): Snag => ({ kind, name: r.label || r.selector, path: r.path, n: r.sessions })),
  );
  const errors = data.errors.map(
    (e): Snag => ({ kind: 'error', name: e.message, path: e.path, n: e.sessions, harmless: HARMLESS.test(e.message) }),
  );
  const order = (s: Snag) => (s.harmless ? 9 : ['rage', 'dead', 'error', 'hesitate'].indexOf(s.kind));
  return [...pressed, ...errors].sort((a, b) => order(a) - order(b) || b.n - a.n);
}

function Struggles({ rows }: { rows: Snag[] }) {
  const most = Math.max(1, ...rows.map((r) => r.n));
  const kindOf = (r: Snag) => KINDS.find((k) => k.key === r.kind)!;
  const there = KINDS.filter((k) => rows.some((r) => r.kind === k.key));
  return (
    <section {...card(1, 'flex flex-col')}>
      <Head>Where people struggle</Head>
      {rows.length ? (
        <>
          <Lines
            rows={rows}
            first={7}
            id={(r) => r.kind + r.name + r.path}
            icon={(r) => (
              <Icon
                name={kindOf(r).icon}
                size={17}
                className={r.harmless ? 'text-faint' : kindOf(r).bad ? 'text-down-bad' : 'text-ink-2'}
              />
            )}
            name={(r) => (
              <span
                data-theirs={r.kind === 'error' || undefined}
                className={r.harmless ? 'font-normal text-muted' : ''}
              >
                {r.name}
              </span>
            )}
            note={(r) => <span className="font-mono">{r.path}</span>}
            bar={(r) => (r.n / most) * 100}
            hue={(r) => (r.harmless ? 'var(--ring-gone)' : kindOf(r).bad ? 'var(--ring-bad)' : 'var(--ring-doubt)')}
            title={(r) => `${r.path}: ${kindOf(r).help}${r.harmless ? '. Harmless: every browser says this' : ''}`}
            onOpen={(r) =>
              navigate({
                view: 'visitors',
                filters: { page: r.path },
                params: { look: r.kind === 'hesitate' ? 'unsure' : 'stuck' },
              })
            }
            cols={[{ key: 'n', w: 48, strong: true, get: (r) => compact(r.n), title: (r) => `${compact(r.n)} visits` }]}
          />
          <p className="list-key mt-auto">
            {there.map((k) => (
              <span key={k.key} title={k.help}>
                <Icon name={k.icon} size={15} /> {k.word}
              </span>
            ))}
          </p>
        </>
      ) : (
        <div className="grid flex-1 place-content-center gap-3 py-10">
          <Status tone="good">Nobody struggled</Status>
          <Status tone="good">No errors</Status>
        </div>
      )}
    </section>
  );
}

// what people came for (server: analytics/stories.ts)

type Why = 'price' | 'compare' | 'start' | 'help' | 'learn' | 'brand';
interface PageStory {
  path: string;
  people: number;
  intent: {
    kind: Why;
    share: number;
    sure: 'clear' | 'mixed';
    why: Array<{ text: string; from: 'search' | 'click'; n: number }>;
    people: number;
  } | null;
  struggle: { title: string; stat: string; statLabel: string; mind: string; fix: string; people: number } | null;
}
interface Moment {
  kind: 'page' | 'event';
  name: string;
  did: number;
  didBack: number;
  rest: number;
  restBack: number;
  times: number;
}
interface Stories {
  pages: PageStory[];
  moments: Moment[];
  note: string;
}
const WHY: Record<Why, { word: string; icon: string; says: string }> = {
  price: { word: 'Price', icon: 'money', says: 'came for the price' },
  compare: { word: 'Compare', icon: 'tabs', says: 'came to compare' },
  start: { word: 'Start', icon: 'bolt', says: 'came to get started' },
  help: { word: 'Help', icon: 'info', says: 'came for help' },
  learn: { word: 'Learn', icon: 'learn', says: 'came to learn what it is' },
  brand: { word: 'You', icon: 'heart', says: 'came looking for you by name' },
};

function CameFor({ pages, copies }: { pages: PageStory[]; copies: Behavior['copies'] }) {
  // The busiest page is open from the start: the words behind it, and what to do about it.
  const [open, setOpen] = useState<string | null>(pages[0]?.path ?? null);
  return (
    <section {...card(2)}>
      <Head
        side="left"
        tip="Read from the searches that bring people to each page and the buttons they press first. Press a page for the words behind it, and the strongest measured reason people leave."
      >
        What people came for
      </Head>
      <Lines
        rows={pages}
        id={(s) => s.path}
        mono
        name={(s) => s.path}
        bar={(s) => (s.intent?.share ?? 0) * 100}
        hue={(s) => (s.intent?.sure === 'clear' ? 'var(--d1)' : 'var(--s2)')}
        title={(s) =>
          s.intent
            ? `${Math.round(s.intent.share * 100)}% ${WHY[s.intent.kind].says}${s.intent.sure === 'mixed' ? ', the rest for other reasons' : ''}`
            : 'Too few searches and presses to tell yet'
        }
        isOpen={(s) => open === s.path}
        onOpen={(s) => setOpen((x) => (x === s.path ? null : s.path))}
        cols={[
          {
            key: 'slow',
            w: 18,
            get: (s) => s.struggle && <Icon name="logout" size={16} className="text-down-bad" />,
            title: (s) => (s.struggle ? `${s.struggle.title}: ${s.struggle.stat} ${s.struggle.statLabel}` : undefined),
          },
          {
            key: 'why',
            w: 96,
            get: (s) =>
              s.intent ? (
                <span className="flex w-full items-center gap-1.5 text-ink">
                  <Icon name={WHY[s.intent.kind].icon} size={16} className="text-muted" />
                  {WHY[s.intent.kind].word}
                </span>
              ) : (
                '—'
              ),
          },
          { key: 'share', w: 44, strong: true, get: (s) => s.intent && `${Math.round(s.intent.share * 100)}%` },
        ]}
        body={(s) => (
          <div className="step-in space-y-3 px-2.5 pb-4 pt-2 text-[15px]">
            {s.intent && (
              <ul className="flex flex-wrap gap-1.5">
                {s.intent.why.slice(0, 3).map((w) => (
                  <li
                    key={w.from + w.text}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-hover px-3 py-1 text-ink-2"
                    title={
                      w.from === 'search' ? `Searched on Google: ${w.n} clicks` : `Pressed on the page: ${w.n} people`
                    }
                  >
                    <Icon name={w.from === 'search' ? 'search' : 'click'} size={14} className="shrink-0 text-muted" />
                    <span className="truncate">{w.text}</span>
                    <b className="tnum font-semibold text-ink">{compact(w.n)}</b>
                  </li>
                ))}
              </ul>
            )}
            {s.struggle && (
              <div className="rounded-[12px] bg-[var(--bad-wash)] px-3.5 py-3 leading-snug">
                <p className="font-semibold text-down-bad">
                  {s.struggle.title}: {s.struggle.stat} {s.struggle.statLabel}
                </p>
                <p className="mt-1 text-ink-2">{s.struggle.fix}</p>
              </div>
            )}
            <button
              type="button"
              onClick={() => navigate({ view: 'watch', params: { page: s.path } })}
              className="press inline-flex min-h-10 items-center gap-1 rounded-full bg-hover px-3.5 font-medium"
            >
              See this page <Icon name="chevronRight" size={14} />
            </button>
          </div>
        )}
      />
      {copies.length > 0 && (
        <p className="list-key mt-1" title="Only the kind of text is kept, never the text itself">
          <span>
            <Icon name="copy" size={15} /> Copied
          </span>
          {copies.slice(0, 4).map((c) => (
            <span key={c.type}>
              {c.type === 'price' ? 'the price' : c.type === 'email' ? 'your email' : c.type}{' '}
              <b className="tnum font-semibold text-ink">{compact(c.count)}</b>
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

/**
 * What people did on their first day who came back far more often: blue is everybody else, green is how many
 * more of them.
 */
function BringsBack({ rows, note }: { rows: Moment[]; note: string }) {
  const share = (a: number, b: number) => (b ? (a / b) * 100 : 0);
  return (
    <section {...card(3)}>
      <Head
        side="left"
        tip={`New people from two to six weeks ago, and whether they came back within two weeks. Something done on the first day is shown only when the gap is far past luck. ${note}`}
      >
        What brings them back
      </Head>
      <Lines
        rows={rows.slice(0, 3)}
        id={(m) => m.kind + m.name}
        name={(m) => (m.kind === 'page' ? `Opened ${m.name}` : m.name)}
        bar={(m) => share(m.didBack, m.did)}
        was={(m) => share(m.restBack, m.rest)}
        title={(m) =>
          `${Math.round(share(m.didBack, m.did))}% of the ${compact(m.did)} who did it came back, ${Math.round(share(m.restBack, m.rest))}% of the ${compact(m.rest)} who didn’t`
        }
        cols={[{ key: 'times', w: 52, strong: true, get: (m) => `${m.times}×` }]}
      />
    </section>
  );
}

// each page, and each way in

/**
 * One line a page: its trouble as the bar, how far people read, how long they looked, and how fast it showed.
 * Press: only that page.
 */
function Pages({ data }: { data: Behavior }) {
  const rows = data.pages;
  const most = Math.max(1, ...rows.map((p) => p.friction_per_100));
  const slow = (ms: number) => (ms > 4000 ? 'text-down-bad' : '');
  return (
    <section {...card(4)}>
      <Head tip="The bar is trouble for each 100 views; angry clicks count most. Speed: when the main part of the page shows, for 3 in 4 people. Google calls 2.5 seconds good.">
        Pages
      </Head>
      <Lines
        rows={rows}
        first={8}
        id={(p) => p.path}
        mono
        name={(p) => p.path}
        head="Trouble"
        bar={(p) => (p.friction_per_100 / most) * 100}
        hue={(p) =>
          p.friction_per_100 <= 0
            ? 'transparent'
            : p.friction_per_100 >= most * 0.6
              ? 'var(--ring-bad)'
              : 'var(--ring-doubt)'
        }
        title={(p) => `${p.path}: trouble ${p.friction_per_100} for each 100 views`}
        onOpen={(p) => navigate({ filters: { page: p.path } })}
        cols={[
          { key: 'read', head: 'Read', w: 44, phone: 0, get: (p) => (p.avg_scroll == null ? '—' : `${p.avg_scroll}%`) },
          {
            key: 'time',
            head: 'Time',
            w: 62,
            phone: 56,
            get: (p) => (p.avg_time_s == null ? '—' : duration(p.avg_time_s)),
          },
          {
            key: 'speed',
            head: 'Speed',
            w: 46,
            get: (p) =>
              p.speed_samples > 0 && p.lcp_p75 > 0 ? (
                <span className={slow(p.lcp_p75)}>{(p.lcp_p75 / 1000).toFixed(1)}s</span>
              ) : (
                '—'
              ),
          },
        ]}
        empty="Pages show once they have 10 views."
      />
    </section>
  );
}

/** Which places send people who mean to buy. Press one to look at only it. */
function Channels({ data }: { data: Behavior }) {
  const bought = data.byChannel.some((c) => c.conversion_rate > 0);
  return (
    <section {...card(5)}>
      <Head
        side="left"
        tip="How much people from each place look like buyers, from 0 to 100, by what they did. Low: the wrong people, or the wrong words for them."
      >
        Who means to buy
      </Head>
      <Lines
        rows={data.byChannel}
        first={8}
        id={(c) => c.channel}
        icon={(c) => <ChannelIcon channel={c.channel} size={17} />}
        name={(c) => channelLabel(c.channel)}
        head="Intent"
        bar={(c) => c.avg_intent}
        hue={(c) => channelHue(c.channel)}
        onOpen={(c) => navigate({ filters: { channel: c.channel } })}
        cols={[
          { key: 'intent', w: 36, strong: true, get: (c) => c.avg_intent },
          ...(bought
            ? [
                {
                  key: 'bought',
                  head: 'Bought',
                  w: 58,
                  get: (c: Behavior['byChannel'][number]) =>
                    c.conversion_rate > 0 ? `${c.conversion_rate}%` : <span className="text-faint">0%</span>,
                },
              ]
            : []),
        ]}
      />
    </section>
  );
}

export default function Behaviour() {
  const { base, qs } = useApp();
  const phone = usePhone();
  const b = useData<Behavior>(`${base}/behavior?${qs}`);
  const mix = useData<Mix>(`${base}/verdicts?${qs}&compare=1`);
  const stories = useData<Stories>(`${base}/stories?${qs}`);
  if (b.error) return <ErrorNote error={b.error} onRetry={b.reload} />;
  if (!b.data)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );
  if (!b.data.scores.sessions) {
    return (
      <div className="card">
        <NoVisits icon="behaviour" title="No visits in these dates">
          It fills in as people visit. Nothing anyone types is ever kept.
        </NoVisits>
      </div>
    );
  }
  const data = b.data;
  const visits = mix.error ? (
    <ErrorNote error={mix.error} onRetry={mix.reload} />
  ) : mix.data ? (
    <Visits d={mix.data} />
  ) : (
    <section className="card h-[330px] max-sm:h-[640px]" aria-hidden />
  );
  const struggles = <Struggles rows={snagsOf(data)} />;
  // A page we can say something about; with none, the card would only repeat that it can't tell.
  const told = (stories.data?.pages ?? []).filter((s) => s.intent || s.struggle);
  const moments = stories.data?.moments ?? [];
  const why = (told.length > 0 || moments.length > 0) && (
    <>
      {told.length > 0 && <CameFor pages={told} copies={data.copies} />}
      {moments.length > 0 && <BringsBack rows={moments} note={stories.data!.note} />}
    </>
  );
  const pages = <Pages data={data} />;
  const channels = <Channels data={data} />;
  if (phone)
    return (
      <Panes
        id="behaviour"
        panes={[
          { key: 'visits', label: 'Visits', icon: 'behaviour', body: visits },
          { key: 'trouble', label: 'Trouble', icon: 'click', body: struggles },
          why && { key: 'why', label: 'Why', icon: 'search', body: why },
          { key: 'pages', label: 'Pages', icon: 'note', body: pages },
          { key: 'from', label: 'From', icon: 'money', body: channels },
        ]}
      />
    );
  return (
    <div className={`space-y-3 ${b.loading ? 'opacity-70 transition-opacity' : 'transition-opacity'}`}>
      {visits}
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <div className="grid min-w-0 gap-3">
          {struggles}
          {pages}
        </div>
        <div className="grid min-w-0 gap-3">
          {why}
          {channels}
        </div>
      </div>
    </div>
  );
}
