import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { LOOK_ORDER, weekLook, type LookId, type SiteWeek, type WeekLook, type WeekResult } from '@ranktape/shared';
import { attempt, send, useData } from '../../api';
import { useAgent } from '../../components/agent';
import { StillComing, type Room } from '../../components/AtOnce';
import { GoogleMark } from '../../components/GoogleMark';
import { Icon } from '../../components/icons';
import { Panes } from '../../components/Panes';
import { Button, useCopy } from '../../components/ui';
import { useApp } from '../../context';
import { shortDate } from '../../format';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { navigate, setParam, setParams } from '../../router';
import { BTN, BTN_ICON, BTN_QUIET, BTN_SOFT, useWidth } from './trafficKit';
import { dayMonth, mondayOf, weekDays } from './weekLines';
import { Figure, Ghost, Stamp } from './WeekPictures';

/**
 * This week. The brain asks the same eight questions every week, and prints the answers as eight stamps on
 * one tape; the white tile lies on the one you are reading, and the week's job is under it. Below, what came
 * of the earlier ones.
 */

/** What an answer's button says. Where it goes comes with the answer. */
const OPEN: Record<LookId, string> = {
  google: 'See your Google numbers',
  place: 'Open Rankings',
  named: 'Open AI answers',
  links: 'Open Domain',
  old: 'Open Site check',
  made: 'Open Site check',
  after: 'Open Behaviour',
  build: 'Open Keywords',
};
/** On the tape each question is a word; the whole of it stands over its answer. */
const SHORT: Record<LookId, string> = {
  google: 'Who moved?',
  place: 'Your places',
  named: 'AI answers',
  links: 'Your domain',
  old: 'Old pages',
  made: 'Copies',
  after: 'Buyers',
  build: 'Build next',
};
const NEEDS: Record<NonNullable<WeekLook['needs']>, string> = {
  google: 'Connect Google',
  questions: 'Pick questions',
  check: 'Check my site',
  visits: 'Add the line',
};
/**
 * Under this the eight stamps stand below each other, and each opens in its place: a place like #1,522,195
 * needs 125 px.
 */
const ONE_ROW = 1040;

function Clock() {
  return (
    <svg
      viewBox="0 0 20 20"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      aria-hidden
    >
      <circle cx={10} cy={10} r={7.2} />
      <path d="M10 6v4.2l2.7 1.6" />
    </svg>
  );
}

const STATE: Record<WeekLook['state'], string> = {
  good: 'Good',
  act: 'Something to do',
  wait: 'Too early to say',
  off: 'Not set up yet',
  unread: "Couldn't be read",
};

/** The one with this week's job says so, from the edge of the tape. */
function Pill({ job }: { job: 'open' | 'ai' | 'done' }) {
  if (job === 'done')
    return (
      <span className="wk-pill" data-done>
        <Icon name="check" size={13} strokeWidth={3} /> Done
      </span>
    );
  return <span className="wk-pill">{job === 'ai' ? 'With your AI' : 'To do'}</span>;
}

/**
 * Good is a check; a clock and a turning arrow say why there is no answer yet. What isn't set up says so in
 * words.
 */
function Mark({ l }: { l: WeekLook }) {
  if (l.state === 'act' || l.state === 'off') return null;
  return (
    <span className="wk-mark" data-state={l.state} title={STATE[l.state]}>
      {l.state === 'good' ? (
        <Icon name="check" size={13} strokeWidth={3} />
      ) : l.state === 'wait' ? (
        <Clock />
      ) : (
        <Icon name="refresh" size={16} />
      )}
    </span>
  );
}

function StampOf({ l }: { l: WeekLook }) {
  return l.picture ? <Stamp p={l.picture} /> : <Ghost kind={l.id} />;
}

const WHO: Record<string, string> = {
  A: 'Said in writing by the company itself',
  B: 'Seen in our own results',
  C: 'One study, or an expert',
};

/**
 * One quiet line under an answer: how long it takes, the whole request, and the rules it rests on, each a
 * press from the page that says so.
 */
function Under({ l, how, children }: { l: WeekLook; how?: string; children?: ReactNode }) {
  const [open, setOpen] = useState<'how' | 'why' | null>(null);
  const fold = (id: 'how' | 'why', words: string, name: string) => (
    <button
      type="button"
      className="wk-open"
      aria-expanded={open === id}
      aria-label={name}
      title={name}
      onClick={() => setOpen(open === id ? null : id)}
    >
      {words}
    </button>
  );
  return (
    <div className="mt-4">
      <p className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[15px] text-muted">
        {children}
        {how && fold('how', 'Request', 'See the request')}
        {l.because.length > 0 && fold('why', 'Why', 'Why we look at this')}
      </p>
      {open === 'how' && (
        <pre className="fade-in mt-3 max-h-[320px] max-w-[72ch] overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-hover p-4 font-sans text-[16px] leading-relaxed">
          {how}
        </pre>
      )}
      {open === 'why' && (
        <ul className="fade-in mt-3 space-y-2.5">
          {l.because.map((b) => (
            <li key={b.says} className="flex gap-3 text-[16px] leading-normal">
              <span className="wk-grade" title={WHO[b.grade]}>
                {b.grade}
              </span>
              <a href={b.url} target="_blank" rel="noreferrer" className="max-w-[60ch] hover:underline">
                {b.says}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Job({
  w,
  l,
  act,
  busy,
}: {
  w: SiteWeek;
  l: WeekLook;
  act: (a: 'done' | 'ai' | 'no' | 'open') => void;
  busy: boolean;
}) {
  const { canEdit, isDemo } = useApp();
  const { name } = useAgent();
  const [copied, copy] = useCopy();
  const edit = canEdit && !isDemo;
  const job = w.job!;
  const said = w.answer?.what ?? null;
  const done = said === 'done';
  /** The day it is looked at stands in this week's own result. */
  const later = done ? w.results.find((r) => r.week === w.week)?.says : null;
  const hand = () => {
    copy(job.how, 'job');
    if (edit) act('ai');
  };
  const copyLabel = copied ? 'Copied. Paste it to your AI.' : said === 'ai' ? 'Copy again' : 'Copy for my AI';
  return (
    <div className="min-w-0" data-week-job={job.id} data-answer={said ?? 'open'}>
      <h3 className="break-words text-[22px] font-semibold leading-tight tracking-[-0.022em] sm:text-[26px]">
        {job.title}
      </h3>
      {done ? (
        <p className="mt-3 flex items-start gap-3 text-[16px] leading-7">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--d1)] text-white">
            <Icon name="check" size={15} strokeWidth={2.75} />
          </span>
          <span>
            {w.answer!.seen ? 'We saw it is done.' : 'Done.'} {later?.replace('Too early to say. We', 'We')}
            <span className="block text-muted">The next one comes on Monday.</span>
          </span>
        </p>
      ) : (
        <>
          <p className="mt-2 max-w-[56ch] text-[16px] leading-relaxed text-ink-2">{job.why}</p>
          {job.win && (
            <p className="mt-1.5 max-w-[56ch] text-[16px] font-medium leading-relaxed text-up-good">{job.win}</p>
          )}
        </>
      )}
      {!done && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {said === 'ai' ? (
            <>
              {edit && (
                <Button variant="primary" className={BTN} icon="check" loading={busy} onClick={() => act('done')}>
                  Done
                </Button>
              )}
              <button type="button" onClick={() => copy(job.how, 'job')} className={BTN_QUIET}>
                {copyLabel}
              </button>
              {edit && (
                <button type="button" disabled={busy} onClick={() => act('open')} className={BTN_QUIET}>
                  Take it back
                </button>
              )}
            </>
          ) : (
            <>
              {edit && name ? (
                <Button variant="primary" className={BTN} icon="ai" loading={busy} onClick={() => act('ai')}>
                  Let {name} do it
                </Button>
              ) : (
                <Button variant="primary" className={BTN} icon={copied ? 'check' : 'copy'} onClick={hand}>
                  {copyLabel}
                </Button>
              )}
              {edit && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act('done')}
                    aria-label="Done"
                    title="Done"
                    className={BTN_ICON}
                  >
                    <Icon name="check" size={19} />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act('no')}
                    aria-label="Not for me"
                    title="Not for me"
                    className={BTN_ICON}
                  >
                    <Icon name="x" size={18} />
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
      <Under l={l} how={done ? undefined : job.how}>
        {done ? (
          edit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => act('open')}
              className="press -mx-2 rounded-lg px-2 py-1 hover:bg-hover hover:text-ink"
            >
              Not done after all
            </button>
          )
        ) : (
          <span className="inline-flex items-center gap-1.5">
            {said === 'ai' ? (
              `With ${name ?? 'your AI'} since ${shortDate(w.answer!.at)}`
            ) : (
              <>
                <Clock /> {job.effort}
              </>
            )}
          </span>
        )}
      </Under>
    </div>
  );
}

function Answer({ l }: { l: WeekLook }) {
  const go = () => navigate({ view: l.go.view, params: l.go.params ?? {} });
  const { canEdit, isDemo } = useApp();
  const needs = l.needs && canEdit && !isDemo ? NEEDS[l.needs] : null;
  return (
    <div className="min-w-0">
      <p className="text-[15px] text-muted">{l.asks}</p>
      <h3 className="mt-1 max-w-[30ch] text-balance break-words text-[22px] font-semibold leading-[1.25] tracking-[-0.02em] sm:text-[24px]">
        {l.says}
      </h3>
      {l.more && <p className="mt-2 max-w-[52ch] break-words text-[16px] leading-relaxed text-muted">{l.more}</p>}
      {l.now && (
        <p className="mt-3 flex max-w-[56ch] gap-2.5 text-[16px] leading-normal text-ink-2">
          <span className="mt-0.5 shrink-0 text-muted">
            <Clock />
          </span>
          {l.now}
        </p>
      )}
      <div className="mt-5">
        {needs ? (
          <Button variant="primary" className={BTN} onClick={go}>
            {needs} <Icon name="arrowRight" size={16} />
          </Button>
        ) : (
          <button type="button" onClick={go} className={BTN_SOFT}>
            {OPEN[l.id]} <Icon name="arrowRight" size={16} />
          </button>
        )}
      </div>
      <Under l={l} />
    </div>
  );
}

function Panel({
  w,
  l,
  act,
  busy,
}: {
  w: SiteWeek;
  l: WeekLook;
  act: Parameters<typeof Job>[0]['act'];
  busy: boolean;
}) {
  const { site } = useApp();
  const [box, width] = useWidth<HTMLDivElement>(500);
  const job = w.job?.look === l.id;
  return (
    <div className="wk-panel" role="tabpanel" aria-label={l.asks} id={`wk-${l.id}`}>
      {job ? <Job w={w} l={l} act={act} busy={busy} /> : <Answer l={l} />}
      <div className="min-w-0" ref={box}>
        {l.picture && (
          <figure role="img" aria-label={`${l.asks} ${l.says} ${l.more ?? ''}`.trim()}>
            <Figure p={l.picture} w={Math.max(240, Math.floor(width))} domain={site.domain} />
          </figure>
        )}
        {job && (l.id === 'google' || l.id === 'links') && <p className="mt-3 text-[17px] leading-normal">{l.says}</p>}
      </div>
    </div>
  );
}

// the weeks before

const CAME: Record<WeekResult['verdict'], string> = {
  better: 'It worked',
  worse: 'It got worse',
  same: 'No change',
  early: 'Too early',
  unknown: "Couldn't be read",
};

function Verdict({ v }: { v: WeekResult['verdict'] }) {
  return (
    <span className="wk-verdict" data-v={v} title={CAME[v]}>
      {v === 'early' || v === 'unknown' ? (
        <Clock />
      ) : (
        <svg
          viewBox="0 0 20 20"
          width={18}
          height={18}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d={v === 'better' ? 'M10 15V5m-4 4 4-4 4 4' : v === 'worse' ? 'M10 5v10m-4-4 4 4 4-4' : 'M5 10h10'} />
        </svg>
      )}
    </span>
  );
}

/** Twelve weeks, a square each: what came of its job, by colour and shape. Nothing yet is only a dot. */
function Weeks({ w }: { w: SiteWeek }) {
  const now = mondayOf(w.week);
  const by = new Map(w.before.map((b) => [mondayOf(b.week), b]));
  return (
    <ol className="wk-weeks" aria-label="The last twelve weeks">
      {Array.from({ length: 12 }, (_, i) => {
        const monday = now - (11 - i) * 7;
        const b = by.get(monday);
        const mine = i === 11;
        const v = mine
          ? w.answer?.what === 'done'
            ? 'early'
            : 'now'
          : !b
            ? 'none'
            : !b.done
              ? 'left'
              : (b.came ?? 'early');
        const says = mine
          ? 'This week'
          : `Week of ${dayMonth(new Date(monday * 86_400_000).toISOString().slice(0, 10))}${b?.job ? `: ${b.job}. ${b.done ? CAME[b.came ?? 'early'] : 'Not done'}` : ''}`;
        return <li key={monday} data-v={v} title={says} aria-label={says} />;
      })}
    </ol>
  );
}

function Before({ w }: { w: SiteWeek }) {
  const rows = w.results.filter((r) => r.week !== w.week);
  const done = w.before.filter((b) => b.done).length + (w.answer?.what === 'done' ? 1 : 0);
  const worked = w.before.filter((b) => b.came === 'better').length;
  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="What came of it"
    >
      <header className="flex h-9 items-center gap-3">
        <h2 className="card-h">What came of it</h2>
        {done > 0 && (
          <span
            className="ml-auto inline-flex items-center gap-2 text-[16px]"
            title={`${done} ${done === 1 ? 'job' : 'jobs'} done, ${worked} worked`}
          >
            <Icon name="check" size={17} strokeWidth={2.6} className="text-up-good" />
            <b className="num">
              {worked}
              <span className="text-faint">/{done}</span>
            </b>
          </span>
        )}
      </header>
      <div className="my-3">
        <Weeks w={w} />
      </div>
      {rows.length ? (
        <ul>
          {rows.map((r) => (
            <li key={r.week} className="flex gap-3 py-2" title={r.title}>
              <Verdict v={r.verdict} />
              <p className="min-w-0 self-center break-words text-[16px] leading-snug">{r.says}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[16px] text-muted">Do this week's job. What it did stands here, good or bad.</p>
      )}
    </section>
  );
}

function Shared({ w }: { w: SiteWeek }) {
  const { coming } = w.google;
  const row = (key: string, day: string, href: string, words: ReactNode) => (
    <li key={key}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="press line-row line-press !min-h-[44px]"
        title={dayMonth(day)}
      >
        <span className="tnum w-[52px] shrink-0 text-[15px] text-muted">{dayMonth(day, Date.parse(day))}</span>
        <span className="min-w-0 flex-1 truncate text-[16px]">{words}</span>
        <Icon name="external" size={15} className="shrink-0 text-faint" />
      </a>
    </li>
  );
  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 2 } as CSSProperties}
      aria-label="Google this week"
    >
      <h2 className="card-h flex h-9 items-center gap-2">
        <GoogleMark size={17} /> This week
      </h2>
      <p className="mt-1 max-w-[56ch] text-[16px] leading-relaxed text-ink-2">{w.google.says}</p>
      <ul className="-mx-2.5 mt-2">
        {coming &&
          row(
            'coming',
            coming.said,
            coming.url,
            <span title={coming.about ? `In Google's words: “${coming.about}”` : undefined}>
              Coming: {coming.name}
            </span>,
          )}
        {w.news.map((n) => row(n.url, n.date, n.url, n.title))}
      </ul>
      {w.rules.changed.length > 0 && (
        <details className="wk-fold !mt-3">
          <summary title={`${w.rules.counting} rules behind this`}>{w.rules.changed.length} rules changed</summary>
          <ul className="mt-3 space-y-3">
            {w.rules.changed.map((c) => (
              <li key={c.was} className="max-w-[60ch] text-[16px] leading-normal">
                <s className="text-muted">{c.was}</s>
                <br />
                {c.now}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// the page

/** The tape is printed once for each new week, and then the tile goes to the job. */
function useFirstLook(key: string, week: string | undefined): boolean {
  const [fresh, setFresh] = useState(false);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!week || seen.current === week) return;
    seen.current = week;
    try {
      if (localStorage.getItem(key) === week) return;
      localStorage.setItem(key, week);
    } catch {
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 1500);
    return () => clearTimeout(t);
  }, [key, week]);
  return fresh;
}

function useWeek() {
  const { base } = useApp();
  const q = useData<SiteWeek>(`${base}/week`);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'week') q.reload();
  });
  return q;
}

/** This week's job on one line, for Start here. Nothing while there is no job. */
export const WEEK_ROOM: Room = [72, 72];

export function WeekStrip() {
  const q = useWeek();
  const w = q.data;
  if (!w && !q.error) return <StillComing room={WEEK_ROOM} />;
  const l = w?.looks.find((x) => x.id === w.job?.look);
  if (!w?.job || !l) return null;
  const said = w.answer?.what;
  return (
    <button
      type="button"
      onClick={() => setParams({ tab: 'week', section: null, look: null })}
      className="card press rise group flex w-full items-center gap-4 p-3 pl-4 pr-4 text-left sm:px-6"
      data-week-strip={w.job.id}
    >
      <span className="wk-mini">
        <StampOf l={l} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-[17px] font-semibold leading-snug tracking-[-0.012em]">
          {w.job.title}
        </span>
        <span className="flex items-center gap-1.5 text-[15px] text-muted">
          {said === 'done' ? (
            'Done'
          ) : said === 'ai' ? (
            'With your AI'
          ) : (
            <>
              <Clock /> {w.job.effort}
            </>
          )}
        </span>
      </span>
      <Icon
        name="chevronRight"
        size={16}
        className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
      />
    </button>
  );
}

export function WeekTab() {
  const { base, site, route } = useApp();
  const q = useWeek();
  const [busy, setBusy] = useState(false);
  const [box, width] = useWidth<HTMLDivElement>(1200);
  const phone = usePhone();
  const w = q.data;
  const printing = useFirstLook(`rt-week:${site.id}`, w?.week);

  if (!w)
    return q.error ? (
      <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>
    ) : (
      <section className="card h-[573px] max-lg:h-[780px]" aria-busy="true" aria-label="This week" />
    );

  const looks = LOOK_ORDER.flatMap((id) => w.looks.filter((l) => l.id === id));
  const asked = looks.find((l) => l.id === route.params.look)?.id;
  const at = asked ?? weekLook(w);
  const l = looks.find((x) => x.id === at) ?? looks[0]!;
  const jobOf = (x: WeekLook) => (w.job?.look === x.id ? (w.answer?.what ?? 'open') : null);
  const pick = (id: LookId) => setParam('look', id);
  const act = async (answer: 'done' | 'ai' | 'no' | 'open') => {
    setBusy(true);
    if (await attempt(() => send('POST', `${base}/week/answer`, { id: w.job!.id, answer }))) {
      setParam('look', null);
      q.reload();
    }
    setBusy(false);
  };
  const oneRow = width >= ONE_ROW;
  // On a phone the job comes first, open; the others open under their own row.
  const order = oneRow
    ? looks
    : [...looks.filter((x) => x.id === w.job?.look), ...looks.filter((x) => x.id !== w.job?.look)];
  const i = order.indexOf(l);
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const to = order[(i + step + order.length) % order.length]!;
    pick(to.id);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-look="${to.id}"]`)?.focus();
  };
  const panel = <Panel key={l.id} w={w} l={l} act={(a) => void act(a)} busy={busy} />;
  const tape = (
    <section className="card rise overflow-hidden" aria-label="This week" data-week={w.week}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-6 px-4 pt-4 sm:px-8 sm:pt-5">
        <h2 className="card-h">This week</h2>
        <span className="text-[15px] text-muted">{weekDays(w.week)}</span>
      </div>
      <div ref={box}>
        <div
          className="wk-tape"
          role="tablist"
          aria-label="Eight questions"
          aria-orientation={oneRow ? 'horizontal' : 'vertical'}
          data-row={oneRow || undefined}
          data-printing={printing || undefined}
          style={{ '--at': i, '--n': order.length } as CSSProperties}
          onKeyDown={keys}
        >
          {oneRow && <span className="wk-tile" aria-hidden />}
          {order.map((x) => (
            <div key={x.id} className="contents">
              <button
                type="button"
                role="tab"
                aria-selected={x.id === l.id}
                aria-label={`${x.asks} ${x.short}`}
                title={x.asks}
                aria-controls={x.id === l.id ? `wk-${x.id}` : undefined}
                tabIndex={x.id === l.id ? 0 : -1}
                data-look={x.id}
                data-state={x.state}
                className="wk-frame"
                onClick={() => pick(x.id)}
              >
                <span className="wk-stamp">
                  <StampOf l={x} />
                </span>
                <span className="wk-asks">{SHORT[x.id]}</span>
                <span className="wk-short">
                  {x.short} <Mark l={x} />
                </span>
                {jobOf(x) && <Pill job={jobOf(x)!} />}
              </button>
              {!oneRow && x.id === l.id && panel}
            </div>
          ))}
        </div>
      </div>
      {oneRow && panel}
    </section>
  );
  const before = <Before w={w} />;
  const shared = <Shared w={w} />;
  return (
    <div className="space-y-4">
      <Panes
        id="week"
        panes={[
          { key: 'job', label: 'This week', icon: 'calendar', body: tape },
          ...(phone
            ? [
                { key: 'before', label: 'What came of it', icon: 'check', body: before },
                { key: 'google', label: 'Google', icon: 'search', body: shared },
              ]
            : [
                {
                  key: 'rest',
                  label: 'More',
                  icon: 'more',
                  body: (
                    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                      {before}
                      {shared}
                    </div>
                  ),
                },
              ]),
        ]}
      />
    </div>
  );
}
