import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  bandOf,
  inPlaces,
  joined,
  LENSES,
  partsOf,
  SIFT_PARTS,
  stays,
  without,
  type Lens,
  type LensId,
  type Sift,
  type SiftAnswer,
  type SiftDot,
} from '@ranktape/shared/src/sift';
import { Icon } from '../../components/icons';
import { useCopy, useEdgeFade } from '../../components/ui';
import { useFlip } from './flip';
import { FIRST, offersFor, type Offer } from './siftSay';

/**
 * The question, put together by pressing. A button goes up into it, everything that doesn't fit falls
 * through, and × sends it back. Words are understood too, and so is a formula somebody posted. Nobody has to
 * write one.
 */

const BIT = new Map(LENSES.map((l, i) => [l.id, 1 << i]));
const NO_ONE = { ctr: [], before: false, rivals: [] };
/**
 * Whether a dot stays, as far as the dots themselves can say: a page, a formula or a country only the server
 * knows.
 */
export const canSay = (s: Sift): boolean => !s.page && !s.formula && !s.country && !s.device;
export function dotStays(d: SiftDot, s: Sift): boolean {
  if (s.place && !inPlaces(d.place, s.place)) return false;
  if (!s.lenses.every((id) => d.bits & BIT.get(id)!)) return false;
  return stays(
    { q: d.q, place: d.place, shown: d.shown, clicks: d.clicks, page: '', pages: 1, before: null },
    { ...s, lenses: [], place: undefined },
    NO_ONE,
  );
}
export const bandCounts = (dots: SiftDot[], on: boolean[]): number[] =>
  dots.reduce((b, d, i) => (on[i] ? (b[bandOf(d.place)]!++, b) : b), [0, 0, 0, 0]);

const MORE = 'rt_sift_more';

function Pick({ lens, n, off, onPick }: { lens: Lens; n: number | undefined; off: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      data-flip={`lens:${lens.id}`}
      disabled={off}
      onClick={onPick}
      title={lens.finds}
      className="sv-pick press"
    >
      {lens.name}
      {n !== undefined && <span className="tnum text-muted">{n.toLocaleString('en-US')}</span>}
    </button>
  );
}

export function SiftField({
  sift,
  onSift,
  answer,
  dots,
  whole,
  formula,
  right,
}: {
  sift: Sift;
  onSift: (s: Sift) => void;
  answer: SiftAnswer | null;
  dots: SiftDot[];
  /** every search is among the dots: what typed words would leave can be counted while they are typed */
  whole: boolean;
  formula: { match: string[]; skip: string[]; beyond: string[] };
  right?: ReactNode;
}) {
  const parts = partsOf(sift);
  const [box, remember] = useFlip<HTMLDivElement>(parts.map((p) => p.key).join('~'));
  const [more, setMore] = useState(() => localStorage.getItem(MORE) === '1');
  const [asFormula, setAsFormula] = useState(false);
  const set = (s: Sift) => {
    remember();
    onSift(s);
  };
  const counts = answer?.counts ?? {};
  // A wish nobody on this website has at all isn't offered in the short row.
  const any = useMemo(() => dots.reduce((a, d) => a | d.bits, 0), [dots]);
  const left = (list: Lens[]) => list.filter((l) => !sift.lenses.includes(l.id));
  const short = left(FIRST.map((id) => LENSES.find((l) => l.id === id)!)).filter(
    (l) => !dots.length || any & BIT.get(l.id)!,
  );
  const pick = (l: Lens) => (
    <Pick
      key={l.id}
      lens={l}
      n={answer ? (counts[l.id] ?? 0) : undefined}
      off={Boolean(answer) && !counts[l.id]}
      onPick={() => set(joined(sift, { lenses: [l.id as LensId] }))}
    />
  );

  return (
    <div ref={box}>
      <div className="flex flex-wrap items-start gap-2.5">
        <Ask
          sift={sift}
          parts={parts}
          set={set}
          dots={dots}
          whole={whole}
          asFormula={asFormula}
          onFormula={parts.length ? () => setAsFormula(!asFormula) : undefined}
        />
        {right}
      </div>
      {asFormula && parts.length > 0 && <AsFormula f={formula} />}
      {more ? (
        <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)]">
          {(['ask', 'want', 'need'] as const).map((part) => (
            <div key={part} className="contents">
              <span className="pt-2 text-[16px] text-muted max-sm:-mb-1.5">{SIFT_PARTS[part]}</span>
              <div className="flex flex-wrap gap-2">{left(LENSES.filter((l) => l.part === part)).map(pick)}</div>
            </div>
          ))}
          <span className="hidden sm:block" />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[16px] text-muted">
              Or type it: “on phones in India”, “8 words or more”, “/blog/*”, or paste a formula.
            </span>
            <button
              type="button"
              onClick={() => (setMore(false), localStorage.removeItem(MORE))}
              className="sv-more press"
            >
              Fewer
            </button>
          </div>
        </div>
      ) : (
        <Row>
          {short.map(pick)}
          <button
            type="button"
            onClick={() => (setMore(true), localStorage.setItem(MORE, '1'))}
            className="sv-more press"
          >
            More
          </button>
        </Row>
      )}
    </div>
  );
}

/** One line of buttons. On a phone it slides sideways, and its edge fades where there are more. */
function Row({ children }: { children: ReactNode }) {
  return (
    <div ref={useEdgeFade<HTMLDivElement>()} className="sv-row edge-fade no-scrollbar mt-3">
      {children}
    </div>
  );
}

/** The sentence itself: what is asked so far, and room for the next word. */
function Ask({
  sift,
  parts,
  set,
  dots,
  whole,
  asFormula,
  onFormula,
}: {
  sift: Sift;
  parts: Array<{ key: string; says: string }>;
  set: (s: Sift) => void;
  dots: SiftDot[];
  whole: boolean;
  asFormula: boolean;
  onFormula?: () => void;
}) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const offers = useMemo(() => offersFor(text), [text]);
  const take = (o: Offer | undefined) => {
    if (!o) return;
    set(joined(sift, o.sift));
    setText('');
    setAt(0);
    setOpen(false);
    input.current?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      take(offers[at] ?? offers[0]);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!offers.length) return;
      e.preventDefault();
      setOpen(true);
      setAt((at + (e.key === 'ArrowDown' ? 1 : offers.length - 1)) % offers.length);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setText('');
    } else if (e.key === 'Backspace' && !text && parts.length) set(without(sift, parts.at(-1)!.key));
  };
  const show = open && offers.length > 0;
  return (
    <div className="relative min-w-0 flex-1 basis-[190px] sm:basis-[320px]">
      <div
        className="sv-ask"
        onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}
      >
        <label htmlFor={id} className="shrink-0 whitespace-nowrap font-semibold">
          <Icon name="search" size={18} className="text-muted sm:hidden" />
          <span className="max-sm:sr-only">Show me</span>
        </label>
        {parts.map((p) => (
          <button
            key={p.key}
            type="button"
            data-flip={p.key}
            onClick={() => set(without(sift, p.key))}
            aria-label={`Take away: ${p.says}`}
            className="sv-part press"
          >
            <span className="min-w-0 truncate">{p.says}</span>
            <Icon name="x" size={15} className="shrink-0 text-muted" />
          </button>
        ))}
        <input
          ref={input}
          id={id}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={key}
          placeholder={
            parts.length ? 'and…' : window.innerWidth < 480 ? 'long questions' : 'long questions nobody clicks'
          }
          role="combobox"
          aria-expanded={show}
          aria-controls={`${id}-list`}
          aria-activedescendant={show ? `${id}-${at}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          className="bare-input sv-type"
        />
        {onFormula && (
          <button
            type="button"
            onClick={onFormula}
            aria-expanded={asFormula}
            title="The formula for Google’s own screen"
            aria-label="The formula for Google’s own screen"
            className={`sv-code press ${asFormula ? 'is-on' : ''}`}
          >
            .*
          </button>
        )}
      </div>
      {show && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="pop fade-in absolute inset-x-0 top-full z-30 mt-2 p-1.5 sm:right-auto sm:min-w-[440px]"
        >
          {offers.map((o, i) => {
            const next = joined(sift, o.sift);
            return (
              <li
                key={o.key}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseDown={(e) => (e.preventDefault(), take(o))}
                onMouseEnter={() => setAt(i)}
                className={`flex cursor-pointer items-center justify-between gap-4 rounded-xl px-3 py-2.5 text-[17px] ${i === at ? 'bg-hover' : ''}`}
              >
                <span className="min-w-0">
                  {o.says.map((s, k) => (
                    <span key={s}>
                      {k > 0 && <span className="text-muted"> and </span>}
                      {s}
                    </span>
                  ))}
                </span>
                {whole && canSay(next) && !next.days && (
                  <span className="tnum shrink-0 text-muted">{dots.filter((d) => dotStays(d, next)).length}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** For who wants to check it on Google's own screen, which takes one formula at a time. */
function AsFormula({ f }: { f: { match: string[]; skip: string[]; beyond: string[] } }) {
  const [copied, copy] = useCopy();
  const lines: Array<[string, string]> = [
    ...f.match.map((x): [string, string] => ['Matches regex', x]),
    ...f.skip.map((x): [string, string] => ['Doesn’t match regex', x]),
  ];
  return (
    <div className="fade-in mt-3 space-y-2 text-[16px]">
      {lines.map(([how, code]) => (
        <div key={how + code} className="flex items-center gap-3">
          <span className="w-[168px] shrink-0 text-muted max-sm:hidden">{how}</span>
          <code className="min-w-0 flex-1 truncate rounded-lg bg-hover px-3 py-2 font-mono text-[15px]" title={code}>
            {code}
          </code>
          <button
            type="button"
            onClick={() => copy(code)}
            className="press shrink-0 rounded-lg px-2.5 py-1.5 font-medium text-muted hover:bg-hover hover:text-ink"
          >
            {copied === code ? 'Copied' : 'Copy'}
          </button>
        </div>
      ))}
      {f.beyond.length > 0 && <p className="text-muted">No formula can say: {f.beyond.join('; ')}.</p>}
      {lines.length > 1 && <p className="text-muted">Google’s screen takes one of these at a time.</p>}
    </div>
  );
}
