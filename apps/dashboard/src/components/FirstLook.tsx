import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { PlaceSeen } from '@ranktape/shared/src/domain';
import { send, useData } from '../api';
import { firstSay } from '../firstSay';
import { useLiveEvent } from '../live';
import { Icon } from './icons';
import { CountUp } from './kit';
import { BrandIcon } from './logos';
import { useCopy } from './ui';

/**
 * The first minute with RankTape. Someone typed their website: a machine reads it the way Google and ChatGPT
 * do and prints what it sees, one line at a time, the moment the test knows it (server grow/first.ts, in a
 * few words: firstSay.ts). A line opens on the whole sentence, and a gap on how to fix it. What we took the
 * site for is said out loud, so the owner can put us right, and the searches follow. Its place among all
 * websites comes first: the map of the web knows it before the site itself has answered.
 */

const PlaceTape = lazy(() => import('./PlaceTape'));

export interface Finding {
  id: 'place' | 'home' | 'words' | 'pages' | 'doors' | 'name' | 'kind' | 'searches' | 'rivals';
  tone: 'good' | 'gap' | 'fact';
  says: string;
  seen?: string[];
  fix?: { what: string; how: string; who: string; effort: string; code?: { text: string; file?: string } };
  place?: PlaceSeen;
}

export interface Look {
  state: 'reading' | 'ready' | 'none';
  live: { step: string; detail: string; done?: number; of?: number } | null;
  notes: Finding[];
  kind: { text: string; from: 'you' | 'site'; also: string[] } | null;
  score: number | null;
  at: number | null;
  fixes: number;
  first: { what: string; who: string; effort: string } | null;
  unreachable: boolean;
  unread?: boolean;
}

/**
 * Nothing is running and there is no score: the look broke off. Said out loud, with a way to try again, never
 * a light that runs forever.
 */
const stopped = (look: Look | null): boolean =>
  Boolean(look && !look.live && look.state !== 'reading' && look.score === null);

const scoreWord = (score: number): string =>
  score >= 85 ? 'Easy to find' : score >= 65 ? 'Findable, with gaps' : 'Hard to find';

/**
 * The look as it happens: each finding fetched the second the test says it has one, and asked for now and
 * then in case it didn't.
 */
export function useLook(base: string): { look: Look | null; now: Look['live']; reload: () => void } {
  const [reading, setReading] = useState(true);
  const q = useData<Look>(`${base}/grow/first`, reading ? 2000 : undefined);
  const [step, setStep] = useState<Look['live']>(null);
  useLiveEvent<{ type: string; step?: string; detail?: string; done?: number; of?: number; note?: unknown }>(
    base,
    'grow',
    (e) => {
      if (e.type === 'progress' && e.step) setStep({ step: e.step, detail: e.detail ?? '', done: e.done, of: e.of });
      if (e.type !== 'progress' || e.note) q.reload();
    },
  );
  const look = q.data;
  const going =
    !look || look.state === 'reading' || Boolean(look.live) || (look.state === 'ready' && look.score === null);
  if (look && going !== reading) setReading(going);
  return { look, now: step ?? look?.live ?? null, reload: q.reload };
}

/** Findings come out one after another even when several arrive at once, so each is seen being printed. */
function usePrinted(notes: Finding[], still: boolean): number {
  const [out, setOut] = useState(still ? notes.length : 0);
  useEffect(() => {
    if (still || out >= notes.length) {
      if (still && out !== notes.length) setOut(notes.length);
      return;
    }
    const t = setTimeout(() => setOut((n) => n + 1), out === 0 ? 120 : 620);
    return () => clearTimeout(t);
  }, [out, notes.length, still]);
  return Math.min(out, notes.length);
}

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function FirstLook({
  base,
  domain,
  look,
  now,
  onAsk,
  onOver,
  title,
  mayEdit = true,
}: {
  base: string;
  domain: string;
  look: Look | null;
  now: Look['live'];
  onAsk: () => void;
  onOver?: (over: boolean) => void;
  title?: string;
  mayEdit?: boolean;
}) {
  // Opened on a look that is already over: it lies there, printed. Nobody waits for news they have had.
  const [still] = useState(() => calm() || Boolean(look?.score !== null && look));
  const notes = look?.notes ?? [];
  const out = usePrinted(notes, still);
  const over = Boolean(look && look.score !== null && out === notes.length);
  const [open, setOpen] = useState<string | null>(null);
  const broke = stopped(look);
  const busy = !over && !broke;
  const tell = useRef(onOver);
  tell.current = onOver;
  useEffect(() => tell.current?.(!busy), [busy]);
  return (
    <section className="look" aria-label={title ?? `What we see on ${domain}`} aria-busy={busy}>
      {title && (
        <h2 className="px-5 pt-5 text-[22px] font-semibold leading-tight tracking-[-0.025em] sm:px-7 sm:pt-6">
          {title}
        </h2>
      )}
      <ol
        className={notes.length && out ? `pb-3 sm:pb-4 ${title ? 'pt-2' : 'pt-4 sm:pt-5'}` : title ? 'pb-5' : ''}
        aria-live="polite"
      >
        {notes.slice(0, out).map((n) => (
          <li key={n.id} className={`look-line ${still ? '' : 'out'}`}>
            <div>
              <Row n={n} open={open === n.id} onOpen={() => setOpen((o) => (o === n.id ? null : n.id))} domain={domain}>
                {n.place && (
                  <div className="px-5 pb-2 pl-[50px] sm:pl-[62px] sm:pr-7">
                    <Suspense fallback={<div className="h-[146px]" />}>
                      <PlaceTape p={n.place} domain={domain} still={still} />
                    </Suspense>
                  </div>
                )}
                {n.id === 'kind' && mayEdit && over && <Kind base={base} look={look!} onAsk={onAsk} />}
              </Row>
            </div>
          </li>
        ))}
      </ol>
      <div className="look-bar">
        {busy && <span className="look-head" aria-hidden />}
        {over ? (
          <Score look={look!} />
        ) : broke ? (
          <Broke base={base} domain={domain} mayEdit={mayEdit} onAsk={onAsk} />
        ) : (
          <Step now={now} waiting={!look} />
        )}
      </div>
    </section>
  );
}

/** What it is doing this moment. A step stays long enough to be read. */
function Step({ now, waiting }: { now: Look['live']; waiting: boolean }) {
  const [shown, setShown] = useState(now);
  const since = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, 500 - (Date.now() - since.current));
    const t = setTimeout(() => {
      since.current = Date.now();
      setShown(now);
    }, wait);
    return () => clearTimeout(t);
  }, [now]);
  return (
    <div className="flex min-h-[68px] items-center gap-3 px-5 text-[17px] font-medium sm:px-7">
      <span className="min-w-0 flex-1 truncate">
        {shown?.step ?? (waiting ? 'Starting' : 'Opening your home page')}
      </span>
      {shown?.done !== undefined && shown.done > 1 && (
        <span className="tnum shrink-0 text-[15px] opacity-70">{shown.done} read</span>
      )}
    </div>
  );
}

/** The look didn't finish (the site stopped answering, or a hiccup of ours). */
function Broke({
  base,
  domain,
  mayEdit,
  onAsk,
}: {
  base: string;
  domain: string;
  mayEdit: boolean;
  onAsk: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const again = async () => {
    setAsking(true);
    setError('');
    try {
      await send('POST', `${base}/grow/test`);
      onAsk();
    } catch (e) {
      setError((e as Error).message);
    }
    setAsking(false);
  };
  return (
    <div className="step-in flex min-h-[68px] flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 sm:px-7">
      <span className="min-w-0 flex-1 text-[17px] font-medium [overflow-wrap:anywhere]">
        {error || `We couldn't finish reading ${domain}`}
      </span>
      {mayEdit && (
        <button
          type="button"
          onClick={() => void again()}
          disabled={asking}
          className="press h-10 shrink-0 rounded-xl bg-[color-mix(in_srgb,var(--ink)_9%,transparent)] px-4 text-[16px] font-medium disabled:opacity-50"
        >
          Try again
        </button>
      )}
    </div>
  );
}

function Score({ look }: { look: Look }) {
  const word = look.unreachable ? 'No score yet' : look.unread ? 'Read in part' : scoreWord(look.score ?? 0);
  const why = look.unreachable
    ? 'It comes when your page opens'
    : look.unread
      ? 'Without your page’s words: it arrived empty'
      : 'On Google and in AI answers';
  return (
    <div className="step-in flex min-h-[76px] items-center gap-4 px-5 py-3 sm:px-7" title={why}>
      <span
        className="flex items-baseline gap-1"
        aria-label={look.unreachable ? 'No score yet' : `${look.score} out of 100`}
      >
        <span className="num text-[46px] leading-none">
          {look.unreachable ? '–' : <CountUp value={look.score ?? 0} format={(n) => String(n)} />}
        </span>
        {!look.unreachable && <span className="text-[16px] font-medium opacity-60">/100</span>}
      </span>
      <span className="min-w-0 flex-1 text-right text-[19px] font-semibold leading-tight tracking-[-0.02em]">
        {word}
      </span>
    </div>
  );
}

const READERS = ['Google', 'Bing', 'ChatGPT', 'Claude', 'Perplexity'];

/**
 * One finding, one line: its sign, a few words, its number. Pressed, it says the whole of it, and how to fix
 * a red one.
 */
function Row({
  n,
  open,
  onOpen,
  domain,
  children,
}: {
  n: Finding;
  open: boolean;
  onOpen: () => void;
  domain: string;
  children?: ReactNode;
}) {
  const { name, value, note } = firstSay(n);
  const doors = n.id === 'doors' && n.tone === 'good';
  // "What do you offer?" has its own field under it, and a sentence said whole has nothing more to say.
  const more = Boolean(n.fix) || (name !== n.says && name !== 'What do you offer?');
  const line = (
    <>
      <span className="grid h-[26px] w-[18px] shrink-0 place-items-center" aria-hidden>
        {n.tone === 'good' ? (
          <Icon name="check" size={18} strokeWidth={2.5} className="text-up-good" />
        ) : (
          <i
            className={`h-[9px] w-[9px] rounded-full ${n.tone === 'gap' ? 'bg-[var(--down-bad)]' : 'bg-[var(--axis)]'}`}
          />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-medium leading-snug tracking-[-0.01em] [overflow-wrap:anywhere]">
          {n.tone === 'gap' && <span className="sr-only">To fix: </span>}
          {name}
        </span>
        {note && <span className="mt-0.5 block truncate text-[15px] text-muted">{note}</span>}
      </span>
      {doors && (
        <span className="flex shrink-0 items-center gap-1.5 sm:gap-2" aria-hidden>
          {READERS.map((r) => (
            <BrandIcon key={r} name={r} size={19} />
          ))}
        </span>
      )}
      {value && <b className="num max-w-[46%] shrink-0 truncate text-[17px]">{value}</b>}
      {more && (
        <Icon
          name="chevronDown"
          size={16}
          className={`shrink-0 text-muted transition-transform duration-200 group-hover:text-ink ${open ? 'rotate-180' : ''}`}
        />
      )}
    </>
  );
  const box = 'flex min-h-[50px] w-full items-center gap-3 px-5 py-2 text-left sm:gap-4 sm:px-7';
  return (
    <>
      {more ? (
        <button type="button" onClick={onOpen} aria-expanded={open} className={`group ${box}`}>
          {line}
        </button>
      ) : (
        <div className={box}>{line}</div>
      )}
      {children}
      {open && (
        <div className="step-in px-5 pb-3 pl-[50px] sm:pl-[62px] sm:pr-7">
          <p className="text-[16px] leading-relaxed text-ink-2 [overflow-wrap:anywhere]">{n.says}</p>
          <Seen n={n} />
        </div>
      )}
      {open && n.fix && <Fix fix={n.fix} domain={domain} />}
    </>
  );
}

/** What was really there: the headline in its own words, a search as people type it, a page's address. */
function Seen({ n }: { n: Finding }) {
  if (!n.seen?.length) return null;
  if (n.id === 'home')
    return (
      <span className="mt-1 block text-[18px] font-semibold leading-[1.25] tracking-[-0.02em] [overflow-wrap:anywhere]">
        {n.seen[0]}
      </span>
    );
  return (
    <span className="mt-2 flex flex-wrap gap-1.5">
      {n.seen.map((s) => (
        <span
          key={s}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--sunken)] px-3 py-1 text-[15px]"
        >
          {(n.id === 'searches' || n.id === 'name') && <Icon name="search" size={13} className="shrink-0 text-faint" />}
          <span className="truncate">{s}</span>
        </span>
      ))}
    </span>
  );
}

function Fix({ fix, domain }: { fix: NonNullable<Finding['fix']>; domain: string }) {
  const [copied, copy] = useCopy();
  const prompt = [
    `Fix this on ${domain}: ${fix.what}.`,
    fix.how,
    fix.code ? `Start from this${fix.code.file ? ` (${fix.code.file})` : ''}:\n${fix.code.text}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return (
    <div className="step-in mx-5 mb-3 rounded-[16px] bg-[var(--sunken)] p-4 sm:mx-7 sm:ml-[62px] sm:p-5">
      <div className="text-[17px] font-semibold leading-snug tracking-[-0.01em]">{fix.what}</div>
      <p className="mt-1.5 text-[16px] leading-relaxed text-ink-2 [overflow-wrap:anywhere]">{fix.how}</p>
      {fix.code && (
        <pre className="no-scrollbar mt-3 max-h-[180px] overflow-auto rounded-[12px] bg-surface p-3.5 font-mono text-[14px] leading-relaxed">
          {fix.code.text}
        </pre>
      )}
      <button
        type="button"
        onClick={() => copy(prompt)}
        className="press mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-surface px-4 text-[16px] font-medium"
      >
        <Icon name={copied ? 'check' : 'copy'} size={15} />
        {copied ? 'Copied. Paste it to your AI.' : fix.who === 'agent' ? 'Copy for my AI' : 'Copy these steps'}
      </button>
    </div>
  );
}

/** "Not right?": the owner says what the site is, in their own words, and its searches are looked up again. */
function Kind({ base, look, onAsk }: { base: string; look: Look; onAsk: () => void }) {
  const unsure = !look.kind?.text;
  const [open, setOpen] = useState(unsure);
  const [value, setValue] = useState('');
  const [asked, setAsked] = useState<{ text: string; at: number | null } | null>(null);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  // The new test is in: its own sentence says the rest.
  const waiting = asked && asked.at === look.at;
  useEffect(() => {
    if (asked && asked.at !== look.at) {
      setAsked(null);
      setOpen(false);
    }
  }, [asked, look.at]);
  const say = async (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length < 3) return;
    setError('');
    setAsked({ text: clean, at: look.at });
    try {
      await send('POST', `${base}/grow/kind`, { text: clean });
      onAsk();
    } catch (e) {
      setAsked(null);
      setError((e as Error).message);
    }
  };
  const pad = 'pl-[50px] pr-5 pb-2 sm:pl-[62px] sm:pr-7';
  if (waiting)
    return (
      <p className={`step-in ${pad} text-[16px] text-muted`} aria-live="polite">
        Looking up what people search for “{asked.text}”…
      </p>
    );
  if (!open)
    return (
      <div className={`${pad} -mt-2`}>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            requestAnimationFrame(() => field.current?.focus());
          }}
          className="press text-[15px] font-medium text-muted underline underline-offset-4 hover:text-ink"
        >
          Not right?
        </button>
      </div>
    );
  return (
    <form
      className={`step-in ${pad}`}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void say(value);
      }}
    >
      <div className="flex max-w-[440px] items-center gap-1.5 rounded-[14px] bg-[var(--sunken)] p-1.5 pl-4 focus-within:shadow-[0_0_0_2px_var(--ink)]">
        <input
          ref={field}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={60}
          placeholder="like: invoice app"
          aria-label="What do you offer, in two or three words?"
          enterKeyHint="go"
          className="big-input min-w-0 flex-1 text-[17px]"
        />
        <button
          type="submit"
          disabled={value.trim().length < 3}
          className="press h-9 shrink-0 rounded-[10px] bg-s1 px-3.5 text-[15px] font-medium text-on-s1 disabled:opacity-30"
        >
          That's us
        </button>
      </div>
      {Boolean(look.kind?.also.length) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {look.kind!.also.slice(0, 3).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => void say(t)}
              className="press rounded-full bg-[var(--sunken)] px-3 py-1 text-[15px] hover:bg-hover"
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {error && <p className="mt-2 text-[15px] text-down-bad">{error}</p>}
    </form>
  );
}
