import { useMemo, useState } from 'react';
import { attempt, send, useData, type Row } from '../api';
import { useApp } from '../context';
import { channelLabel, countryName, DIM_LABELS } from '../format';
import { rangeLabel, stepPeriod, todayIn } from '../period';
import { DimIcon } from './logos';
import { navigate, statsQuery, type Period, type Route } from '../router';
import { Icon } from './icons';
import { Button, Input, Popover, Seg } from './ui';

export const PERIOD_LABELS: Record<Period, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '12m': 'Last 12 months',
  month: 'This month',
  lastmonth: 'Last month',
  custom: 'Custom range',
};
/** The same dates in fewer words, for the phone row. */
const SHORT_LABELS: Partial<Record<Period, string>> = {
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  '12m': '12 months',
};
const PRESETS: Period[] = ['today', 'yesterday', '24h', '7d', '30d', '90d', '12m', 'month', 'lastmonth'];

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** What the dates on screen are called. */
function datesLabel(route: Route, tz: string, short = false): string {
  if (route.period === 'custom' && route.from) return rangeLabel(route.from, route.to ?? todayIn(tz), tz);
  return (short && SHORT_LABELS[route.period]) || PERIOD_LABELS[route.period];
}

/** Every choice of dates, and two of their own. */
function DatesList({ close }: { close: () => void }) {
  const { route } = useApp();
  const [from, setFrom] = useState(route.from ?? isoDay(new Date(Date.now() - 13 * 86_400_000)));
  const [to, setTo] = useState(route.to ?? isoDay(new Date()));
  return (
    <div className="py-1.5">
      {PRESETS.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => {
            navigate({ period: p, from: undefined, to: undefined });
            close();
          }}
          className="flex w-full items-center justify-between px-3.5 py-2 text-left text-sm hover:bg-hover"
        >
          {PERIOD_LABELS[p]}
          {route.period === p && <Icon name="check" size={16} strokeWidth={2.25} />}
        </button>
      ))}
      <div className="px-3.5 pb-2 pt-2.5">
        <div className="mb-2 text-sm text-muted">Custom range</div>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
            className="rt-field h-9 min-w-0 !px-2 text-[15px]"
            aria-label="From"
          />
          <input
            type="date"
            value={to}
            min={from}
            max={isoDay(new Date())}
            onChange={(e) => setTo(e.target.value)}
            className="rt-field h-9 min-w-0 !px-2 text-[15px]"
            aria-label="To"
          />
        </div>
        <Button
          size="sm"
          variant="primary"
          className="mt-2 w-full"
          onClick={() => {
            navigate({ period: 'custom', from, to });
            close();
          }}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}

/**
 * The dates. They stand at the right edge, so their list opens to the left. `compact` (the phone row): no
 * step arrows.
 */
export function PeriodPicker({ compact = false }: { compact?: boolean }) {
  const { route, site } = useApp();
  const prev = stepPeriod(route, site.timezone, -1);
  const next = stepPeriod(route, site.timezone, 1);
  const arrow = 'key key-sm key-icon';
  return (
    <div className="inline-flex items-center">
      {!compact && (
        <button
          type="button"
          className={arrow}
          disabled={!prev}
          onClick={() => prev && navigate(prev)}
          aria-label="Previous period"
          title="Previous period"
        >
          <Icon name="chevronLeft" size={16} />
        </button>
      )}
      <Popover
        align="right"
        width={250}
        trigger={(open, toggle) => (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            className={`key key-sm inline-flex items-center gap-1.5 !font-semibold ${open ? 'is-on' : ''}`}
          >
            <span className="max-w-[190px] truncate">{datesLabel(route, site.timezone, compact)}</span>
            <Icon name="chevronDown" size={14} className="text-muted" />
          </button>
        )}
      >
        {(close) => <DatesList close={close} />}
      </Popover>
      {!compact && (
        <button
          type="button"
          className={arrow}
          disabled={!next}
          onClick={() => next && navigate(next)}
          aria-label="Next period"
          title="Next period"
        >
          <Icon name="chevronRight" size={16} />
        </button>
      )}
    </div>
  );
}

const KEYS: ReadonlyArray<[Period, string]> = [
  ['today', 'D'],
  ['7d', 'W'],
  ['30d', 'M'],
  ['12m', 'Y'],
];

/**
 * The dashboard's dates: a day, a week, a month or a year at one press, and every other choice behind the
 * calendar.
 */
export function DateKeys() {
  const { route, site } = useApp();
  const own = KEYS.some(([p]) => p === route.period);
  return (
    <div className="date-keys" data-tour="dates">
      <Seg className="seg-dates" role="radiogroup" aria-label="Dates">
        {KEYS.map(([p, letter]) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={p === route.period}
            aria-selected={p === route.period}
            aria-label={PERIOD_LABELS[p]}
            title={PERIOD_LABELS[p]}
            onClick={() => navigate({ period: p, from: undefined, to: undefined })}
          >
            {letter}
          </button>
        ))}
      </Seg>
      <Popover
        width={250}
        trigger={(open, toggle) => (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-label={own ? 'Other dates' : `Dates: ${datesLabel(route, site.timezone)}`}
            title="Other dates"
            className={`key key-sm inline-flex items-center gap-1.5 ${own ? 'key-icon !w-10' : '!font-semibold'} ${open ? 'is-on' : ''}`}
          >
            <Icon name="calendar" size={18} />
            {!own && <span className="max-w-[150px] truncate">{datesLabel(route, site.timezone, true)}</span>}
          </button>
        )}
      >
        {(close) => <DatesList close={close} />}
      </Popover>
    </div>
  );
}

/** Text shown for a filter value. */
function filterValueLabel(dim: string, v: string, linkLabel?: (id: string) => string | undefined): string {
  if (dim === 'channel') return channelLabel(v);
  if (dim === 'country') return countryName(v);
  if (dim === 'link_id') return linkLabel?.(v) ?? v;
  return v || '(none)';
}

const FILTER_DIMS: Array<{ dim: string; label: string; free?: string }> = [
  { dim: 'channel', label: 'Channel' },
  { dim: 'source', label: 'Source' },
  { dim: 'utm_campaign', label: 'Campaign' },
  { dim: 'utm_medium', label: 'UTM medium' },
  { dim: 'entry_path', label: 'Landing page' },
  { dim: 'page', label: 'Visited page', free: '/pricing or /blog/*' },
  { dim: 'event', label: 'Did event' },
  { dim: 'goal', label: 'Completed goal' },
  { dim: 'country', label: 'Country' },
  { dim: 'city', label: 'City' },
  { dim: 'device', label: 'Device' },
  { dim: 'browser', label: 'Browser' },
  { dim: 'os', label: 'OS' },
  { dim: 'ai_engine', label: 'AI engine' },
  { dim: 'referrer_host', label: 'Referrer' },
];

interface Segment {
  id: string;
  name: string;
  filters: Record<string, string>;
}

/**
 * Adding a filter as one small key: at the top of the dashboard, and on a phone beside the dates of any
 * screen.
 */
export function FilterKey() {
  const { route } = useApp();
  return <AddFilter small onAdd={(d, v) => navigate({ filters: { ...route.filters, [d]: v } })} />;
}

/**
 * Active filters as chips. On the dashboard that's all there is: you narrow it down by pressing a row (a
 * source, a country, a page), never through a menu of menus. Other screens also get "add filter" and saved
 * segments.
 */
export function FilterBar({ simple = false }: { simple?: boolean }) {
  const { route, base, canEdit, isShare } = useApp();
  // Phones add filters from the small button in the top row (share pages have no such row).
  const tools = isShare ? '' : 'max-lg:hidden';
  const filters = route.filters;
  const goals = useData<{ goals: Array<{ id: string; name: string }> }>(`${base}/goals?period=30d`);
  const goalName = (id: string) => goals.data?.goals.find((g) => g.id === id)?.name;
  const set = (f: Record<string, string>) => navigate({ filters: f });
  const keys = Object.keys(filters);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {keys.map((k) => (
        <span
          key={k}
          className="fade-in inline-flex h-9 items-center gap-2 rounded-full bg-surface pl-3 pr-1 text-[15px]"
          title={DIM_LABELS[k] ?? k}
        >
          <DimIcon dim={k === 'page' || k === 'entry_path' ? '' : k} value={filters[k]!} size={16} />
          <b
            className={`max-w-[200px] truncate font-semibold ${k === 'page' || k === 'entry_path' ? 'font-mono text-[15px]' : ''}`}
          >
            {k === 'goal' ? (goalName(filters[k]!) ?? filters[k]) : filterValueLabel(k, filters[k]!)}
          </b>
          <button
            type="button"
            onClick={() => {
              const next = { ...filters };
              delete next[k];
              set(next);
            }}
            className="grid h-7 w-7 place-items-center rounded-full text-muted hover:bg-hover-strong hover:text-ink"
            aria-label={`Remove ${DIM_LABELS[k] ?? k} filter`}
          >
            <Icon name="x" size={14} />
          </button>
        </span>
      ))}
      {!simple && (
        <div className={tools}>
          <AddFilter onAdd={(d, v) => set({ ...filters, [d]: v })} />
        </div>
      )}
      {!simple && (
        <div className={tools}>
          <Segments canSave={canEdit && keys.length > 0} />
        </div>
      )}
      {keys.length > 1 && (
        <button
          type="button"
          onClick={() => set({})}
          className="press h-9 rounded-full px-3 text-[15px] text-muted hover:bg-hover hover:text-ink"
        >
          Clear all
        </button>
      )}
    </div>
  );
}

function AddFilter({ onAdd, small = false }: { onAdd: (dim: string, value: string) => void; small?: boolean }) {
  const [dim, setDim] = useState<string | null>(null);
  return (
    <Popover
      width={300}
      align={small ? 'right' : 'left'}
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={() => {
            setDim(null);
            toggle();
          }}
          aria-expanded={open}
          aria-label="Filter"
          className={`key key-sm ${small ? 'key-icon !w-10' : 'inline-flex items-center gap-1.5'} ${open ? 'is-on' : ''}`}
        >
          {small ? <Icon name="filter" size={18} /> : 'Filter'}
        </button>
      )}
    >
      {(close) =>
        dim ? (
          <FilterValues
            dim={dim}
            onBack={() => setDim(null)}
            onPick={(v) => {
              onAdd(dim, v);
              close();
            }}
          />
        ) : (
          <div className="max-h-[360px] overflow-y-auto py-1.5">
            {FILTER_DIMS.map((d) => (
              <button
                key={d.dim}
                type="button"
                onClick={() => setDim(d.dim)}
                className="flex w-full items-center justify-between px-3.5 py-2 text-left text-sm hover:bg-hover"
              >
                {d.label}
                <Icon name="chevronRight" size={14} className="text-muted" />
              </button>
            ))}
          </div>
        )
      }
    </Popover>
  );
}

function FilterValues({ dim, onBack, onPick }: { dim: string; onBack: () => void; onPick: (v: string) => void }) {
  const { base, route } = useApp();
  const [q, setQ] = useState('');
  const meta = FILTER_DIMS.find((d) => d.dim === dim)!;
  const others = Object.fromEntries(Object.entries(route.filters).filter(([k]) => k !== dim));
  const url =
    dim === 'goal'
      ? `${base}/goals?period=30d`
      : `${base}/breakdown?${statsQuery({ ...route, filters: others }, { dim: dim === 'page' ? 'page' : dim, limit: '60' })}`;
  const data = useData<Row[] | { goals: Array<{ id: string; name: string; completions: number }> }>(url);
  const options = useMemo(() => {
    const d = data.data;
    if (!d) return [];
    if (!Array.isArray(d)) return d.goals.map((g) => ({ value: g.id, label: g.name, n: g.completions }));
    return d.map((r) => ({
      value: r.name,
      label: filterValueLabel(dim, r.name),
      n: dim === 'event' ? r.pageviews : r.visitors,
    }));
  }, [data.data, dim]);
  const shown = options.filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="flex items-center gap-1 p-2">
        <button
          type="button"
          onClick={onBack}
          className="grid h-7 w-7 place-items-center rounded-md hover:bg-hover"
          aria-label="Back"
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <Input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) =>
            e.key === 'Enter' && q && (meta.free || dim === 'source' || dim === 'utm_campaign') && onPick(q)
          }
          placeholder={meta.free ?? `Search ${meta.label.toLowerCase()}`}
          className="h-9 text-[15px]"
        />
      </div>
      <div className="max-h-[300px] overflow-y-auto py-1">
        {meta.free && q && (
          <button
            type="button"
            onClick={() => onPick(q)}
            className="flex w-full px-3 py-1.5 text-left text-sm hover:bg-hover"
          >
            Use “{q}”
          </button>
        )}
        {shown.slice(0, 60).map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onPick(o.value)}
            className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-hover"
          >
            <span className="flex min-w-0 items-center gap-2">
              <DimIcon dim={dim} value={o.value} size={15} />
              <span className="truncate">{o.label}</span>
            </span>
            <span className="tnum shrink-0 text-xs text-muted">{o.n}</span>
          </button>
        ))}
        {data.data && !shown.length && !meta.free && (
          <p className="px-3 py-3 text-xs text-muted">Nothing here for this period.</p>
        )}
        {!data.data && <p className="px-3 py-3 text-xs text-muted">Loading…</p>}
      </div>
    </div>
  );
}

function Segments({ canSave }: { canSave: boolean }) {
  const { base, route, canEdit } = useApp();
  const [v, setV] = useState(0);
  const list = useData<Segment[]>(`${base}/segments?v=${v}`);
  const [name, setName] = useState('');
  if (!list.data?.length && !canSave) return null;
  return (
    <Popover
      width={280}
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="press inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-xs text-ink-2 hover:bg-hover hover:text-ink"
        >
          Segments
          <Icon name="chevronDown" size={12} />
        </button>
      )}
    >
      {(close) => (
        <div className="py-1.5">
          {(list.data ?? []).map((s) => (
            <div key={s.id} className="group flex items-center justify-between gap-2 px-3 py-1 hover:bg-hover">
              <button
                type="button"
                className="min-w-0 flex-1 truncate py-0.5 text-left text-sm"
                onClick={() => {
                  navigate({ filters: s.filters });
                  close();
                }}
              >
                {s.name}
              </button>
              {canEdit && (
                <button
                  type="button"
                  className="hidden text-muted hover:text-down-bad group-hover:block"
                  aria-label={`Delete ${s.name}`}
                  onClick={() =>
                    void attempt(() => send('DELETE', `${base}/segments/${s.id}`)).then(() => setV((x) => x + 1))
                  }
                >
                  <Icon name="trash" size={14} />
                </button>
              )}
            </div>
          ))}
          {!list.data?.length && <p className="px-3 py-1.5 text-xs text-muted">Save filters you use often.</p>}
          {canSave && (
            <form
              className="mt-1 flex gap-1.5 px-3 pt-1"
              onSubmit={(e) => {
                e.preventDefault();
                void attempt(
                  () => send('POST', `${base}/segments`, { name, filters: route.filters }),
                  'Segment saved',
                ).then((ok) => {
                  if (ok) {
                    setName('');
                    setV((x) => x + 1);
                  }
                });
              }}
            >
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name these filters"
                className="h-9 text-[15px]"
              />
              <Button size="sm" variant="primary" type="submit">
                Save
              </Button>
            </form>
          )}
        </div>
      )}
    </Popover>
  );
}
