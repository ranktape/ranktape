import type { HitReceipt } from '@ranktape/shared';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useData } from '../api';
import { useApp } from '../context';
import { compact, shortDate, timeAgo } from '../format';
import { FailContext } from '../onscreen';
import { Icon } from './icons';
import { Robots, type Robot } from './Robots';
import { Spinner } from './ui';

/** The most it is tall, with a robot of many names opened in it, and the room it keeps to the edge. */
const TALL = 436;

/**
 * The receipt under Home's numbers (apps/server/src/ingest/receipt.ts): press it and see how they were made.
 * Hits that arrived, what was kept out and why, repeats, pings, what was counted, what never reached us, and
 * how fresh the newest one is. It prints top to bottom like a till roll: the order is the order a hit goes
 * through the door. When robots were kept out, the key says how many: nobody finds a guard who never speaks.
 */
export function ReceiptButton({ robots = 0, waiting = false }: { robots?: number; waiting?: boolean }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const open = at !== null;
  // It floats above the page (the chart's card clips what sticks out), under its button, and follows it on
  // scroll.
  useEffect(() => {
    if (!open) return;
    const place = () => button.current && setAt(button.current.getBoundingClientRect());
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!paper.current?.contains(t) && !button.current?.contains(t)) setAt(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const w = Math.min(380, window.innerWidth - 16);
  // Under its button, and in a low window as much higher as it takes: the whole receipt is read without
  // scrolling.
  const top = at ? Math.max(8, Math.min(at.bottom + 6, window.innerHeight - TALL)) : 0;
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setAt(open ? null : (button.current?.getBoundingClientRect() ?? null))}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`receipt-key press inline-flex h-[38px] items-center gap-1.5 rounded-[10px] px-2.5 text-[15px] font-medium ${open ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'} ${waiting ? 'invisible' : 'fade-in'}`}
        title={
          robots > 0
            ? `${robots.toLocaleString('en-US')} robot hits kept out. How these numbers were made`
            : 'How these numbers were made'
        }
      >
        {robots > 0 ? (
          <>
            <Icon name="robot" size={19} />
            <span className="tnum max-sm:hidden" aria-hidden>
              {compact(robots)}
            </span>
            <span className="sr-only">{robots.toLocaleString('en-US')} robot hits kept out</span>
          </>
        ) : (
          <>
            <Icon name="receipt" size={18} />
            <span className="sr-only">Receipt</span>
          </>
        )}
      </button>
      {at &&
        createPortal(
          <div
            ref={paper}
            className="pop fade-in fixed z-50 overflow-auto"
            style={{
              width: w,
              top,
              maxHeight: window.innerHeight - top - 8,
              left: Math.max(8, Math.min(at.right - w, window.innerWidth - w - 8)),
            }}
          >
            <FailContext.Provider value={null}>
              <Paper />
            </FailContext.Provider>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Short names for why a hit was kept out (the ledger's words are longer; ingest/ledger.ts REFUSAL_WORDS). */
const KEPT: Record<string, string> = {
  bot: 'Robots that say so',
  posing: 'Robots posing as people',
  names: 'One robot, many names',
  spam: 'Robots sent by spam links',
  excluded: 'Left out by you',
  private: 'Private pages',
  stale: 'For a visit that had ended',
  unwatched: "Parts you don't watch",
  host: "Not your site's page",
  origin: "Sent by another site's page",
  wrong_site: 'For another site',
  busy: 'Too many at once',
  too_big: 'Too big to be a hit',
  bad_json: 'Not readable',
  invalid: 'Not a hit',
  unknown_site: 'For no site',
  error: 'Our error',
};

/** The receipt first, whole. Its line about one robot under many names opens that robot in the same place. */
function Paper() {
  const { base, qs } = useApp();
  const [unmasked, setUnmasked] = useState(false);
  const found = useData<{ robots: Robot[] }>(`${base}/robots?${qs}`);
  const robots = found.data?.robots ?? [];
  return unmasked && robots.length > 0 ? (
    <Robots robots={robots} onBack={() => setUnmasked(false)} />
  ) : (
    <ReceiptPaper onRobots={robots.length > 0 ? () => setUnmasked(true) : undefined} />
  );
}

function ReceiptPaper({ onRobots }: { onRobots?: () => void }) {
  const { base, qs, route } = useApp();
  const r = useData<HitReceipt>(`${base}/receipt?${qs}`);
  // "Newest 12s ago" keeps time while the receipt is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const d = r.data;
  if (!d) {
    return (
      <div className="grid h-40 place-items-center text-[15px] text-muted" role="status">
        {r.error ? "Couldn't make the receipt. Try again in a moment." : <Spinner />}
      </div>
    );
  }
  if (d.since === null) {
    return (
      <div role="dialog" aria-label="How these numbers were made" className="p-4 text-[15px]">
        <div className="font-semibold">How these were made</div>
        <p className="mt-1.5 text-muted">
          Receipts start with your next visit: every hit, kept out or counted, written down as it arrives.
        </p>
      </div>
    );
  }
  const filtered = Object.keys(route.filters).length > 0;
  // Receipts began after these dates did: the visits before were counted before them.
  const partial = d.since > d.from;
  const lost = d.neverArrived;
  const live = d.to > now;
  let i = 0;
  const line = (
    label: ReactNode,
    value: ReactNode,
    opts: { strong?: boolean; minus?: boolean; tone?: string } = {},
  ) => (
    <div className="receipt-line flex items-baseline gap-2 py-[3px]" style={{ '--i': i++ } as CSSProperties}>
      <span className={`min-w-0 ${opts.strong ? 'font-semibold' : opts.minus ? 'pl-3 text-muted' : ''}`}>{label}</span>
      <span className="receipt-dots min-w-4 flex-1" aria-hidden />
      <span className={`tnum shrink-0 ${opts.strong ? 'font-semibold' : ''} ${opts.tone ?? ''}`}>{value}</span>
    </div>
  );
  // Whole numbers, never "58.4K": a receipt is there to be checked, sum by sum.
  const exact = (n: number) => n.toLocaleString('en-US');
  const minus = (n: number) => `−${exact(n)}`;
  const unmask = (value: string) => (
    <button
      key="names"
      type="button"
      onClick={onRobots}
      title="See the robot and its names"
      className="press -mx-2 block w-[calc(100%+16px)] rounded-lg px-2 text-left hover:bg-hover"
    >
      {line(
        <>
          {KEPT.names}
          <Icon name="chevronRight" size={15} className="ml-0.5 inline-block align-[-2px]" />
        </>,
        value,
        { minus: true },
      )}
    </button>
  );
  return (
    <div role="dialog" aria-label="How these numbers were made" className="receipt p-4 text-[15px]">
      <div
        className="receipt-line mb-2 flex items-center justify-between gap-2"
        style={{ '--i': i++ } as CSSProperties}
      >
        <span className="font-semibold">How these were made</span>
        {d.off === 0 ? (
          <span className="inline-flex items-center gap-1 text-up-good">
            <Icon name="check" size={15} /> Adds up
          </span>
        ) : (
          <span className="text-warning">Off by {exact(Math.abs(d.off))}</span>
        )}
      </div>
      {partial && (
        <div className="receipt-line mb-1.5 text-muted" style={{ '--i': i++ } as CSSProperties}>
          From {shortDate(d.since)}, when receipts began.
        </div>
      )}
      {line('Hits that arrived', exact(d.arrived), { strong: true })}
      {d.keptOut.map((k) =>
        k.reason === 'names' && onRobots ? (
          unmask(minus(k.n))
        ) : (
          <div key={k.reason} title={`Kept out: ${k.words}`}>
            {line(KEPT[k.reason] ?? k.words, minus(k.n), { minus: true })}
          </div>
        ),
      )}
      {onRobots && !d.keptOut.some((k) => k.reason === 'names') && unmask('see it')}
      {d.repeats > 0 && line('Sent twice by the browser', minus(d.repeats), { minus: true })}
      {d.pings > 0 && line('Live pings, not a visit of their own', minus(d.pings), { minus: true })}
      <div className="receipt-rule my-1.5" aria-hidden />
      {line('Counted', exact(d.counted), { strong: true })}
      <div className="receipt-line pb-1 text-muted" style={{ '--i': i++ } as CSSProperties}>
        {partial
          ? 'Visits before then were counted before receipts.'
          : 'Visitors, visits and pages are worked out from these.'}
      </div>
      <div className="receipt-rule my-1.5" aria-hidden />
      {line('Lost on our side', d.lostHere === 0 ? 'none' : exact(d.lostHere), {
        tone: d.lostHere ? 'text-warning' : 'text-up-good',
      })}
      {line(
        'Never reached us',
        !lost
          ? 'not known'
          : lost.sent === 0
            ? 'not measured yet'
            : lost.lost === 0
              ? 'none seen'
              : `at least ${exact(lost.lost)} (${((lost.share ?? 0) * 100).toFixed(1)}%)`,
        { tone: lost && lost.lost > 0 ? 'text-warning' : lost && lost.sent > 0 ? 'text-up-good' : 'text-muted' },
      )}
      {line('Newest', d.newest === null ? 'none yet' : live ? timeAgo(d.newest, now) : shortDate(d.newest), {
        tone: 'text-muted',
      })}
      {filtered && (
        <div className="receipt-line mt-2 text-muted" style={{ '--i': i++ } as CSSProperties}>
          For the whole site: filters don't change it.
        </div>
      )}
    </div>
  );
}
