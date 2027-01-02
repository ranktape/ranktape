import { useState } from 'react';
import { useData } from '../api';
import { useApp } from '../context';
import { shortDate } from '../format';
import { CopyPrompt } from '../pages/grow/shared';
import { Icon } from './icons';
import { Sign } from './Sign';

/**
 * Where the clicks went (server: gsc/why.ts): a receipt for the change against the period before. The first
 * bar is what the site had, each line takes its piece off or adds one, and the last bar is what it has now.
 * They add up to the click. Red pieces can be won back; grey ones are nobody's fault; green ones are new.
 */
type Id = 'left' | 'place' | 'press' | 'demand' | 'joined' | 'small';
interface Line {
  id: Id;
  clicks: number;
  says: string;
  notes: string[];
  searches: Array<{
    query: string;
    page: string;
    did: number;
    expected: number | null;
    clicks: [number, number];
    position: [number, number];
    shown: [number, number];
  }>;
  pages: Array<{ page: string; clicks: [number, number] }>;
}
type WhyData =
  | { available: false; why: 'short' | 'few' | 'none' }
  | {
      available: true;
      from: string;
      to: string;
      prevFrom: string;
      prevTo: string;
      before: number;
      now: number;
      change: number;
      real: boolean;
      usual: number;
      title: string;
      then: string;
      lines: Line[];
      prompt: string | null;
    };

const day = (d: string) => shortDate(Date.parse(`${d}T12:00:00`));
const num = (n: number) => n.toLocaleString('en-US');
const pathOf = (page: string) => (page.includes('/') ? page.slice(page.indexOf('/')) : '/');
const kindOf = (l: Line) => (l.clicks > 0 ? 'more' : l.id === 'demand' || l.id === 'small' ? 'calm' : 'lost');

export function WhyClicks({ page }: { page?: string }) {
  const { base, qs, site } = useApp();
  const { data: d } = useData<WhyData>(`${base}/gsc/why?${qs}${page ? `&page=${encodeURIComponent(page)}` : ''}`);
  const [open, setOpen] = useState<Id | null>(null);
  const [all, setAll] = useState(false);
  if (!d?.available || (!d.lines.length && !d.real)) return null;

  // Losses first, the largest on top, then what came back: the bars walk down and up again to where the site
  // is now.
  const lines = [...d.lines].sort(
    (a, b) => Number(a.clicks > 0) - Number(b.clicks > 0) || Math.abs(b.clicks) - Math.abs(a.clicks),
  );
  let at = d.before;
  const steps = lines.map((l) => {
    const from = at;
    at += l.clicks;
    return { l, lo: Math.min(from, at), hi: Math.max(from, at) };
  });
  const most = Math.max(d.before, d.now, ...steps.map((s) => s.hi), 1);
  const pct = (n: number) => `${(Math.max(0, n) / most) * 100}%`;
  const shown = d.real || all;

  // The one reason that did the most of it: the title says it, the bars show the rest.
  const main = d.real
    ? [...d.lines]
        .filter((l) => l.clicks > 0 === d.change > 0)
        .sort((x, y) => Math.abs(y.clicks) - Math.abs(x.clicks))[0]
    : undefined;

  return (
    <section className="card rise p-4 sm:p-5" aria-label="Where the clicks went">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-[19px] font-semibold tracking-[-0.015em]"
          title={`${d.title}. ${d.then}`}
        >
          <Sign now={d.now} before={d.before} as={d.change} sure={d.real} />
          {main ? main.says : d.real ? 'Clicks' : 'No real change'}
        </h2>
        {d.prompt && <CopyPrompt id="why" text={d.prompt} />}
        {!d.real && (
          <button
            type="button"
            onClick={() => setAll(!all)}
            aria-expanded={all}
            aria-label="See the parts"
            className="press grid h-10 w-10 place-items-center rounded-full text-muted hover:bg-hover hover:text-ink"
          >
            <Icon
              name="chevronDown"
              size={18}
              className={`transition-transform duration-200 ${all ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      </div>

      {shown && (
        <ol className="why mt-3" style={{ '--n': steps.length } as React.CSSProperties}>
          <Row
            label="Before"
            when={`${day(d.prevFrom)} – ${day(d.prevTo)}`}
            value={num(d.before)}
            lo="0%"
            wide={pct(d.before)}
            kind="whole"
            i={0}
          />
          {steps.map(({ l, lo, hi }, i) => {
            const can = l.searches.length > 0 || l.pages.length > 0 || l.notes.length > 0;
            const on = open === l.id;
            return (
              <Row
                key={l.id}
                label={l.says}
                value={signed(l.clicks)}
                lo={pct(lo)}
                wide={pct(hi - lo)}
                kind={kindOf(l)}
                i={i + 1}
                onOpen={can ? () => setOpen(on ? null : l.id) : undefined}
                on={on}
              >
                {on && <Behind l={l} />}
              </Row>
            );
          })}
          <Row
            label="Now"
            when={`${day(d.from)} – ${day(d.to)}`}
            value={num(d.now)}
            lo="0%"
            wide={pct(d.now)}
            kind="whole"
            i={steps.length + 1}
            last
          />
        </ol>
      )}
      <span className="sr-only">{`Clicks from Google to ${site.domain}: ${num(d.before)} before, ${num(d.now)} now.`}</span>
    </section>
  );
}

function Row({
  label,
  when,
  value,
  lo,
  wide,
  kind,
  i,
  last,
  onOpen,
  on,
  children,
}: {
  label: string;
  when?: string;
  value: string;
  lo: string;
  wide: string;
  kind: 'whole' | 'lost' | 'calm' | 'more';
  i: number;
  last?: boolean;
  onOpen?: () => void;
  on?: boolean;
  children?: React.ReactNode;
}) {
  const inner = (
    <>
      <span className="why-says" title={when}>
        <span className={`flex items-center gap-1.5 text-[16px] ${kind === 'whole' ? 'text-muted' : 'font-medium'}`}>
          {label}
          {onOpen && (
            <Icon
              name="chevronDown"
              size={15}
              className={`shrink-0 text-muted transition-transform duration-200 ${on ? 'rotate-180' : ''}`}
            />
          )}
        </span>
      </span>
      <span className="why-track" aria-hidden="true">
        <span className="why-bar" data-kind={kind} style={{ left: lo, width: wide }} />
      </span>
      <span className={`why-num num ${kind === 'whole' ? 'text-[20px] font-semibold' : 'text-[17px] font-medium'}`}>
        {value}
      </span>
    </>
  );
  return (
    <li
      data-line={last ? 'now' : i === 0 ? 'before' : label}
      className={last ? 'why-total' : ''}
      style={{ '--i': i } as React.CSSProperties}
    >
      {onOpen ? (
        <button type="button" onClick={onOpen} aria-expanded={on} className="why-row why-press">
          {inner}
        </button>
      ) : (
        <div className="why-row">{inner}</div>
      )}
      {children}
    </li>
  );
}

/**
 * What a line is about, for one search: its place, how many looked for it, or how many pressed against how
 * many would have.
 */
function proof(id: Id, s: Line['searches'][number]): string {
  if (id === 'place' && s.position[0] > 0 && s.position[1] > 0) return `place ${s.position[0]} → ${s.position[1]}`;
  if (id === 'demand') return `shown ${num(s.shown[0])} → ${num(s.shown[1])}`;
  if (id === 'press' && typeof s.expected === 'number' && s.shown[1] > 0)
    return `${Math.round((s.clicks[1] / s.shown[1]) * 1000) / 10}% press it, ${s.expected}% expected`;
  return `${num(s.clicks[0])} → ${num(s.clicks[1])} clicks`;
}
const signed = (n: number) => `${n > 0 ? '+' : '−'}${num(Math.abs(n))}`;

/** The searches (or pages) behind a line: what each did to it, and the two numbers that show it. */
function Behind({ l }: { l: Line }) {
  return (
    <ul className="fade-in mb-3 mt-1 space-y-2 border-l-2 border-[var(--hover)] pl-4 text-[15px]">
      {l.notes.map((n) => (
        <li key={n} className="leading-snug text-ink-2">
          {n}
        </li>
      ))}
      {l.searches.map((s) => (
        <li key={s.query} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5">
          <span className="min-w-0">
            <span className="break-words font-medium">{s.query}</span>{' '}
            <span className="break-words text-muted">{pathOf(s.page)}</span>
          </span>
          <span className="tnum flex shrink-0 items-baseline gap-4 text-muted">
            {proof(l.id, s)}
            {s.did !== 0 && (
              <b className="min-w-9 text-right font-medium text-ink" data-did={s.did}>
                {signed(s.did)}
              </b>
            )}
          </span>
        </li>
      ))}
      {l.pages.map((p) => (
        <li key={p.page} className="flex flex-wrap items-baseline justify-between gap-x-6">
          <span className="min-w-0 break-words font-medium">{pathOf(p.page)}</span>
          <span className="tnum shrink-0 text-muted">
            {num(p.clicks[0])} → {num(p.clicks[1])} clicks
          </span>
        </li>
      ))}
    </ul>
  );
}
