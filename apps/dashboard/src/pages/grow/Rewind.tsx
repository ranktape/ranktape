import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import {
  ageOf,
  atAge,
  by,
  leadOf,
  monthAfter,
  monthName,
  NOT_ADVISED,
  rewindAsk,
  saysOf,
  type FirstPage,
  type Rewind as Tape,
  type RewindMove,
  type RewindPart,
} from '@ranktape/shared/src/rewind';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { useLiveEvent } from '../../live';
import { Icon } from '../../components/icons';
import { SiteIcon } from '../../components/logos';
import { Panes, type PaneDef } from '../../components/Panes';
import { Button, InfoTip, Modal, Spinner } from '../../components/ui';
import { place, reach, seats } from './rewindBoard';
import { CopyPrompt } from './shared';
import { Stairs } from './Stairs';
import { BTN, BTN_QUIET, Chevron, MAPS_OFF, ShowAll } from './trafficKit';

/**
 * Rewind: what the ones you'd like to catch had when they were as old as you are now. Read from old public
 * copies of the web, so it works for any website, from its first day. One line stands at your age; drag it
 * and the years go by.
 */

interface Other {
  host: string;
  name: string;
  added: boolean;
  is: 'told' | 'never' | 'reading' | 'filling' | 'busy';
  done?: number;
  of?: number;
  month?: string;
  tape?: Tape;
}
interface View {
  host: string;
  start: string;
  from: 'said' | 'archive' | 'google' | 'here';
  age: number;
  known: boolean;
  tape: Tape | null;
  others: Other[];
  moves: RewindMove[];
  first: RewindMove | null;
  front: FirstPage;
  filling: number | null;
  off: boolean;
}

const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

function Face({ host, you, size = 26 }: { host: string; you?: boolean; size?: number }) {
  return (
    <span className={`race-face ${you ? 'race-you' : ''}`} style={{ width: size, height: size }}>
      <SiteIcon domain={host} size={Math.round(size * 0.62)} />
    </span>
  );
}

function PageLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className="truncate text-[16px] text-muted underline-offset-4 hover:text-ink hover:underline"
    >
      {short(url)}
    </a>
  );
}

/** The month it started, when we got it wrong. */
function StartMonth({ v, onDone }: { v: View; onDone: (v: View) => void }) {
  const { base, canEdit } = useApp();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(v.start.slice(0, 4));
  const [month, setMonth] = useState(v.start.slice(5, 7));
  const [busy, setBusy] = useState(false);
  const now = new Date();
  const save = async () => {
    setBusy(true);
    try {
      onDone(await send<View>('POST', `${base}/rewind/start`, { month: `${year}-${month}` }));
      setOpen(false);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const said = `Started ${monthName(v.start)}`;
  if (!canEdit) return <span className="inline-flex h-11 items-center px-2 text-[16px] text-muted">{said}</span>;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={BTN_QUIET}>
        {said} <Icon name="chevronDown" size={15} />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="When did you start?" width={420}>
        <p className="text-[16px] text-muted">The month your website went live.</p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <select
            aria-label="Month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
          >
            {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => (
              <option key={m} value={m}>
                {new Date(2024, Number(m) - 1, 1).toLocaleDateString('en-US', { month: 'long' })}
              </option>
            ))}
          </select>
          <select
            aria-label="Year"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
          >
            {Array.from({ length: 25 }, (_, i) => String(now.getFullYear() - i)).map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </div>
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving' : 'Save'}
          </Button>
        </div>
      </Modal>
    </>
  );
}

/** Any website, by typing its address. */
function AddSite({ onDone, big }: { onDone: (v: View) => void; big?: boolean }) {
  const { base } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async (website: string) => {
    if (!website.trim()) return;
    setBusy(true);
    try {
      onDone(await send<View>('POST', `${base}/rewind/more`, { website, on: true }));
      setText('');
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void add(text);
      }}
      className={`flex h-12 w-full min-w-0 items-center gap-2 rounded-[14px] bg-[var(--sunken)] pl-3.5 pr-1.5 focus-within:shadow-[0_0_0_2px_var(--ink)] ${big ? 'max-w-[460px]' : 'sm:w-[280px]'}`}
    >
      <input
        aria-label="A website to rewind"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Any website"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputMode="url"
        enterKeyHint="go"
        className="bare-input min-w-0 flex-1 text-[17px]"
      />
      <button
        type="submit"
        aria-label="Rewind"
        title="Rewind"
        disabled={busy || !text.trim()}
        className="btn-ink press grid h-9 w-9 shrink-0 place-items-center rounded-[10px] disabled:opacity-30"
      >
        {busy ? <Spinner /> : <Icon name="rewind" size={17} />}
      </button>
    </form>
  );
}

/** Being read: the months go by while the old copies are opened. */
function Reading({ list }: { list: Other[] }) {
  return (
    <ul className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
      {list.map((o) => (
        <li key={o.host} className="flex items-center gap-3">
          <Face host={o.host} size={30} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-[16px]">{o.name}</span>
              <span className="tnum shrink-0 text-[15px] text-muted">
                {o.is === 'never'
                  ? 'Not in any old copy'
                  : o.is === 'busy'
                    ? 'Again in a minute'
                    : o.month
                      ? monthName(o.month)
                      : 'Rewinding'}
              </span>
            </span>
            {o.is === 'reading' && (
              <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-[var(--s1-bar)]" aria-hidden>
                <i
                  className="block h-full origin-left rounded-full bg-[var(--d1)] transition-transform duration-500 ease-out"
                  style={{ transform: `scaleX(${o.of ? Math.max(0.03, (o.done ?? 0) / o.of) : 0.03})` }}
                />
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One thing a site can build: who made it, and at what age. */
function MoveRow({
  m,
  v,
  at,
  end,
  i,
  told,
}: {
  m: RewindMove;
  v: View;
  at: number;
  end: number;
  i: number;
  told: number;
}) {
  const { site } = useApp();
  const [open, setOpen] = useState(false);
  const had = m.who.filter((w) => w.age <= at).length;
  // You among them, so nobody stands on anybody.
  const row = useMemo(
    () =>
      [
        ...m.who.map((w) => ({ ...w, you: false })),
        ...(m.yours === null ? [] : [{ host: v.host, name: 'You', age: Math.min(m.yours, v.age), at: '', you: true }]),
      ].sort((a, b) => a.age - b.age),
    [m, v],
  );
  const spots = useMemo(
    () =>
      seats(
        row.map((w) => w.age),
        end,
      ),
    [row, end],
  );
  const missing = m.yours === null && v.known;
  return (
    <li className="race-row">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        className="press group -mx-3 grid w-[calc(100%+1.5rem)] grid-cols-[minmax(0,1fr)_auto_20px] items-center gap-x-4 gap-y-2 rounded-2xl px-3 py-2.5 text-left hover:bg-hover lg:grid-cols-[minmax(0,230px)_minmax(0,1fr)_64px_20px]"
      >
        <span className="min-w-0">
          <span className="block truncate text-[16px] font-medium leading-snug" title={m.asks}>
            {m.name}
          </span>
        </span>
        <span className="order-last col-span-3 min-w-0 lg:order-none lg:col-span-1">
          <span
            className="race-track rw-track"
            role="img"
            aria-label={[
              ...m.who.map((w) => `${w.name} at ${ageOf(w.age)}`),
              m.yours === null ? '' : `You at ${ageOf(m.yours)}`,
            ]
              .filter(Boolean)
              .join(', ')}
            style={{ '--i': i } as CSSProperties}
          >
            <i className="rw-now" style={{ insetInlineStart: place(at, end) }} />
            {missing && at === v.age && (
              <span
                title="Not on your site yet"
                className="race-seat race-out"
                style={{ insetInlineStart: place(v.age, end) }}
              />
            )}
            {row.map((w, k) => (
              <span
                key={w.host}
                title={`${w.name}${w.at ? `, by ${monthName(w.at)}` : ''}: ${w.age ? `${ageOf(w.age)} old` : 'from the start'}`}
                className={`race-seat rw-seat ${w.age <= at ? '' : 'is-later'}`}
                style={{ insetInlineStart: spots[k] }}
              >
                <Face host={w.host} you={w.you} />
              </span>
            ))}
          </span>
        </span>
        <span className="tnum text-right text-[16px] text-ink-2">
          <span className={had ? 'text-ink' : 'text-faint'}>{had}</span> of {told}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="fade-in grid gap-y-3 px-0 pb-6 pt-1 lg:pl-0">
          <ul>
            {m.who.map((w) => (
              <li key={w.host} className="grid grid-cols-[30px_minmax(0,1fr)_auto] items-start gap-x-2 py-2">
                <Face host={w.host} size={24} />
                <span className="grid min-w-0">
                  <span className="truncate text-[16px]">
                    {w.name}{' '}
                    <span className="text-muted">· {w.age === 0 ? 'from the start' : `${ageOf(w.age)} old`}</span>
                  </span>
                  {w.eg.map((u) => (
                    <PageLink key={u} url={u} />
                  ))}
                </span>
                <span className="tnum pt-0.5 text-[15px] text-muted">{monthName(w.at)}</span>
              </li>
            ))}
          </ul>
          <div>
            <CopyPrompt
              text={rewindAsk(site.domain, v.age, m)}
              id={`rewind:${m.kind}`}
              label={m.yours === null ? 'Make mine with my AI' : 'Make mine better with my AI'}
              className={BTN}
            />
          </div>
        </div>
      )}
    </li>
  );
}

/** Every thing they built, one track each, with one line standing at an age. */
function Board({ v, at, setAt }: { v: View; at: number; setAt: (n: number) => void }) {
  const [all, setAll] = useState(false);
  if (v.off)
    return (
      <section className="card rise p-5 sm:p-7">
        <h2 className="text-[22px] font-semibold tracking-tight">{MAPS_OFF.title}</h2>
        <p className="mt-1.5 max-w-[46ch] text-[16px] text-muted">{MAPS_OFF.says}</p>
      </section>
    );
  const told = v.others.filter((o) => o.tape);
  const end = useMemo(
    () =>
      reach(
        v.age,
        told.map((o) => o.tape!.age),
      ),
    [v],
  );
  const moves = v.moves.filter((m) => m.who.length > 0 && !NOT_ADVISED.has(m.kind));
  const list = all ? moves : moves.slice(0, 7);
  const marks = [12, 24, 36, 48, 60, 72, 96, 120].filter((n) => n <= end && end / n < 6.5);
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What they built, and when">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="card-h">What they built, and when</h2>
        {at !== v.age && (
          <button type="button" onClick={() => setAt(Math.min(v.age, end))} className={BTN_QUIET}>
            <Icon name="history" size={16} /> Back to your age
          </button>
        )}
      </div>
      <div className="mt-4 grid grid-cols-1 items-center gap-x-4 lg:grid-cols-[minmax(0,230px)_minmax(0,1fr)_64px_20px]">
        <span className="hidden lg:block" />
        <span className="rw-dial">
          <span className="rw-marks" aria-hidden>
            <i style={{ insetInlineStart: place(0, end) }}>start</i>
            {marks.map((n) => (
              <i
                key={n}
                className={Math.abs(n - at) / end < 0.14 ? 'opacity-0' : ''}
                style={{ insetInlineStart: place(n, end) }}
              >
                {n / 12}y
              </i>
            ))}
          </span>
          <input
            type="range"
            min={0}
            max={end}
            step={1}
            value={Math.min(at, end)}
            onChange={(e) => setAt(Number(e.target.value))}
            aria-label="Age in months"
            aria-valuetext={ageOf(at)}
          />
          <span
            className={`rw-grip ${at === v.age ? 'is-you' : ''}`}
            style={{ insetInlineStart: place(at, end) }}
            aria-hidden
          >
            <Icon name="grip" size={14} />
            {at === v.age ? `You, ${ageOf(at)}` : ageOf(at)}
          </span>
        </span>
      </div>
      <ul className="mt-1">
        {list.map((m, i) => (
          <MoveRow key={m.kind} m={m} v={v} at={at} end={end} i={i} told={told.length} />
        ))}
      </ul>
      {moves.length > list.length && <ShowAll n={moves.length} onClick={() => setAll(true)} />}
    </section>
  );
}

/** One website's own story, at the age the line stands on. */
function Story({ v, at, onDone }: { v: View; at: number; onDone: (v: View) => void }) {
  const { base, canEdit } = useApp();
  if (v.off)
    return (
      <section className="card rise p-5 sm:p-7">
        <h2 className="text-[22px] font-semibold tracking-tight">{MAPS_OFF.title}</h2>
        <p className="mt-1.5 max-w-[46ch] text-[16px] text-muted">{MAPS_OFF.says}</p>
      </section>
    );
  const told = v.others.filter((o) => o.tape);
  const [host, setHost] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const one = told.find((o) => o.host === host) ?? told[0];
  const away = async (website: string) => {
    try {
      onDone(await send<View>('POST', `${base}/rewind/more`, { website, on: false }));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };
  if (!one) return null;
  const t = one.tape!;
  const then = atAge(t, at);
  const said = then.words && saysOf(then.words, t.site);
  const parts = t.parts.filter((p) => p.kind !== 'about' && p.kind !== 'press');
  const cut = parts.findIndex((p) => p.age > at);
  // All it had by then, and the few things it made next; the rest is a press away.
  const next = all ? parts.length : (cut < 0 ? parts.length : cut) + 5;
  const rows = parts.slice(0, next).map((p, i) => ({ p, here: i === cut }));
  return (
    <section className="card rise p-4 sm:p-6" aria-label="One website’s story">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="tablist" aria-label="Whose story">
          {told.map((o) => (
            <button
              key={o.host}
              type="button"
              role="tab"
              aria-selected={o === one}
              onClick={() => setHost(o.host)}
              className={`press inline-flex h-11 min-w-0 items-center gap-2 rounded-xl px-3 text-[16px] ${o === one ? 'bg-hover font-semibold' : 'text-muted hover:text-ink'}`}
            >
              <SiteIcon domain={o.host} size={18} /> <span className="truncate">{o.name}</span>
            </button>
          ))}
        </div>
        {canEdit && <AddSite onDone={(x) => (setHost(x.others[0]?.host ?? null), onDone(x))} />}
      </div>

      <figure className="mt-4" key={`${one.host}${then.words?.at}`}>
        <figcaption className="text-[16px] text-muted">
          {then.known
            ? `${at === 0 ? 'At the start' : `At ${ageOf(at)}`}, ${monthName(monthAfter(t.born, at))}, its first page said`
            : `${one.name} was last seen at ${ageOf(t.age)}. Its first page said`}
        </figcaption>
        <blockquote className="rw-said mt-1.5 text-balance text-[clamp(21px,2.6vw,28px)] font-semibold leading-[1.18] tracking-tight [overflow-wrap:anywhere]">
          {said ? `“${said}”` : 'Nothing we could read'}
        </blockquote>
      </figure>

      <ol className="mt-5">
        {rows.map(({ p, here }) => (
          <li key={`${p.kind}${p.name}`}>
            {here && <Here at={at} you={at === v.age} />}
            <div
              className={`grid grid-cols-[84px_minmax(0,1fr)_auto] items-baseline gap-x-3 py-2 sm:grid-cols-[112px_minmax(0,210px)_minmax(0,1fr)_auto] ${p.age > at ? 'opacity-60' : ''}`}
            >
              <span className="tnum text-[16px] text-muted">{p.age === 0 ? 'Start' : ageOf(p.age)}</span>
              <span className="text-[17px] font-medium leading-snug [overflow-wrap:anywhere]">{p.name}</span>
              <span className="order-last col-span-2 col-start-2 grid min-w-0 sm:order-none sm:col-span-1 sm:col-start-auto">
                {p.eg[0] && <PageLink url={p.eg[0]} />}
              </span>
              <Pages p={p} at={at} />
            </div>
          </li>
        ))}
        {cut < 0 && parts.length > 0 && <Here at={at} you={at === v.age} />}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        {parts.length > rows.length ? <ShowAll n={parts.length} onClick={() => setAll(true)} /> : <span />}
        {canEdit && one.added && (
          <button type="button" onClick={() => void away(one.host)} className={`${BTN_QUIET} -mr-4 mt-3`}>
            <Icon name="x" size={16} /> Take {one.name} away
          </button>
        )}
      </div>
    </section>
  );
}

/** How many of its pages were known by the age the line stands on, or when the first of them was seen. */
function Pages({ p, at }: { p: RewindPart; at: number }) {
  const n = by(p.grew, Math.max(at, p.age)) ?? 1;
  return (
    <span
      className="tnum text-right text-[15px] text-muted"
      title={
        n ? `Pages we know of, by ${ageOf(Math.max(at, p.age))}` : 'A part of its first page, no page of its own yet'
      }
    >
      {n ? (
        `${n.toLocaleString('en-US')} ${n === 1 ? 'page' : 'pages'}`
      ) : (
        <>
          <span className="max-sm:hidden">on its </span>first page
        </>
      )}
    </span>
  );
}

const Here = ({ at, you }: { at: number; you: boolean }) => (
  <div className="flex items-center gap-3 py-2 text-[15px] font-semibold" style={{ color: 'var(--d1)' }}>
    <span className="w-[84px] shrink-0 sm:w-[112px]">{ageOf(at)}</span>
    <i className="h-[2px] flex-1 rounded-full" style={{ background: 'var(--d1)' }} aria-hidden />
    {you ? 'You are here' : 'The line is here'}
  </div>
);

/** The one thing, said once and big. */
function Answer({ v, onDone }: { v: View; onDone: (v: View) => void }) {
  const { site, canEdit } = useApp();
  const told = v.others.flatMap((o) => (o.tape ? [{ host: o.host, name: o.name, age: o.tape.age }] : []));
  const m = v.first;
  const who = m ? m.who.filter((w) => w.age <= v.age + 12).slice(0, 4) : [];
  const line: ReactNode = m ? (
    <>
      {leadOf(m, v.age, told)} <span style={{ color: 'var(--d1)' }}>{m.line}</span>.
    </>
  ) : told.length ? (
    'At your age, they had nothing you don’t have.'
  ) : (
    'What did they have when they were as old as you?'
  );
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What they had at your age">
      <div
        className="-ml-4 mb-2 flex min-h-9 items-center"
        title={`${site.domain} is ${v.age === 0 ? 'less than a month' : ageOf(v.age)} old`}
      >
        <StartMonth key={v.start} v={v} onDone={onDone} />
        <InfoTip>
          Read from old public copies of the web, taken about once a month. A page can be older than the day it was
          first seen. It shows what they built and when, not why they grew.
        </InfoTip>
      </div>
      <div className="mt-1 grid grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,430px)] lg:items-end">
        <div>
          <h1 className="max-w-[20ch] text-balance text-[clamp(26px,3.4vw,38px)] font-semibold leading-[1.1] tracking-[-0.025em]">
            {line}
          </h1>
          {!v.others.length && canEdit && (
            <div className="mt-5">
              <AddSite big onDone={onDone} />
            </div>
          )}
          {m && (
            <>
              <p
                className="mt-3 max-w-[52ch] text-[16px] text-muted"
                title={
                  `${m.had > 0 && m.soon > 0 ? `${m.soon} more made one within a year. ` : ''}${v.known ? 'We haven’t seen one on your site.' : ''}` ||
                  undefined
                }
              >
                “{m.asks}”
              </p>
              <div className="mt-5">
                <CopyPrompt
                  text={rewindAsk(site.domain, v.age, m)}
                  id="rewind:first"
                  label="Make mine with my AI"
                  primary
                  className={BTN}
                />
              </div>
            </>
          )}
        </div>
        {m && (
          <ul className="grid gap-y-1">
            {who.map((w) => (
              <li key={w.host} className="grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-2 py-1.5">
                <Face host={w.host} size={32} />
                <span className="grid min-w-0">
                  <span className="truncate text-[17px]">{w.name}</span>
                  {w.eg[0] && <PageLink url={w.eg[0]} />}
                </span>
                <span className="tnum self-start pt-0.5 text-[16px] text-muted">{monthName(w.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function Rewind() {
  const { base } = useApp();
  const url = `${base}/rewind`;
  const q = useData<View>(url);
  const [given, setGiven] = useState<View | null>(null);
  const [moved, setMoved] = useState<number | null>(null);
  useEffect(() => setGiven(null), [q.data]);

  // Told while the copies are opened, many times a second: looked at once a second.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const look = () => {
    soon.current ??= setTimeout(() => {
      soon.current = undefined;
      q.reload();
    }, 900);
  };
  useEffect(() => () => clearTimeout(soon.current), []);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'rewind' || m.type === 'race') look();
  });
  const v = given ?? q.data;
  const reading = v ? v.front.is === 'reading' || v.others.some((o) => o.is === 'reading') : false;
  // Without the live line (a proxy that keeps it back), it is still looked at.
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(q.reload, 4000);
    return () => clearInterval(t);
  }, [reading, q.reload]);

  if (!v) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return (
      <section className="card p-5 sm:p-7" aria-busy="true">
        <div className="h-5 w-44 rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        <div className="mt-4 h-11 w-[min(520px,90%)] rounded-xl bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        <div className="mt-2.5 h-11 w-[min(340px,60%)] rounded-xl bg-[var(--s1-bar)] motion-safe:animate-pulse" />
      </section>
    );
  }
  if (v.off)
    return (
      <section className="card rise p-5 sm:p-7">
        <h2 className="text-[22px] font-semibold tracking-tight">{MAPS_OFF.title}</h2>
        <p className="mt-1.5 max-w-[46ch] text-[16px] text-muted">{MAPS_OFF.says}</p>
      </section>
    );
  const told = v.others.filter((o) => o.tape);
  const waiting = v.others.filter((o) => !o.tape);
  const at = moved ?? v.age;
  const panes: Array<PaneDef | null> = [
    {
      key: 'them',
      label: 'At your age',
      icon: 'rewind',
      body: (
        <>
          <Answer v={v} onDone={setGiven} />
          {v.filling !== null ? (
            <section className="card rise p-4 text-[16px] text-muted sm:p-6">
              The old copies of the web are still being put on our shelf. This fills in by itself, in about an hour.
            </section>
          ) : (
            waiting.length > 0 && (
              <section className="card rise p-4 sm:p-6">
                <Reading list={waiting} />
              </section>
            )
          )}
        </>
      ),
    },
    {
      key: 'you',
      label: 'Your page',
      icon: 'barChart',
      body: <Stairs host={v.host} front={v.front} others={v.others} />,
    },
    told.length
      ? { key: 'built', label: 'They built', icon: 'history', body: <Board v={v} at={at} setAt={setMoved} /> }
      : null,
    told.length
      ? { key: 'story', label: 'Their story', icon: 'note', body: <Story v={v} at={at} onDone={setGiven} /> }
      : null,
  ];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Panes id="rewind" panes={panes} />
    </div>
  );
}
