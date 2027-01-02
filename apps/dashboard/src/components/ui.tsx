import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { useGlide } from './glide';
import { Icon } from './icons';
import { CardGuard, Couldnt } from './Guard';
import { Sign } from './Sign';
import { usePhone } from '../media';
import { FailContext, useFailures } from '../onscreen';
import { showThem, type Said } from '../toasts';

// layout

export function Card({
  title,
  subtitle,
  right,
  children,
  className = '',
  pad = true,
  failed,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
  /** What this card shows couldn't be had (asked for above the card): the way to ask again. */
  failed?: (() => void) | null;
}) {
  return (
    <section className={`card ${pad ? 'p-4 sm:p-5' : ''} ${className}`}>
      {(title || right) && (
        <header className={`mb-3 flex flex-wrap items-start justify-between gap-3 ${pad ? '' : 'px-4 pt-4'}`}>
          <div className="flex min-w-0 max-w-full items-center gap-1">
            {title && <h3 className="min-w-0 text-[16px] font-semibold leading-tight tracking-[-0.01em]">{title}</h3>}
            {subtitle && <InfoTip>{subtitle}</InfoTip>}
          </div>
          {right && <div className="max-w-full">{right}</div>}
        </header>
      )}
      <CardBody failed={failed}>{children}</CardBody>
    </section>
  );
}

/**
 * A card's insides, guarded: what loads inside it reports here when it can't be had (api.ts), and a part that
 * fails while drawing is caught here. Either way only this card says "Couldn't load this", and the rest of
 * the page works. The insides stay mounted while hidden, so their own retries go on and the card fills in by
 * itself when they work.
 */
export function CardBody({ children, failed }: { children: ReactNode; failed?: (() => void) | null }) {
  const { sink, failing } = useFailures();
  const down = failing.length > 0 || Boolean(failed);
  return (
    <FailContext.Provider value={sink}>
      <CardGuard>
        {down && (
          <Couldnt
            retry={() => {
              failed?.();
              failing.forEach((f) => f.retry());
            }}
          />
        )}
        <div className={down ? 'hidden' : 'contents'}>{children}</div>
      </CardGuard>
    </FailContext.Provider>
  );
}

/**
 * A small (i) that shows a short explanation on hover or tap. On a phone the words come up from the bottom,
 * where there is room.
 */
export function InfoTip({ children, side = 'left' }: { children: ReactNode; side?: 'left' | 'right' }) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open || phone) return;
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, [open, phone]);
  // In a narrow window the words would run off the side: they step back until they fit.
  const words = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = words.current;
    if (!open || !el) return;
    const box = el.getBoundingClientRect();
    const past = box.right - (document.documentElement.clientWidth - 24);
    el.style.translate = `${past > 0 ? -past : Math.max(0, 24 - box.left)}px 0`;
  }, [open]);
  return (
    <span
      ref={ref}
      className="relative inline-flex"
      onMouseEnter={() => !phone && setOpen(true)}
      onMouseLeave={() => !phone && setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="What is this?"
        aria-expanded={open}
        className="info-key press grid h-7 w-7 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink-2"
      >
        <Icon name="info" size={15} />
      </button>
      {open &&
        (phone ? (
          <Sheet label="What is this?" onClose={() => setOpen(false)}>
            <div className="px-5 pb-4 pt-1 text-[17px] font-normal leading-relaxed text-ink-2">{children}</div>
          </Sheet>
        ) : (
          <span
            ref={words}
            role="tooltip"
            className={`pop fade-in absolute ${side === 'left' ? 'left-0' : 'right-0'} top-full z-30 mt-1 block w-[min(300px,80vw)] p-3 text-[16px] font-normal leading-snug text-ink-2`}
          >
            {children}
          </span>
        ))}
    </span>
  );
}

/**
 * A word or an icon that says more when you point at it, or tap it. The words are also there for screen
 * readers.
 */
export function Tip({
  tip,
  end,
  children,
  className = '',
}: {
  tip: string;
  end?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      tabIndex={0}
      data-tip={tip}
      className={`tip ${end ? 'tip-end' : ''} relative z-10 inline-flex items-center rounded-md ${className}`}
    >
      {children}
      <span className="sr-only">{tip}</span>
    </span>
  );
}

// controls

/**
 * For rows that scroll sideways on small screens (menus, tabs): fades the edge where more is hidden, so
 * people can tell there is more to see. Pair with the `edge-fade` class.
 */
export function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.dataset.fadeL = el.scrollLeft > 2 ? '1' : '';
      el.dataset.fadeR = el.scrollLeft < max - 2 ? '1' : '';
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);
  return ref;
}

/**
 * A row of tabs or choices: words, and a soft sheet that glides under the one you're on. When the row is
 * wider than its place it scrolls inside it: the edge fades where more is hidden, and the chosen one is
 * always brought into view.
 */
export function Seg({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  const strip = useEdgeFade<HTMLDivElement>();
  const glide = useGlide<HTMLDivElement>();
  const both = useCallback(
    (el: HTMLDivElement | null) => {
      strip.current = el;
      glide(el);
    },
    [strip, glide],
  );
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"]');
    if (!el || !on || el.scrollWidth <= el.clientWidth || shown.current === on.textContent) return;
    shown.current = on.textContent;
    const a = on.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (a.left < b.left + 24 || a.right > b.right - 24)
      el.scrollBy({ left: a.left - b.left - (b.width - a.width) / 2 });
  });
  return (
    <div ref={both} {...rest} className={`seg glide edge-fade no-scrollbar max-w-full overflow-x-auto ${className}`} />
  );
}

/**
 * A picture or table too wide for its card, which scrolls sideways inside it: its edge fades where more is
 * hidden.
 */
export function Sideways({ children }: { children: ReactNode }) {
  return (
    <div ref={useEdgeFade<HTMLDivElement>()} className="edge-fade scroll-thin overflow-x-auto">
      {children}
    </div>
  );
}

/** Tabs: words, and a soft wash under the one you're on. */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  size = 'sm',
}: {
  value: T;
  options: Array<[T, ReactNode]>;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <Seg role="tablist">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={v === value}
          onClick={() => onChange(v)}
          className={`shrink-0 ${size === 'md' ? '!h-9 !px-3.5' : ''}`}
        >
          {label}
        </button>
      ))}
    </Seg>
  );
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const BTN: Record<Variant, string> = {
  primary: 'btn-ink',
  secondary: 'btn-cap',
  ghost: 'btn-cap !text-muted hover:!text-ink',
  danger: 'btn-cap !text-down-bad',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: 'sm' | 'md';
  icon?: string;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
        size === 'sm' ? 'h-9 rounded-[10px] px-3 text-[16px]' : 'h-11 rounded-xl px-5 text-[16px]'
      } ${BTN[variant]} ${className}`}
    >
      {loading ? (
        <Spinner size={size === 'sm' ? 12 : 14} />
      ) : icon ? (
        <Icon name={icon} size={size === 'sm' ? 14 : 16} />
      ) : null}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  className = '',
  size = 16,
}: {
  icon: string;
  label: string;
  onClick?: () => void;
  className?: string;
  size?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`press inline-grid h-9 w-9 place-items-center rounded-[10px] text-ink-2 hover:bg-hover hover:text-ink ${className}`}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

const field = 'rt-field px-3.5';

/** Full width, 44px tall, 15px text, unless the caller's className sets its own width, height or size. */
function fieldClass(className: string, height: string | null): string {
  const has = (re: RegExp) => re.test(className);
  return [
    field,
    has(/(^|\s)w-/) ? '' : 'w-full',
    height && !has(/(^|\s)h-/) ? height : '',
    has(/(^|\s)text-(xs|sm|base|lg|\[)/) ? '' : 'text-sm',
    className,
  ]
    .filter(Boolean)
    .join(' ');
}

export function Input({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={fieldClass(className, 'h-11')} />;
}
export function Textarea({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={fieldClass(`py-2 ${className}`, null)} />;
}
export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={fieldClass(`pr-8 ${className}`, 'h-11')}>
      {children}
    </select>
  );
}

export function Field({
  label,
  hint,
  children,
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label
      className={`inline-flex cursor-pointer select-none items-center gap-2 text-sm ${disabled ? 'opacity-55' : ''}`}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-10 shrink-0 rounded-full transition ${checked ? 'bg-ink' : 'bg-[var(--switch-off)]'}`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full transition-all ${checked ? 'left-[18px] bg-page' : 'left-0.5 bg-white'}`}
        />
      </button>
      {label}
    </label>
  );
}

// feedback

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="animate-spin" data-wait aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

const STATUS = {
  good: { dot: 'bg-good', icon: '●' },
  warning: { dot: 'bg-warning', icon: '▲' },
  serious: { dot: 'bg-serious', icon: '◆' },
  critical: { dot: 'bg-critical', icon: '■' },
  neutral: { dot: 'bg-muted', icon: '○' },
  live: { dot: 'bg-neon', icon: '●' },
} as const;
export type StatusTone = keyof typeof STATUS;

/** Status is always dot + words, never color alone. */
export function Status({
  tone,
  children,
  className = '',
}: {
  tone: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs text-ink-2 ${className}`}>
      <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS[tone].dot}`} aria-hidden />
      {children}
    </span>
  );
}

export function Badge({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md bg-hover px-1.5 py-0.5 text-[15px] font-medium text-ink-2 ${className}`}
    >
      {children}
    </span>
  );
}

export function LiveDot({ on = true }: { on?: boolean }) {
  return (
    <span className="relative inline-flex h-2 w-2">
      {on && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--neon-2)] opacity-40" />
      )}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${on ? 'bg-[var(--neon-2)]' : 'bg-faint'}`} />
    </span>
  );
}

export function Empty({
  icon = 'info',
  title,
  children,
  action,
}: {
  icon?: string;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="keycap mb-4 grid h-12 w-12 place-items-center rounded-2xl text-ink">
        <Icon name={icon} size={20} />
      </div>
      <div className="text-balance text-[17px] font-semibold">{title}</div>
      {children && <div className="mt-1 w-full max-w-md text-balance text-sm text-ink-2">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-hover px-3 py-2 text-sm text-ink-2">
      <Status tone="critical">{error}</Status>
      {onRetry && (
        <Button size="sm" variant="ghost" icon="refresh" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

/** How a number moved since before: the same sign as on the dashboard (Sign.tsx). */
export function Delta({
  cur,
  prev,
  upIsGood = true,
  unit = '%',
}: {
  cur: number;
  prev: number;
  upIsGood?: boolean;
  unit?: '%' | 'pt';
}) {
  return <Sign now={cur} before={prev} upIsGood={upIsGood} points={unit === 'pt'} />;
}

/** The numbers of a screen side by side on one card, hairlines between them, instead of a box for each. */
export function Stats({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card rise stats ${className}`}>{children}</section>;
}

/** One of them: label, the number, how it changed. Clickable ones switch the chart. */
export function Stat({
  label,
  value,
  delta,
  sub,
  active,
  onClick,
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  delta?: ReactNode;
  sub?: ReactNode;
  active?: boolean;
  onClick?: () => void;
  hint?: string;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={hint}
      className={`stat relative flex min-w-0 flex-col justify-start text-left transition ${onClick ? 'press cursor-pointer hover:bg-hover' : ''} ${active ? '!bg-hover-strong' : ''}`}
      aria-pressed={onClick ? active : undefined}
    >
      <div className="text-[15px] leading-snug text-ink-2 sm:truncate">{label}</div>
      <span className="num mt-2 block truncate text-[30px]">{value}</span>
      {delta && <span className="mt-1.5 flex h-[26px] items-center">{delta}</span>}
      {sub && <div className="mt-1 text-[15px] leading-snug text-muted sm:truncate">{sub}</div>}
    </Tag>
  );
}

export function Progress({ value, tone = 's1' }: { value: number; tone?: 's1' | 'warning' | 'critical' }) {
  const color = tone === 'critical' ? 'bg-critical' : tone === 'warning' ? 'bg-warning' : 'bg-ink';
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-s1-bar">
      <div
        className={`h-full rounded-full ${color} transition-all`}
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

// lists

/**
 * A long list shows its first rows, and the rest open in place. Beside a short card a list of twenty left
 * half a screen of nothing. Two rows more than asked for are simply shown: they aren't worth a button.
 */
export function Short<T>({ rows, first, children }: { rows: T[]; first: number; children: (rows: T[]) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (rows.length <= first + 2) return <>{children(rows)}</>;
  return (
    <>
      {children(all ? rows : rows.slice(0, first))}
      <button
        type="button"
        onClick={() => setAll(!all)}
        aria-expanded={all}
        className="press mx-auto mt-2 flex h-10 items-center gap-1.5 rounded-full px-4 text-[15px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
      >
        {all ? 'Show fewer' : `See all ${rows.length}`}
        <Icon name="chevronDown" size={14} className={`transition-transform ${all ? 'rotate-180' : ''}`} />
      </button>
    </>
  );
}

/** Long words from somebody else, an AI's or a client's: their first lines, and the rest behind a press. */
export function Fold({
  lines = 2,
  children,
  className = '',
}: {
  lines?: number;
  children: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const look = () => setCut(el.scrollHeight > el.clientHeight + 2);
    look();
    const size = new ResizeObserver(look);
    size.observe(el);
    return () => size.disconnect();
  }, [open, children]);
  return (
    <div className={className}>
      <div
        ref={box}
        className="break-words"
        style={
          open
            ? undefined
            : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' }
        }
      >
        {children}
      </div>
      {(cut || open) && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="press mt-1 inline-flex items-center gap-1 text-[15px] text-muted hover:text-ink"
        >
          {open ? 'Less' : 'More'}
          <Icon name="chevronDown" size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      )}
    </div>
  );
}

// overlays

/**
 * One side panel at a time. A panel opened from inside another (a country in "Details" opening the people
 * from there) takes its place: one panel, one shade, never two. Its top left says where it came from ("‹
 * Countries") and goes back there; the cross closes them all. Escape steps back one (a question asked over a
 * panel first, then the panel).
 */
type Layer = { id: number; drawer: boolean; name: () => string | undefined; close: () => void };
const layers: Layer[] = [];
const layerWatchers = new Set<() => void>();
let layerSeq = 0;
function useLayer(open: boolean, drawer: boolean, name: string | undefined, onClose: () => void) {
  const [id] = useState(() => ++layerSeq);
  const [, redraw] = useState(0);
  const latest = useRef({ name, onClose });
  useLayoutEffect(() => {
    latest.current = { name, onClose };
  });
  // Before paint, so the panel underneath never shows for a frame.
  useLayoutEffect(() => {
    if (!open) return;
    const watch = () => redraw((n) => n + 1);
    layerWatchers.add(watch);
    layers.push({ id, drawer, name: () => latest.current.name, close: () => latest.current.onClose() });
    layerWatchers.forEach((w) => w());
    return () => {
      layerWatchers.delete(watch);
      const i = layers.findIndex((l) => l.id === id);
      if (i >= 0) layers.splice(i, 1);
      layerWatchers.forEach((w) => w());
    };
  }, [open, id, drawer]);
  const at = layers.findIndex((l) => l.id === id);
  const under = drawer && at > 0 && layers[at - 1]!.drawer ? layers[at - 1]! : null;
  return {
    top: at >= 0 && at === layers.length - 1,
    covered: drawer && at >= 0 && layers.slice(at + 1).some((l) => l.drawer),
    cameFrom: under?.name(),
    /** This panel and every panel it was opened from. */
    closeAll: () => {
      for (let i = layers.findIndex((l) => l.id === id); i >= 0 && layers[i]?.drawer; i--) layers[i]!.close();
    },
  };
}

/** Closes every side panel: for a press that leaves them all for another screen or filter. */
export function closePanels() {
  for (let i = layers.length - 1; i >= 0; i--) if (layers[i]?.drawer) layers[i]!.close();
}

function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open, onClose]);
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  width = 520,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const { top } = useLayer(open, false, undefined, onClose);
  useEscape(open && top, onClose);
  if (!open) return null;
  // Rendered at the end of <body>: an animated parent (page fade-in) would otherwise trap position: fixed.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/35 p-4 pt-[10vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" aria-modal className="pop fade-in w-full !rounded-[20px]" style={{ maxWidth: width }}>
        <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
          <h2 className="text-[20px] font-semibold tracking-tight">{title}</h2>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-6 pb-6 pt-2">{children}</div>
        {footer && <div className="flex justify-end gap-2 px-6 pb-5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open,
  onClose,
  title,
  name,
  children,
  width = 560,
  right,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  name?: string;
  children: ReactNode;
  width?: number;
  right?: ReactNode;
}) {
  const { top, covered, cameFrom, closeAll } = useLayer(
    open,
    true,
    name ?? (typeof title === 'string' ? title : undefined),
    onClose,
  );
  useEscape(open && top, onClose);
  if (!open) return null;
  return createPortal(
    <div
      className={`fixed inset-0 z-40 flex justify-end bg-black/30 ${covered ? 'invisible pointer-events-none' : ''}`}
      aria-hidden={covered || undefined}
      onMouseDown={(e) => e.target === e.currentTarget && closeAll()}
    >
      <aside
        role="dialog"
        aria-modal
        className={`flex h-full w-full flex-col bg-page ${cameFrom ? '' : 'slide-in'}`}
        style={{ maxWidth: width }}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0 flex-1 text-[20px] font-semibold tracking-tight">
            {title ||
              (cameFrom && (
                <button
                  type="button"
                  onClick={onClose}
                  className="press -ml-2 inline-flex h-9 max-w-full items-center gap-1 rounded-[10px] px-2 text-[16px] font-medium tracking-normal text-ink-2 hover:bg-hover hover:text-ink"
                >
                  <Icon name="chevronLeft" size={17} className="shrink-0" />
                  <span className="truncate">{cameFrom}</span>
                </button>
              ))}
          </div>
          {right}
          <IconButton icon="x" label="Close" onClick={closeAll} />
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-5">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}
/** How long a sheet takes to go down again (styles.css, .btm[data-leaving]). */
const LEAVES = 200;

/**
 * On a phone a menu comes up from the bottom, where the thumb is, as in any app. Pull it down by its grip,
 * press beside it, or press Escape, and it goes; the page behind it stays where it was.
 */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const from = useRef<{ y: number; at: number } | null>(null);
  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onClose, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : LEAVES);
  };
  useEscape(!leaving, leave);
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    return () => was?.focus?.({ preventScroll: true });
  }, []);
  const pulled = (e: ReactPointerEvent) => (from.current ? Math.max(0, e.clientY - from.current.y) : 0);
  const grip = {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      from.current = { y: e.clientY, at: e.timeStamp };
      e.currentTarget.setPointerCapture(e.pointerId);
      box.current!.dataset.pulling = '';
    },
    onPointerMove: (e: ReactPointerEvent) =>
      void (from.current && box.current?.style.setProperty('--pulled', `${pulled(e)}px`)),
    onPointerUp: (e: ReactPointerEvent) => {
      const by = pulled(e);
      const fast = by / Math.max(1, e.timeStamp - (from.current?.at ?? 0)) > 0.5;
      from.current = null;
      delete box.current!.dataset.pulling;
      if (by > 90 || (fast && by > 20)) leave();
      else box.current!.style.removeProperty('--pulled');
    },
    onPointerCancel: () => {
      from.current = null;
      delete box.current!.dataset.pulling;
      box.current!.style.removeProperty('--pulled');
    },
  };
  return createPortal(
    <div
      className="btm-back"
      data-leaving={leaving || undefined}
      onClick={(e) => e.target === e.currentTarget && leave()}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal
        aria-label={label}
        tabIndex={-1}
        className="btm"
        data-leaving={leaving || undefined}
      >
        <div className="btm-grip" aria-hidden {...grip} />
        <div className="btm-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * A key and what opens from it: under it on a computer, from the bottom on a phone. A press beside it or
 * Escape closes it.
 */
export function Popover({
  trigger,
  children,
  align = 'left',
  width = 260,
  className = '',
  label = 'Menu',
}: {
  trigger: (open: boolean, toggle: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
  className?: string;
  label?: string;
}) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Never past the edge of the screen (phones): slide it back in, and never wider than the screen.
  const [shift, setShift] = useState(0);
  const w = Math.min(width, window.innerWidth - 16);
  useLayoutEffect(() => {
    if (!open || phone || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const vw = window.innerWidth;
    if (align === 'left') {
      const over = r.left + w - (vw - 8);
      setShift(over > 0 ? -Math.min(over, r.left - 8) : 0);
    } else {
      const under = 8 - (r.right - w);
      setShift(under > 0 ? under : 0);
    }
  }, [open, align, w, phone]);
  useEffect(() => {
    if (!open || phone) return;
    const on = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', on);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', on);
      window.removeEventListener('keydown', key);
    };
  }, [open, phone]);
  return (
    <div className={`relative ${className}`} ref={ref}>
      {trigger(open, () => setOpen(!open))}
      {open &&
        (phone ? (
          <Sheet label={label} onClose={() => setOpen(false)}>
            {children(() => setOpen(false))}
          </Sheet>
        ) : (
          <div
            className="pop fade-in absolute z-40 mt-1.5"
            style={{ width: w, ...(align === 'right' ? { right: -shift } : { left: shift }) }}
          >
            {children(() => setOpen(false))}
          </div>
        ))}
    </div>
  );
}

/**
 * Ask before doing something that can't be undone. Optionally require typing a word, and the password too. An
 * action that answers `false` (it failed, and said why) leaves the question open, so nothing has to be typed
 * again.
 */
export function Confirm({
  open,
  onClose,
  title,
  children,
  confirmLabel = 'Delete',
  keepLabel = 'Cancel',
  typeToConfirm,
  must,
  password,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  /** the way out, in its own words where "Cancel" could be read as the other button */
  keepLabel?: string;
  typeToConfirm?: string;
  /** something they have to say first, as a box they tick themselves */
  must?: string;
  /** ask for the person's password as well (deleting an account or a workspace) */
  password?: boolean;
  onConfirm: (password: string) => Promise<unknown> | void;
}) {
  const [typed, setTyped] = useState('');
  const [secret, setSecret] = useState('');
  const [said, setSaid] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTyped('');
    setSecret('');
    setSaid(false);
  }, [open]);
  const ok =
    (!must || said) &&
    (!typeToConfirm || typed.trim().toLowerCase() === typeToConfirm.toLowerCase()) &&
    (!password || secret.length > 0);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {keepLabel}
          </Button>
          <Button
            variant="danger"
            disabled={!ok}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                if ((await onConfirm(secret)) !== false) onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-ink-2">
        {children}
        {must && (
          <label className="press flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-hover px-4 py-2.5 text-[16px] text-ink">
            <input
              type="checkbox"
              checked={said}
              onChange={(e) => setSaid(e.target.checked)}
              className="size-5 shrink-0 accent-[var(--ink)]"
            />
            {must}
          </label>
        )}
        {typeToConfirm && (
          <Field
            label={
              <>
                Type <b className="text-ink">{typeToConfirm}</b> to confirm
              </>
            }
          >
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          </Field>
        )}
        {password && (
          <Field label="Your password">
            <Input
              type="password"
              autoComplete="current-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
        )}
      </div>
    </Modal>
  );
}

// copy

export function useCopy(): [string | null, (text: string, key?: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return [
    copied,
    (text, key = text) => {
      void navigator.clipboard?.writeText(text);
      setCopied(key);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1500);
    },
  ];
}

/** One line you can copy (addresses, keys, short links). */
export function CopyField({ value, label, mono = true }: { value: string; label?: ReactNode; mono?: boolean }) {
  const [copied, copy] = useCopy();
  const id = useId();
  return (
    <div className="min-w-0">
      {label && (
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
          {label}
        </label>
      )}
      <div className="copy-line">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
          className={`bare-input min-w-0 flex-1 bg-transparent py-1 text-[15px] outline-none ${mono ? 'font-mono' : ''}`}
        />
        <CopyWord copied={Boolean(copied)} onClick={() => copy(value)} />
      </div>
    </div>
  );
}

/** The word Copy, which becomes Copied. */
function CopyWord({ copied, onClick }: { copied: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[15px] font-medium hover:bg-hover"
    >
      <Icon name={copied ? 'check' : 'copy'} size={15} />
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Code with the word Copy. */
export function CodeBlock({ code, wrap }: { code: string; wrap?: boolean }) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex items-start rounded-xl bg-[var(--field)]">
      <pre
        className={`scroll-thin min-w-0 flex-1 py-4 pl-4 font-mono text-[15px] leading-relaxed ${wrap ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto'}`}
      >
        {code}
      </pre>
      <div className="shrink-0 p-2">
        <CopyWord copied={Boolean(copied)} onClick={() => copy(code)} />
      </div>
    </div>
  );
}

// people

// tiny charts

/** Small bar chart (e.g. clicks per minute) with a hover readout. */
export function MiniBars({
  values,
  labels,
  height = 56,
  format = (v: number) => String(v),
  showLabels = false,
}: {
  values: number[];
  labels?: string[];
  height?: number;
  format?: (v: number) => string;
  /** print the labels under the bars (for a handful of bars, like months) */
  showLabels?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...values, 1);
  return (
    <div className="relative">
      <div className="flex items-end gap-[2px]" style={{ height }} onMouseLeave={() => setHover(null)}>
        {values.map((v, i) => (
          <div key={i} className="relative flex h-full max-w-12 flex-1 items-end" onMouseEnter={() => setHover(i)}>
            <div
              className={`w-full rounded-t-[3px] transition-colors ${hover === i ? 'bg-ink' : v ? 'bg-d2' : 'bg-s1-bar'}`}
              style={{ height: `${Math.max(v ? 6 : 3, (v / max) * 100)}%` }}
            />
            {hover === i && (
              <div
                className={`pop pointer-events-none absolute bottom-full z-10 mb-1.5 whitespace-nowrap px-2 py-1 text-xs ${i < values.length / 2 ? 'left-0' : 'right-0'}`}
              >
                <b className="tnum">{format(v)}</b> <span className="text-ink-2">{labels?.[i] ?? ''}</span>
              </div>
            )}
          </div>
        ))}
      </div>
      {showLabels && labels && (
        <div className="mt-1 flex gap-[2px]">
          {labels.map((l, i) => (
            <div key={i} className="max-w-12 flex-1 truncate text-center text-[15px] text-muted">
              {l}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// toasts

export function Toaster() {
  const [items, setItems] = useState<Array<Said & { id: number }>>([]);
  useEffect(() => {
    let n = 0;
    return showThem((d) => {
      const id = ++n;
      // The same words twice in a row are one note, not a stack ("Saved", "Saved").
      setItems((xs) => [...xs.filter((x) => x.text !== d.text).slice(-3), { id, ...d }]);
      // As long as it takes to read it.
      setTimeout(
        () => setItems((xs) => xs.filter((x) => x.id !== id)),
        Math.max(d.tone === 'bad' ? 6000 : 3500, d.text.length * 70),
      );
    });
  }, []);
  return (
    <div
      className="pointer-events-none fixed bottom-[calc(16px+var(--dock))] left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2"
      role="status"
      aria-live="polite"
    >
      {items.map((t) => (
        <div
          key={t.id}
          className="pop fade-in pointer-events-auto flex max-w-[90vw] items-center gap-2 px-3.5 py-2.5 text-sm"
        >
          <Status tone={t.tone === 'good' ? 'good' : t.tone === 'bad' ? 'critical' : 'live'}>
            <span className="text-ink">{t.text}</span>
          </Status>
        </div>
      ))}
    </div>
  );
}
