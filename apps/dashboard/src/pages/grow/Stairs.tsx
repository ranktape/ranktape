import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { answerAsk, answered, LAUNCHES, openAsks, stepFor, TOP_STEP } from '@ranktape/shared/src/launches';
import type { Asked, FirstPage } from '@ranktape/shared/src/rewind';
import { useApp } from '../../context';
import { Icon } from '../../components/icons';
import { SiteIcon } from '../../components/logos';
import { InfoTip } from '../../components/ui';
import { climb } from './climb';
import { CopyPrompt } from './shared';
import { BTN, Chevron, ShowAll } from './trafficKit';

/**
 * The stairs: one step for each question a stranger's first look is answered. How high a step is, is how many
 * of 100 launches that stood there grew. You stand on yours, the ones you watch stand where they stood a year
 * in.
 */

const HIGH = Math.max(...LAUNCHES.steps.map((s) => s.grew));
const many = (n: number) =>
  n === 0 ? 'none of a visitor’s questions' : n === 1 ? 'one question of a visitor' : `${n} of a visitor’s questions`;

/** Where somebody stood when they looked last, so the next look shows the way up from there. */
function useBefore(id: string, now: number | null): number | null {
  const key = `rt-stairs:${id}`;
  const [before] = useState(() => {
    try {
      const n = localStorage.getItem(key);
      return n === null ? null : Number(n);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (now === null) return;
    try {
      localStorage.setItem(key, String(now));
    } catch {}
  }, [key, now]);
  return before;
}

/** The mark of a question whose launches grew more often. The (i) beside the list says it once, in words. */
const Grew = () => <Icon name="arrowRight" size={16} strokeWidth={2.25} className="-rotate-90 text-[var(--d1)]" />;

function Row({ a, domain }: { a: Asked; domain: string }) {
  const [open, setOpen] = useState(false);
  const n = LAUNCHES.asks[a.kind] ?? { had: 0 };
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        className="press -mx-3 grid w-[calc(100%+1.5rem)] grid-cols-[22px_minmax(0,1fr)_16px_20px] items-center gap-x-3 rounded-2xl px-3 py-2.5 text-left hover:bg-hover"
      >
        <i className="stairs-open" aria-hidden />
        <span className="min-w-0">
          <span className="block text-[16px] font-medium leading-snug">{a.asks}</span>
          {a.yours === 'page' && (
            <span className="block text-[15px] leading-snug text-[var(--d1-strong)]">
              {a.at} does. Lead people there.
            </span>
          )}
        </span>
        <span
          title={n.grew ? 'Launches with it grew more often' : undefined}
          aria-label={n.grew ? 'Launches with it grew more often' : undefined}
        >
          {n.grew ? <Grew /> : null}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="fade-in pb-5 pl-[34px] pt-1">
          <p className="max-w-[46ch] text-[16px] text-ink-2">
            {a.yours === 'page' ? 'Nothing on your first page leads there. ' : ''}
            {n.grew
              ? `Launches that answered it grew more often: ${n.grew} of 100, against ${n.alike} alike that didn’t.`
              : a.yours === 'page'
                ? ''
                : `${n.had} of 100 launches answered it. We saw no difference in growth: do it if your visitors ask.`}
          </p>
          <div className="mt-3">
            <CopyPrompt
              text={answerAsk(domain, a)}
              id={`stairs:${a.kind}`}
              label="Answer it with my AI"
              className={BTN}
            />
          </div>
        </div>
      )}
    </li>
  );
}

export function Stairs({
  host,
  front,
  others,
}: {
  host: string;
  front: FirstPage;
  others: Array<{ host: string; name: string; tape?: { year: string[] | null } }>;
}) {
  const { site } = useApp();
  const known = front.is !== 'reading';
  const n = answered(front);
  const mine = stepFor(n);
  const [over, setOver] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const [done, setDone] = useState(false);
  const at = over ?? mine;
  const step = LAUNCHES.steps[at]!;
  const before = useBefore(site.id, known ? mine : null);
  const stairs = useRef<HTMLDivElement>(null);
  const you = useRef<HTMLSpanElement>(null);
  useEffect(
    () =>
      known && stairs.current && you.current
        ? climb(stairs.current, you.current, before !== null && before < mine ? before : 0, mine, before === mine)
        : undefined,
    [known, mine],
  );

  const open = useMemo(() => openAsks(front), [front]);
  const said = front.asks.filter((a) => a.yours === 'said');
  const list = all ? open : open.slice(0, 4);
  // Where each of the others stood when it was about a year old.
  const then = useMemo(
    () =>
      others.flatMap((o) => (o.tape?.year ? [{ host: o.host, name: o.name, at: stepFor(o.tape.year.length) }] : [])),
    [others],
  );

  const says =
    over !== null && over !== mine
      ? `With ${over === TOP_STEP ? `${over} or more` : over} answered, ${step.grew} of 100 grew.`
      : mine === TOP_STEP
        ? `${step.grew} of 100 launches up here grew.`
        : `${step.grew} of 100 launches here grew. One step up, ${LAUNCHES.steps[mine + 1]!.grew}.`;
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What your first page answers">
      <div className="grid grid-cols-1 gap-x-14 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="flex min-w-0 flex-col">
          <div className="flex items-start justify-between gap-3">
            <h2 className="max-w-[24ch] text-balance text-[clamp(20px,2.2vw,26px)] font-semibold leading-[1.16] tracking-tight">
              {known ? `Your first page answers ${many(n)}` : 'Reading your first page'}
            </h2>
            <span className="-mr-2 -mt-1.5 lg:hidden">
              <How />
            </span>
          </div>
          <p className="mt-1.5 min-h-[1.5em] max-w-[28em] text-[16px] text-muted" aria-live="polite">
            {known ? says : 'It takes a few seconds.'}
          </p>
          <div
            ref={stairs}
            className={`stairs mt-6 xl:-mt-10 ${known ? '' : 'is-waiting'}`}
            onPointerLeave={() => setOver(null)}
          >
            {LAUNCHES.steps.map((s, i) => (
              <button
                key={i}
                type="button"
                aria-label={`${i === TOP_STEP ? `${i} or more` : i} answered: ${s.grew} of 100 grew${i === mine && known ? '. You are here' : ''}`}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setOver(i)}
                onFocus={(e) => e.currentTarget.matches(':focus-visible') && setOver(i)}
                onBlur={() => setOver(null)}
                onClick={() => setOver((o) => (o === i ? null : i))}
                className={`stair ${known && i === mine ? 'is-here' : known && i < mine ? 'is-below' : ''} ${i === over ? 'is-over' : ''}`}
                style={{ '--h': s.grew / HIGH, '--i': i } as CSSProperties}
              >
                <span className="stair-faces">
                  {then
                    .filter((o) => o.at === i)
                    .slice(0, 3)
                    .map((o) => (
                      <span key={o.host} title={`${o.name}, about a year old`} className="race-face stair-other">
                        <SiteIcon domain={o.host} size={14} />
                      </span>
                    ))}
                  {known && i === mine && (
                    <span ref={you} className="race-face race-you stair-you">
                      <SiteIcon domain={host} size={21} />
                    </span>
                  )}
                </span>
                <span className="stair-block">{s.grew}</span>
                <span className="stair-n">{i === TOP_STEP ? `${i}+` : i}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-center text-[15px] text-muted">questions answered</p>
          {known && (front.is === 'empty' || front.why || front.drawn) && (
            <p className="mt-3 text-[15px] text-muted">
              {front.drawn
                ? 'Your page is drawn in the browser, so we read its code. One answer may be off.'
                : front.is === 'empty'
                  ? 'Your page is drawn in the browser, where we can’t read it. We counted the pages we know.'
                  : `${front.why} We counted the pages we know.`}
            </p>
          )}
        </div>
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-3">
            <h3 className="card-h">{open.length ? 'Answer next' : 'Every question answered'}</h3>
            <span className="-mr-2 hidden lg:block">
              <How />
            </span>
          </div>
          <ul className="mt-2">
            {known
              ? list.map((a) => <Row key={a.kind} a={a} domain={site.domain} />)
              : [0, 1, 2, 3].map((i) => (
                  <li
                    key={i}
                    className="my-4 h-6 rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse"
                    style={{ width: `${78 - i * 9}%` }}
                    aria-hidden
                  />
                ))}
          </ul>
          {known && open.length > list.length && <ShowAll n={open.length} onClick={() => setAll(true)} />}
          {known && said.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={done}
                onClick={() => setDone(!done)}
                className="press -mx-2 inline-flex h-10 items-center gap-1.5 rounded-xl px-2 text-[16px] text-ink-2 hover:bg-hover"
              >
                <Icon name="check" size={15} strokeWidth={2.5} className="text-[var(--d1)]" /> {said.length} answered{' '}
                <Chevron open={done} />
              </button>
              {done && (
                <ul
                  className="fade-in mt-1 flex flex-wrap gap-x-4 gap-y-1.5 text-[16px] text-ink-2"
                  aria-label="Answered"
                >
                  {said.map((a) => (
                    <li key={a.kind} title={a.by}>
                      {a.asks}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const How = () => (
  <InfoTip>
    We read the first pages of {LAUNCHES.read.toLocaleString('en-US')} small launches ({LAUNCHES.from}–{LAUNCHES.to})
    from about a year after each one, and looked again two years later. “Grew” means only half as many websites were
    better linked than it by then. An arrow up marks a question whose launches grew more often. It came before the
    growth. It doesn’t prove it was the reason.
  </InfoTip>
);
