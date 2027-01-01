import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { countMove } from '../dayline';
import { compact, money } from '../format';
import { useGlide } from './glide';
import { Icon } from './icons';
import { settled } from '../motion';
import { Sign } from './Sign';
import { CardBody, Drawer, Input, useEdgeFade } from './ui';
import { OnscreenContext, useFailing, type Near } from '../onscreen';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useGrow(value: number, draw: (v: number) => void, ms = 600): void {
  const at = useRef<number | null>(null);
  const how = useRef(draw);
  how.current = draw;
  useLayoutEffect(() => {
    const from = at.current ?? (settled() ? value : 0);
    if (reduced() || from === value) {
      at.current = value;
      how.current(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - start) / ms));
      const v = from + (value - from) * (1 - (1 - k) ** 3);
      at.current = k < 1 ? v : value;
      how.current(at.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    step(start);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
}

export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const el = useRef<HTMLSpanElement>(null);
  useGrow(value, (v) => {
    if (el.current) el.current.textContent = format(Number.isInteger(value) ? Math.round(v) : v);
  });
  return <span ref={el}>{format(value)}</span>;
}

type TabDef<T extends string> = [T, ReactNode];

export function TabCard<T extends string>({
  tabs,
  tab,
  onTab,
  right,
  children,
  className = '',
  style,
  near,
  onIntent,
}: {
  tabs: Array<TabDef<T>>;
  tab: T;
  onTab: (t: T) => void;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  near?: Near<HTMLElement>;
  onIntent?: () => void;
}) {
  const strip = useEdgeFade<HTMLDivElement>();
  const glide = useGlide<HTMLDivElement>();
  const both = useCallback(
    (el: HTMLDivElement | null) => {
      strip.current = el;
      glide(el);
    },
    [strip, glide],
  );
  const [pressed, setPressed] = useState(false);
  return (
    <section
      ref={near?.ref}
      className={`card rise flex flex-col p-3.5 ${className}`}
      style={style}
      data-pressed={pressed || undefined}
    >
      <header className="flex items-center justify-between gap-2 pb-2">
        <div
          ref={both}
          className="seg seg-card glide edge-fade no-scrollbar min-w-0 max-w-full overflow-x-auto"
          role="tablist"
          onPointerEnter={onIntent}
          onTouchStart={onIntent}
          onFocus={onIntent}
        >
          {tabs.map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={v === tab}
              onClick={() => {
                setPressed(true);
                onTab(v);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {right && <div className="flex shrink-0 items-center gap-1 pr-1">{right}</div>}
      </header>
      <div className="flex min-h-0 flex-1 flex-col px-1.5 pb-1">
        <TabCardBody near={near}>{children}</TabCardBody>
      </div>
    </section>
  );
}

function TabCardBody({ near, children }: { near?: Near<HTMLElement>; children: ReactNode }) {
  const outside = useFailing(near?.where);
  const body = near ? <OnscreenContext.Provider value={near.where}>{children}</OnscreenContext.Provider> : children;
  return <CardBody failed={outside.length ? () => outside.forEach((f) => f.retry()) : null}>{body}</CardBody>;
}

export function SeeAll({ n, shown, onClick }: { n: number; shown: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press group mt-auto flex h-10 w-full shrink-0 items-center justify-center gap-1 rounded-[10px] text-[15px] font-medium text-muted hover:bg-hover hover:text-ink"
    >
      {n > shown ? `See all ${n >= 100 ? '100+' : n}` : 'See more numbers'}
      <Icon name="chevronRight" size={14} className="transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}

export function HeaderButton({
  icon,
  label,
  onClick,
  active,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`press grid h-8 w-8 place-items-center rounded-[10px] ${active ? 'bg-s1-wash text-s1-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}
    >
      <Icon name={icon} size={17} />
    </button>
  );
}

export interface RankRow {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  visitors: number;
  revenue?: number;
  text?: string;
  hint?: string;
  note?: string;
  hue?: string;
  conversion?: number;
  before?: number | null;
}

export type SortBy = 'visitors' | 'revenue';

export function RowBar({
  w,
  was,
  hue,
  inset = 12,
  end,
  under = false,
  className = '',
}: {
  w: number;
  was?: number | null;
  hue?: string;
  inset?: number;
  end?: number;
  under?: boolean;
  className?: string;
}) {
  const pc = (v: number) => `${Math.min(100, Math.max(0, v)).toFixed(1)}%`;
  const held = was !== undefined && was !== null;
  const stays = held ? Math.min(w, was) : w;
  return (
    <span
      className={`rowbar ${under ? 'rowbar-under' : ''} ${held ? 'rowbar-then' : ''} ${className}`}
      style={
        {
          '--w': pc(Math.max(w > 0 || !held ? 1.5 : 0, stays)),
          ...(under ? {} : { insetInlineStart: inset, insetInlineEnd: end ?? inset }),
          ...(hue ? { '--hue': hue } : {}),
        } as CSSProperties
      }
      aria-hidden
    >
      <i />
      {held && w !== was && (
        <b data-way={w > was ? 'up' : 'down'} style={{ left: pc(stays), width: pc(Math.abs(w - was)) }} />
      )}
    </span>
  );
}

export function BarRows({
  rows,
  currency,
  sortBy = 'visitors',
  onSelect,
  limit = 8,
  empty,
  unit = 'visitors',
  showMoney = true,
  detail = false,
}: {
  rows: RankRow[];
  currency: string;
  sortBy?: SortBy;
  onSelect?: (key: string) => void;
  limit?: number;
  empty?: ReactNode;
  unit?: string;
  showMoney?: boolean;
  detail?: boolean;
}) {
  const sorted = useMemo(
    () =>
      sortBy === 'revenue'
        ? [...rows].sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0) || b.visitors - a.visitors)
        : rows,
    [rows, sortBy],
  );
  if (!rows.length)
    return (
      <div className="grid flex-1 place-items-center py-10 text-center text-sm text-muted">
        {empty ?? 'Nothing here yet for this period.'}
      </div>
    );
  const signs = sortBy === 'visitors' && rows.some((r) => r.before !== undefined && r.before !== null);
  const maxV = Math.max(...rows.map((r) => Math.max(r.visitors, signs ? (r.before ?? 0) : 0)), 1);
  const maxR = Math.max(...rows.map((r) => r.revenue ?? 0), 0);
  const money_ = showMoney && maxR > 0 && (detail || !signs);
  return (
    <ul className="space-y-[3px]">
      {sorted.slice(0, limit).map((r, i) => {
        const w = (sortBy === 'revenue' && maxR > 0 ? (r.revenue ?? 0) / maxR : r.visitors / maxV) * 100;
        const Tag = onSelect ? 'button' : 'div';
        return (
          <li key={r.key} style={{ '--i': i } as React.CSSProperties}>
            <Tag
              type={onSelect ? 'button' : undefined}
              onClick={onSelect ? () => onSelect(r.key) : undefined}
              title={r.hint ?? (onSelect ? 'Show only this' : undefined)}
              className={`group relative flex h-[48px] w-full items-center gap-3 rounded-[10px] px-2.5 text-left text-[16px] ${onSelect ? 'cursor-pointer hover:bg-hover' : ''}`}
            >
              {r.icon && <span className="grid w-6 shrink-0 place-items-center">{r.icon}</span>}
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2.5 leading-[22px]">
                  <span className="truncate">{r.label}</span>
                  {r.note && <span className="tnum shrink-0 text-[15px] text-muted">{r.note}</span>}
                </span>
                <RowBar
                  w={w}
                  was={signs ? ((r.before ?? 0) / maxV) * 100 : undefined}
                  hue={sortBy === 'revenue' ? 'var(--bar-money)' : r.hue}
                  under
                />
              </span>
              <span className={`tnum relative shrink-0 text-right font-semibold ${detail ? 'w-[64px]' : 'w-[50px]'}`}>
                {compact(r.visitors)}
              </span>
              {signs && (
                <span className="flex w-[56px] shrink-0 justify-end">
                  <Sign
                    now={r.visitors}
                    before={r.before ?? 0}
                    sure={countMove(r.visitors, r.before ?? 0) !== 'same'}
                    small
                  />
                </span>
              )}
              {money_ && (
                <span className="tnum relative w-[58px] shrink-0 text-right text-muted">
                  {r.revenue ? money(r.revenue, currency, { compact: true }) : <span className="text-faint">—</span>}
                </span>
              )}
              {money_ && detail && (
                <span className="tnum relative w-[58px] shrink-0 text-right text-muted">
                  {r.conversion ? `${r.conversion.toFixed(1)}%` : <span className="text-faint">—</span>}
                </span>
              )}
            </Tag>
          </li>
        );
      })}
      {rows.length === 0 && <li className="sr-only">{unit}</li>}
    </ul>
  );
}

export function AllRows({
  open,
  onClose,
  title,
  rows,
  currency,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  rows: RankRow[];
  currency: string;
  onSelect?: (key: string) => void;
}) {
  const [q, setQ] = useState('');
  const shown = q ? rows.filter((r) => (r.text ?? r.key).toLowerCase().includes(q.toLowerCase())) : rows;
  const paid = rows.some((r) => (r.revenue ?? 0) > 0);
  const signs = rows.some((r) => r.before !== undefined && r.before !== null);
  const here = rows.filter((r) => r.visitors > 0 || r.revenue).length;
  return (
    <Drawer open={open} onClose={onClose} title={title} width={560}>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="mb-3 mt-1" autoFocus />
      <div className="mb-1 flex items-center gap-3 px-3 text-[15px] text-muted">
        <span className="flex-1">{here.toLocaleString('en-US')} in all</span>
        <span className="w-[64px] text-right">Visitors</span>
        {signs && <span className="w-[56px]" aria-hidden />}
        {paid && <span className="w-[58px] text-right">Revenue</span>}
        {paid && (
          <span className="w-[58px] text-right" title="Share of these visitors who bought">
            Bought
          </span>
        )}
      </div>
      <BarRows rows={shown} currency={currency} limit={500} detail onSelect={onSelect} />
    </Drawer>
  );
}

export function StepRing({ done, total }: { done: number; total: number }) {
  return (
    <span className="relative block h-9 w-9 shrink-0">
      <svg width="36" height="36" className="-rotate-90" aria-hidden>
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--grid)" strokeWidth="4" />
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke="var(--d1)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${(94.2 * done) / total} 94.2`}
        />
      </svg>
      <span className="tnum absolute inset-0 grid place-items-center text-[15px] font-semibold">
        {done}/{total}
      </span>
    </span>
  );
}

export function ScoreRing({
  value,
  size = 112,
  stroke = 9,
  label,
}: {
  value: number;
  size?: number;
  stroke?: number;
  label?: ReactNode;
}) {
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <RingArc value={value} size={size} stroke={stroke} track="var(--s1-bar)" ink="var(--d1)" />
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="num text-[30px]">
            <CountUp value={Math.round(value)} format={(n) => String(n)} />
          </div>
          {label && <div className="mt-1 text-[15px] text-muted">{label}</div>}
        </div>
      </div>
    </div>
  );
}

export const toneOf = (v: number) =>
  v >= 80
    ? { ink: 'var(--ring-good)', word: 'Good' }
    : v >= 50
      ? { ink: 'var(--ring-fair)', word: 'Fair' }
      : { ink: 'var(--ring-bad)', word: 'Needs work' };

export function RingArc({
  value,
  size,
  stroke,
  track,
  ink,
  ms,
}: {
  value: number | null;
  size: number;
  stroke: number;
  track: string;
  ink: string;
  ms?: number;
}) {
  const arc = useRef<SVGCircleElement>(null);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const off = (v: number) => c * (1 - Math.max(0, Math.min(100, v)) / 100);
  useGrow(value ?? 0, (v) => arc.current?.setAttribute('stroke-dashoffset', off(v).toFixed(2)), ms);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
      {value !== null && (
        <circle
          ref={arc}
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={ink}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={off(value)}
        />
      )}
    </svg>
  );
}

export function Change({
  cur,
  prev,
  upIsGood = true,
  unit = '%',
  quiet = false,
  real = true,
}: {
  cur: number;
  prev: number;
  upIsGood?: boolean;
  unit?: '%' | 'pt';
  quiet?: boolean;
  real?: boolean;
}) {
  if (quiet && (cur === prev || (unit !== 'pt' && prev === 0))) return null;
  return <Sign now={cur} before={prev} sure={real} upIsGood={upIsGood} points={unit === 'pt'} />;
}
export function KindWord({
  kind,
  inverted,
  first,
}: {
  kind: 'warning' | 'opportunity' | 'win';
  inverted?: boolean;
  first?: boolean;
}) {
  const word =
    kind === 'warning'
      ? first
        ? 'Fix this first'
        : 'Fix'
      : kind === 'win'
        ? 'Going well'
        : first
          ? 'Best idea now'
          : 'Idea';
  return <span className={`text-[15px] font-medium ${inverted ? 'text-invert-2' : 'text-muted'}`}>{word}</span>;
}

export function PathChip({ path, className = '' }: { path: string; className?: string }) {
  return (
    <span
      className={`inline-block max-w-full truncate rounded-md bg-hover px-1.5 py-0.5 font-mono text-[15px] text-ink-2 ${className}`}
    >
      {path}
    </span>
  );
}
