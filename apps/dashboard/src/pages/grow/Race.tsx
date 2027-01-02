import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { MARKETS } from '@ranktape/shared/src/markets';
import {
  hardWord,
  type RaceRow,
  type Racer,
  type RaceView,
  type Seat,
  type Side,
  type Taken,
} from '@ranktape/shared/src/race';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { compact, money, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { usePhone } from '../../media';
import { Icon } from '../../components/icons';
import { Flag, SiteIcon } from '../../components/logos';
import type { PaneDef } from '../../components/Panes';
import { Button, IconButton, InfoTip, Modal, Spinner, Tabs } from '../../components/ui';
import { runnable } from './pagesAsk';
import { busiest, monthOf, spot } from './raceTrack';
import { CopyPrompt, useCli } from './shared';
import { BTN, BTN_QUIET, pageName, ShowAll } from './trafficKit';

/**
 * The race: you and your rivals on Google, one track a search. Left is first place; the pale stretch is page
 * one. Your own logo wears a blue ring, and the blue line is what is left between you and whoever stands
 * above. How each place is known, and when, is one press away: nothing on the track is a guess.
 */

const HOW: Record<Seat['from'], string> = { google: "Google's average", looked: 'read on Google', seen: 'last seen' };
const SIDE: Record<Side, { label: string; says: string; none: string }> = {
  theirs: { label: 'only they', says: "They're found, you're not", none: 'Nothing they have that you miss.' },
  behind: { label: 'behind', says: "You're behind", none: 'Nobody stands above you.' },
  ahead: { label: 'ahead', says: "You're ahead", none: 'Not ahead anywhere yet.' },
};
const WANT = { learn: 'to learn', compare: 'to compare', buy: 'to buy', find: 'to find one site' } as const;

const day = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const FITS: Record<NonNullable<RaceRow['why']>['kind'], (w: string) => string> = {
  yours: () => 'Google already shows you for it',
  about: (w) => `About your ${w}`,
  page: (w) => `Their page is about ${w}`,
  both: (w) => `${w} rivals are found for it`,
};
const placeWord = (p: number) => (Number.isInteger(p) ? String(p) : p.toFixed(1));

/**
 * What to hand the owner's AI for one search: the page there is made better, or one page only this site could
 * write.
 */
function raceAsk(domain: string, r: RaceRow): string {
  const lead = r.rivals[0];
  const them = lead
    ? ` ${lead.host} is at place ${placeWord(lead.place)}${/^https?:/.test(lead.page) ? ` with ${lead.page}` : ''}.`
    : '';
  const won = r.smaller
    ? ` ${r.smaller.host} has weaker links than we do and is at place ${r.smaller.place}${/^https?:/.test(r.smaller.page) ? ` with ${r.smaller.page}` : ''}, so this can be won: look at what that page does right.`
    : '';
  const work = r.page
    ? `My page about it is ${r.page}${r.you ? `, at place ${placeWord(r.you.place)}` : ', and Google does not show it yet'}. Open both pages. Tell me what theirs answers that mine doesn't. Then make my page better: answer the search in its first lines, and add facts only we have (our numbers, our screenshots, what we learned). Don't write a second page about the same thing.`
    : `I have no page about it. First tell me if it fits what I really offer; if it doesn't, stop there. If it does, run \`ranktape grow brief "${r.q}"\` and write one page that answers it better, with something only we can say.`;
  const ai = r.ai
    ? ` AI assistants open ${r.ai.page} when somebody asks "${r.ai.question}". Read it, and tell me how we could honestly be named there.`
    : '';
  return `The search is "${r.q}", for ${domain}.${them}${won} ${work}${ai} Never copy their words, never make up a fact or a number, never add pages by the dozen. Show me before it goes live.`;
}

/** "$40 to $110": what the visits a better place brings usually leave here. */
const worthMoney = (w: NonNullable<RaceRow['worth']>, currency: string): string =>
  w.money
    ? `${w.money.low >= 1 ? `${money(w.money.low, currency)} to` : 'up to'} ${money(w.money.high, currency)}`
    : '';

function Face({ host, you, size = 26 }: { host: string; you?: boolean; size?: number }) {
  return (
    <span className={`race-face ${you ? 'race-you' : ''}`} style={{ width: size, height: size }}>
      <SiteIcon domain={host} size={Math.round(size * 0.62)} />
    </span>
  );
}

function Track({ r, own, i }: { r: RaceRow; own: string; i: number }) {
  const lead = r.rivals[0];
  const gap = r.side === 'behind' && lead && r.you ? { from: spot(lead.place), to: spot(r.you.place) } : null;
  const said = [
    r.you ? `You at place ${placeWord(r.you.place)}` : 'You are not found',
    ...r.rivals.map((x) => `${x.host} at ${placeWord(x.place)}`),
  ].join(', ');
  return (
    <span className="race-track" role="img" aria-label={said} title={said} style={{ '--i': i } as CSSProperties}>
      <i className="race-one" />
      {gap && <i className="race-gap" style={{ insetInlineStart: `${gap.from}%`, width: `${gap.to - gap.from}%` }} />}
      {[...r.rivals].reverse().map((x) => (
        <span key={x.host} className="race-seat" style={{ insetInlineStart: `${spot(x.place)}%` }}>
          <Face host={x.host} />
        </span>
      ))}
      {r.you ? (
        <span className="race-seat" style={{ insetInlineStart: `${spot(r.you.place)}%` }}>
          <Face host={own} you />
        </span>
      ) : (
        <span className="race-seat race-out" style={{ insetInlineStart: '100%' }} />
      )}
    </span>
  );
}

/** How strong page one is, in four bars. Blue: you already hold page one for searches at least this hard. */
export function Hard({ d, reach }: { d: number | null; reach?: boolean }) {
  if (d === null) return <span className="text-muted">–</span>;
  const word = hardWord(d);
  const on = { Easy: 1, Fair: 2, Hard: 3, 'Very hard': 4 }[word];
  return (
    <span
      className="inline-flex items-center gap-2"
      title={`${d} of 100: how strong the pages on page one are.${reach ? ' You already hold page one for searches this hard.' : ''}`}
    >
      <span className="flex items-end gap-[3px]" aria-hidden>
        {[1, 2, 3, 4].map((n) => (
          <i
            key={n}
            className="block w-[4px] rounded-full"
            style={{
              height: 5 + n * 3,
              background: n <= on ? (reach ? 'var(--d1)' : 'var(--ink-2)') : 'var(--s1-bar-hover)',
            }}
          />
        ))}
      </span>
      {word}
    </span>
  );
}

function Opened({
  r,
  v,
  own,
  ask,
  canEdit,
  onChecked,
  onUsed,
}: {
  onUsed: () => void;
  r: RaceRow;
  v: RaceView;
  own: string;
  ask: string;
  canEdit: boolean;
  onChecked: () => void;
}) {
  const { base, site } = useApp();
  const phone = usePhone();
  const [busy, setBusy] = useState(false);
  const top = busiest(r.months, r.month);
  const check = async () => {
    setBusy(true);
    try {
      await send('POST', `${base}/grow/traffic/google`, { query: r.q });
      onChecked();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const seats: Array<{ host: string; you: boolean; s: Seat | null }> = [
    ...r.rivals.map((x) => ({ host: x.host, you: false, s: x as Seat })),
    { host: own, you: true, s: r.you },
  ].sort((a, b) => (a.s?.place ?? 999) - (b.s?.place ?? 999));
  const max = Math.max(...r.months, 1);
  const facts: ReactNode[] = [
    phone && r.difficulty !== null && <Hard key="hard" d={r.difficulty} reach={r.reach} />,
    r.wants && `People want ${WANT[r.wants]}`,
    top && `Busiest in ${top}`,
    r.cpc !== null && r.cpc > 0 && `Advertisers pay $${r.cpc.toFixed(2)} a click`,
    r.reach && `You already hold page one for ${r.held} searches at least this hard`,
    r.smaller && `${r.smaller.host} has weaker links than you, and is at ${r.smaller.place}`,
    r.worth &&
      `About ${compact(r.worth.visits)} more visits a month at ${r.worth.place}${r.worth.money ? `, ${worthMoney(r.worth, site.currency)} here` : ''}`,
    r.why && !r.you && FITS[r.why.kind](r.why.with),
  ].filter(Boolean);
  return (
    <div className="fade-in grid grid-cols-1 gap-x-10 gap-y-5 px-1.5 pb-6 pt-2 sm:px-3 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0">
        {phone && (
          <div className="mb-2 px-3">
            <Track r={r} own={own} i={0} />
          </div>
        )}
        <ol>
          {seats.map((x) => (
            <li key={x.host} className="grid grid-cols-[44px_30px_minmax(0,1fr)] items-center gap-x-2 py-2">
              <span className={`num text-[20px] ${x.s ? '' : 'text-faint'}`}>{x.s ? placeWord(x.s.place) : '–'}</span>
              <Face host={x.host} you={x.you} size={24} />
              <span className="min-w-0">
                <span className={`block truncate text-[16px] ${x.you ? 'font-semibold' : ''}`}>
                  {x.you ? 'You' : (v.racers.find((y) => y.host === x.host)?.name ?? x.host)}
                  {x.s && (
                    <span className="font-normal text-muted">{` · ${HOW[x.s.from]}${x.s.from === 'google' ? '' : ` ${day(x.s.at)}`}`}</span>
                  )}
                  {!x.s && <span className="font-normal text-muted"> · not found in the first three pages</span>}
                </span>
                {x.s?.page &&
                  (x.you ? (
                    <span className="block truncate text-[15px] text-muted">{pageName(x.s.page)}</span>
                  ) : /^https?:/.test(x.s.page) ? (
                    <a
                      href={x.s.page}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="block truncate text-[15px] text-muted underline-offset-4 hover:text-ink hover:underline"
                    >
                      {x.s.page.replace(/^https?:\/\/(www\.)?/, '')}
                    </a>
                  ) : null)}
              </span>
            </li>
          ))}
        </ol>
        {!r.you && r.page && (
          <p className="mt-2 text-[16px] text-muted">
            You already have <span className="text-ink">{pageName(r.page)}</span>. Make that one better.
          </p>
        )}
        {canEdit && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <CopyPrompt text={ask} id={`race:${r.q}`} label="Give it to my AI" className={BTN} onUsed={onUsed} />
            {v.on && (
              <button type="button" onClick={() => void check()} disabled={busy} className={BTN_QUIET}>
                {busy ? <Spinner /> : <Icon name="refresh" size={16} />} Check Google now
              </button>
            )}
          </div>
        )}
      </div>
      <div className="min-w-0">
        {r.months.length > 2 && r.month && (
          <>
            <div role="img" aria-label="People searching it, month by month" className="flex h-16 items-end gap-[3px]">
              {r.months.map((m, k) => (
                <i
                  key={k}
                  title={`${monthOf(r.month!, r.months.length - 1 - k)}: ${m.toLocaleString('en-US')}`}
                  className="block flex-1 rounded-t-[3px]"
                  style={{
                    height: `${Math.max(5, (m / max) * 100)}%`,
                    background: 'var(--d1)',
                    opacity: m === max ? 1 : 0.35,
                  }}
                />
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[15px] text-muted" aria-hidden>
              <span>{monthOf(r.month, r.months.length - 1).slice(0, 3)}</span>
              <span>{monthOf(r.month, 0).slice(0, 3)}</span>
            </div>
          </>
        )}
        <ul className="mt-3 space-y-1 text-[15px] text-ink-2">
          {facts.map((f, k) => (
            <li key={k}>{f}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Who stands first, and where. On a phone it takes the track's place: the track is one press away. */
function Lead({ r }: { r: RaceRow }) {
  const lead = r.rivals[0];
  return lead ? (
    <span className="inline-flex items-center gap-1.5" title={`${lead.host} at place ${placeWord(lead.place)}`}>
      <Face host={lead.host} size={24} />
      <span className="tnum w-4 text-right">{Math.round(lead.place)}</span>
    </span>
  ) : null;
}

function Row({
  r,
  own,
  i,
  open,
  onOpen,
  children,
}: {
  r: RaceRow;
  own: string;
  i: number;
  open: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  const phone = usePhone();
  const people = (
    <span
      className="line-col tnum"
      data-strong
      style={{ '--w': '64px', '--ph': '46px' } as CSSProperties}
      title="People who search it a month"
    >
      {r.volume === null ? '–' : compact(r.volume)}
    </span>
  );
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onOpen} className="line-row line-press press">
        {phone ? (
          <>
            <span className="line-wrap min-w-0 flex-1 text-[16px] font-medium">{r.q}</span>
            <Lead r={r} />
            <span
              className={`tnum w-7 shrink-0 text-center text-[15px] ${r.you ? 'font-semibold text-[var(--d1-strong)]' : 'text-faint'}`}
              title={r.you ? `You at place ${placeWord(r.you.place)}` : 'You are not found'}
            >
              {r.you ? Math.round(r.you.place) : '–'}
            </span>
            {people}
          </>
        ) : (
          <>
            <span className="w-[240px] shrink-0 truncate text-[16px] font-medium" title={r.q}>
              {r.q}
            </span>
            <span className="min-w-0 flex-1 px-3">
              <Track r={r} own={own} i={i} />
            </span>
            {people}
            <span className="w-[96px] shrink-0 text-[15px] text-ink-2">
              <Hard d={r.difficulty} reach={r.reach} />
            </span>
          </>
        )}
      </button>
      {open && children}
    </li>
  );
}

/** How many people a month each site can be found by: you in blue, the rest pale. */
export function Share({ racers }: { racers: Racer[] }) {
  const max = Math.max(...racers.map((r) => r.people), 1);
  return (
    <ul className="line-list">
      {[...racers]
        .sort((a, b) => b.people - a.people || Number(b.you) - Number(a.you))
        .map((r, i) => (
          <li key={r.host} className="line-row">
            <Face host={r.host} you={r.you} size={28} />
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-[16px] leading-[22px] ${r.you ? 'font-semibold' : 'font-medium'}`}>
                {r.you ? 'You' : r.name}
              </span>
              <span
                className="rowbar rowbar-under"
                style={
                  {
                    '--w': `${Math.max(1.5, (r.people / max) * 100).toFixed(1)}%`,
                    '--hue': r.you ? 'var(--d1)' : 'var(--c-direct)',
                    '--i': i,
                  } as CSSProperties
                }
                aria-hidden
              >
                <i />
              </span>
            </span>
            <span
              className="tnum min-w-[58px] text-right text-[16px] font-semibold"
              title={`People a month. ${r.pageOne.toLocaleString('en-US')} searches on page one${r.total !== null ? `, seen in ${r.total.toLocaleString('en-US')} in all` : ''}`}
            >
              {compact(r.people)}
            </span>
          </li>
        ))}
    </ul>
  );
}

function MarketPicker({ v, canEdit, onDone }: { v: RaceView; canEdit: boolean; onDone: () => void }) {
  const { base } = useApp();
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState(v.market.country);
  const [language, setLanguage] = useState(v.market.language);
  const [busy, setBusy] = useState(false);
  const place = MARKETS.find((m) => m.country === country);
  const save = async () => {
    setBusy(true);
    try {
      await send('PUT', `${base}/grow/race/market`, { country, language });
      setOpen(false);
      onDone();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const look = (
    <>
      <Flag code={v.market.country} size={20} /> <span className="max-sm:sr-only">{v.market.name}</span>
      {v.market.language !== 'en' && <span className="max-sm:sr-only"> · {v.market.languageName}</span>}
    </>
  );
  if (!canEdit)
    return (
      <span className="inline-flex h-10 items-center gap-2 px-2 text-[15px] text-muted" title={v.market.words}>
        {look}
      </span>
    );
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={`${v.market.words}. Press to change.`}
        className="press inline-flex h-10 items-center gap-2 rounded-xl px-2.5 text-[15px] font-medium text-muted hover:bg-hover hover:text-ink"
      >
        {look} <Icon name="chevronDown" size={14} />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Which Google?" width={440}>
        <p className="text-[16px] text-muted">
          Places and numbers are different in every country. Pick where your customers are.
        </p>
        <div className="mt-4 space-y-3">
          <select
            aria-label="Country"
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setLanguage(MARKETS.find((m) => m.country === e.target.value)?.languages[0]?.code ?? 'en');
            }}
            className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
          >
            {MARKETS.map((m) => (
              <option key={m.country} value={m.country}>
                {m.name}
              </option>
            ))}
          </select>
          {place && place.languages.length > 1 && (
            <select
              aria-label="Language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="rt-field h-12 w-full bg-hover px-4 text-[17px]"
            >
              {place.languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="mt-5 flex justify-end">
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={busy || (country === v.market.country && language === v.market.language)}
          >
            {busy ? 'Moving' : 'Use this one'}
          </Button>
        </div>
      </Modal>
    </>
  );
}

const MOST = 5;

function RivalPicker({ v, onDone }: { v: RaceView; onDone: () => void }) {
  const { base } = useApp();
  const had = v.racers.filter((r) => !r.you).map((r) => r.host);
  const [hosts, setHosts] = useState<string[]>(had);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = (raw: string) => {
    const host = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]!;
    if (!host || !host.includes('.') || hosts.includes(host) || hosts.length >= MOST) return false;
    setHosts((h) => [...h, host]);
    return true;
  };
  const save = async (list: string[]) => {
    setBusy(true);
    try {
      const got = await send<{ dropped: string[] }>('PUT', `${base}/grow/race/rivals`, { rivals: list });
      if (got.dropped.length) toast(`Left out: ${got.dropped.join(', ')}`, 'bad');
      onDone();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const ideas = v.suggest.filter((s) => !hosts.includes(s.host)).slice(0, 5);
  const pending = text.trim() && text.includes('.') ? [...hosts, text.trim()] : hosts;
  return (
    <div>
      <ul className="space-y-2">
        {hosts.map((h) => (
          <li key={h} className="flex items-center gap-3 rounded-2xl bg-hover py-2 pl-3 pr-1.5">
            <Face host={h} size={28} />
            <span className="min-w-0 flex-1 truncate text-[17px]">{h}</span>
            <button
              type="button"
              aria-label={`Remove ${h}`}
              onClick={() => setHosts(hosts.filter((x) => x !== h))}
              className="press grid h-9 w-9 place-items-center rounded-xl text-muted hover:text-ink"
            >
              <Icon name="x" size={16} />
            </button>
          </li>
        ))}
      </ul>
      {hosts.length < MOST && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (add(text)) setText('');
          }}
        >
          <input
            aria-label="A rival's website"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="rival.com"
            autoCapitalize="none"
            spellCheck={false}
            className="rt-field h-12 min-w-0 flex-1 bg-hover px-4 text-[17px]"
          />
          <button
            type="submit"
            aria-label="Add"
            className="press grid h-12 w-12 place-items-center rounded-xl bg-hover"
          >
            <Icon name="plus" size={18} />
          </button>
        </form>
      )}
      {ideas.length > 0 && hosts.length < MOST && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[15px] text-muted">Often near you</span>
          {ideas.map((s) => (
            <button
              key={s.host}
              type="button"
              onClick={() => add(s.host)}
              title={`In ${s.met} of the searches you looked up`}
              className="press inline-flex h-9 items-center gap-2 rounded-xl bg-hover px-3 text-[15px]"
            >
              <SiteIcon domain={s.host} size={16} /> {s.host}
            </button>
          ))}
        </div>
      )}
      <div className="mt-5 flex justify-end">
        <Button
          variant="primary"
          disabled={busy || !pending.length || pending.join() === had.join()}
          onClick={() => void save(pending)}
        >
          {busy ? 'Saving' : 'Race them'}
        </Button>
      </div>
    </div>
  );
}

const CAME: Record<Taken['came'], { says: string; tone: string }> = {
  up: { says: 'Up', tone: 'text-up-good' },
  down: { says: 'Down', tone: 'text-[var(--down-bad)]' },
  same: { says: 'The same', tone: 'text-muted' },
  early: { says: 'Too early', tone: 'text-muted' },
  unknown: { says: 'Not known', tone: 'text-muted' },
};

/** What came of the searches taken on before, the misses too: a place then, a place now. */
function Came({ taken }: { taken: Taken[] }) {
  const [all, setAll] = useState(false);
  const judged = taken.filter((t) => t.came !== 'early' && t.came !== 'unknown');
  const where = (p: number | null) => (p === null ? '–' : placeWord(p));
  const said = (p: number | null) => (p === null ? 'not found' : `place ${placeWord(p)}`);
  return (
    <div className="min-w-0 border-t border-[var(--border)] pt-3 lg:col-span-2" aria-label="What came of it">
      <header className="flex min-h-9 items-center gap-1">
        <h3 className="card-h">What came of it</h3>
        <InfoTip>
          Each search you took on, with your place that day and now. Google needs about four weeks, so nothing is judged
          before. Other things move places too.
        </InfoTip>
        <span className="flex-1" />
        {judged.length > 0 && (
          <span className="text-[16px] text-muted">
            <b className="tnum font-semibold text-ink">{judged.filter((t) => t.came === 'up').length}</b> of{' '}
            {judged.length} went up
          </span>
        )}
      </header>
      <ul>
        {(all ? taken : taken.slice(0, 3)).map((t) => (
          <li key={t.q} className="flex min-h-10 items-center gap-3 text-[16px]">
            <span className="min-w-0 flex-1 truncate" title={`${t.q}, since ${day(t.at)}`}>
              {t.q}
            </span>
            <span className="tnum shrink-0 text-muted" title={`${said(t.was)}, then ${said(t.now)}`}>
              {where(t.was)} → <b className="font-semibold text-ink">{where(t.now)}</b>
            </span>
            <span className={`w-[88px] shrink-0 truncate text-right ${CAME[t.came].tone}`} title={CAME[t.came].says}>
              {CAME[t.came].says}
            </span>
          </li>
        ))}
      </ul>
      {!all && taken.length > 3 && <ShowAll n={taken.length} onClick={() => setAll(true)} />}
    </div>
  );
}

/** The race in parts: who gets found, and search by search. One card while there is nothing to race yet. */
export function useRace(): PaneDef[] {
  const { base, canEdit, isDemo, site } = useApp();
  const phone = usePhone();
  const q = useData<RaceView>(`${base}/grow/race`);
  const [side, setSide] = useState<Side | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [others, setOthers] = useState(false);
  const [naming, setNaming] = useState(false);
  const [move, setMove] = useState(0);
  const cli = useCli();
  const v = q.data;
  const edit = canEdit && !isDemo;
  const own = site.domain.replace(/^www\./, '');
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'race' || m.type === 'traffic') q.reload();
  });
  const reading = Boolean(v?.reading);
  const reload = q.reload;
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [reading, reload]);
  // What to work on opens first; after that the owner's pick stays.
  const picked =
    side ?? (v ? (v.sides.behind || v.sides.theirs ? (v.sides.theirs ? 'theirs' : 'behind') : 'ahead') : 'theirs');
  const rows = useMemo(() => (v ? v.rows.filter((r) => r.fits && r.side === picked) : []), [v, picked]);
  const unsure = useMemo(() => (v ? v.rows.filter((r) => !r.fits) : []), [v]);
  const one = (body: ReactNode): PaneDef[] => [{ key: 'race', label: 'Found', icon: 'visitors', body }];
  // As tall as the screen while it loads: the card under it waits out of sight, instead of being pushed down
  // in plain view.
  if (!v)
    return one(
      <section className="card rise grid min-h-[calc(100vh-240px)] place-items-center">
        {q.error ? <span className="text-[16px] text-muted">{q.error}</span> : <Spinner />}
      </section>,
    );

  const rivals = v.racers.filter((r) => !r.you);
  const read = async () => {
    try {
      await send('POST', `${base}/grow/race`);
      reload();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };
  const feedAsk = runnable(
    `RankTape wants to know what my rivals are found for on Google. If you have a keyword tool or I give you an export from one, read what ${rivals.map((r) => r.host).join(', ') || 'each rival'} rank for in ${v.market.words.replace(/^Google in /, '')}, and send each one with RankTape's tool save_competitor_keywords: keyword, place, url, monthly searches, difficulty, date. Only numbers the tool shows. Never work any out yourself.`,
    cli,
  );

  if (!rivals.length) {
    return one(
      <section className="card rise grid grid-cols-1 gap-x-14 gap-y-6 p-4 sm:p-8 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div>
          <h2 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[34px]">
            Who do you want to beat?
          </h2>
          <p className="mt-2 max-w-[44ch] text-[16px] text-muted">Name up to five websites.</p>
        </div>
        {edit ? (
          <RivalPicker v={v} onDone={reload} />
        ) : (
          <span className="text-[16px] text-muted">No rivals named yet.</span>
        )}
      </section>,
    );
  }

  const moves = v.moves.flatMap((m) => v.rows.find((r) => r.q === m) ?? []);
  const start = moves[move] ?? moves[0] ?? null;
  // Its place today is kept beside it, and four weeks later this screen says what came of it.
  const took = (r: RaceRow) =>
    void send('POST', `${base}/grow/race/took`, { q: r.q }).then(reload, (e) => toast((e as Error).message, 'bad'));
  const line = (r: RaceRow, i: number) => (
    <Row key={r.q} r={r} own={own} i={i} open={open === r.q} onOpen={() => setOpen(open === r.q ? null : r.q)}>
      <Opened
        r={r}
        v={v}
        own={own}
        ask={runnable(raceAsk(site.domain, r), cli)}
        canEdit={edit}
        onChecked={reload}
        onUsed={() => took(r)}
      />
    </Row>
  );
  const first = phone ? 8 : 10;
  const shown = all ? rows : rows.slice(0, first);
  const oldest = Math.min(...v.racers.map((r) => r.at ?? Infinity));
  const market = <MarketPicker key={`${v.market.country}${v.market.language}`} v={v} canEdit={edit} onDone={reload} />;
  const name = edit && (
    <>
      <IconButton icon="edit" size={18} label="Your rivals" onClick={() => setNaming(true)} />
      <Modal open={naming} onClose={() => setNaming(false)} title="Your rivals" width={480}>
        <RivalPicker
          key={rivals.map((r) => r.host).join()}
          v={v}
          onDone={() => {
            setNaming(false);
            reload();
          }}
        />
      </Modal>
    </>
  );

  if (!v.rows.length) {
    return one(
      <section className="card rise p-4 sm:p-6">
        <header className="flex min-h-9 items-center gap-1">
          <h2 className="card-h flex-1">{reading ? 'Reading what they are found for' : 'The track is ready'}</h2>
          {market}
          {name}
        </header>
        <p className="mt-1 max-w-[52ch] text-[16px] text-muted">
          {reading
            ? 'Under a minute.'
            : (v.stopped ??
              (v.on
                ? 'Press Read, and every search they are found for lands here.'
                : 'Your AI can bring their searches from the keyword tool you use.'))}
        </p>
        <div className={`race-ghost mt-6 ${reading ? 'is-reading' : ''}`} aria-hidden>
          {[0, 1, 2].map((n) => (
            <span key={n} className="race-track">
              <i className="race-one" />
              {rivals.slice(0, 3).map((r, k) => (
                <span
                  key={r.host}
                  className="race-seat"
                  style={{ insetInlineStart: `${[8, 30, 52][(k + n) % 3]}%`, '--k': k + n } as CSSProperties}
                >
                  <Face host={r.host} />
                </span>
              ))}
            </span>
          ))}
        </div>
        {edit && !reading && (
          <div className="mt-6">
            {v.on ? (
              <Button variant="primary" onClick={() => void read()}>
                Read them now
              </Button>
            ) : (
              <CopyPrompt primary text={feedAsk} id="race-feed" label="Give it to my AI" />
            )}
          </div>
        )}
      </section>,
    );
  }

  const from = `${[...(v.search ? ['Your places come from Search Console'] : []), ...v.sources].join(', ')}${Number.isFinite(oldest) ? `, read ${timeAgo(oldest)}` : ''}`;
  return [
    {
      key: 'race',
      label: 'Found',
      icon: 'visitors',
      body: (
        <section
          className="card rise grid grid-cols-1 gap-x-12 gap-y-5 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
          aria-label="Who gets found"
        >
          <div className="min-w-0">
            <header className="mb-1 flex h-9 items-center gap-1">
              <h2 className="card-h">Who gets found</h2>
              <InfoTip>
                People a month who search something the site is on page one for. Only searches on this page count, so it
                compares, it isn't anyone's traffic.
              </InfoTip>
              <span className="flex-1" />
              {name}
            </header>
            <Share racers={v.racers} />
          </div>
          {start && (
            <div className="min-w-0 max-lg:border-t max-lg:border-[var(--border)] max-lg:pt-3 lg:border-l lg:border-[var(--border)] lg:pl-12">
              <header className="flex h-9 items-center justify-between gap-3">
                <h2 className="card-h">
                  {moves.length > 1 ? `Your ${moves.length === 2 ? 'two' : 'three'} moves` : 'Start here'}
                </h2>
                {moves.length > 1 && (
                  <Tabs
                    value={String(moves.indexOf(start))}
                    options={moves.map((m, n) => [
                      String(n),
                      <span key={m.q} title={m.q} className="num px-1">
                        {n + 1}
                      </span>,
                    ])}
                    onChange={(n) => setMove(Number(n))}
                  />
                )}
              </header>
              <div key={start.q} className="fade-in">
                <div className="mt-1 text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-[26px]">
                  {start.q}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[16px] text-ink-2">
                  {start.volume !== null && (
                    <span title="People who search it a month">
                      <b className="tnum font-semibold text-ink">{compact(start.volume)}</b> a month
                    </span>
                  )}
                  <Hard d={start.difficulty} reach={start.reach} />
                  {!start.reach && (
                    <span className="min-w-0 truncate text-muted">
                      {start.page ? pageName(start.page) : 'No page yet'}
                    </span>
                  )}
                </div>
                <div className="mt-3 pr-3">
                  <Track r={start} own={own} i={0} />
                </div>
                {start.smaller && (
                  <p
                    className="mt-2 flex min-w-0 items-center gap-2 text-[16px]"
                    title={`How strong their links are: ${start.smaller.strength} of 100. Yours: ${start.smaller.yours}.`}
                  >
                    <Face host={start.smaller.host} size={22} />
                    <span className="min-w-0 truncate">
                      {start.smaller.host}{' '}
                      <span className="text-muted">is smaller than you, and at {start.smaller.place}</span>
                    </span>
                  </p>
                )}
                {start.worth && (
                  <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[16px]">
                    <b className="tnum font-semibold text-up-good">+{compact(start.worth.visits)}</b>
                    <span className="text-muted">visits a month at {start.worth.place}</span>
                    {start.worth.money && (
                      <b className="tnum font-semibold">· {worthMoney(start.worth, site.currency)}</b>
                    )}
                    <InfoTip>
                      How often people press you at that place on Google
                      {start.worth.money
                        ? `, and what ${start.worth.money.sales} sales from search brought you in 90 days`
                        : ''}
                      . A guess from your own past, not a promise.
                    </InfoTip>
                  </p>
                )}
                {start.ai && (
                  <p
                    className="mt-2 flex min-w-0 items-center gap-2 text-[16px]"
                    title={`Opened in ${start.ai.times} of ${start.ai.of} answers to "${start.ai.question}".`}
                  >
                    <Face host={start.ai.host} size={22} />
                    <span className="min-w-0 truncate">
                      <a className="hover:underline" href={start.ai.page} target="_blank" rel="noopener noreferrer">
                        {start.ai.host}
                      </a>{' '}
                      <span className="text-muted">is what AI reads for this</span>
                    </span>
                  </p>
                )}
                {edit && (
                  <div className="mt-4">
                    <CopyPrompt
                      key={start.q}
                      primary
                      text={runnable(raceAsk(site.domain, start), cli)}
                      id="race-start"
                      label="Give it to my AI"
                      className={BTN}
                      onUsed={() => took(start)}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
          {v.taken.length > 0 && <Came taken={v.taken} />}
        </section>
      ),
    },
    {
      key: 'searches',
      label: 'Searches',
      icon: 'search',
      body: (
        <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="Search by search">
          <header className="flex min-h-9 items-center gap-1">
            <h2 className="card-h">Search by search</h2>
            <InfoTip>
              Left is first place on Google, and the pale part is page one. The number is how many people search it a
              month. The bars say how strong page one is, and they are blue when you already hold page one for searches
              as hard. {from}.
            </InfoTip>
            <span className="flex-1" />
            {edit && !v.on && <CopyPrompt icon text={feedAsk} id="race-feed" label="Bring more with my AI" />}
            {market}
          </header>
          <div className="heaps sm:max-w-[420px]" role="tablist" aria-label="Who stands first">
            {(['theirs', 'behind', 'ahead'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={picked === s}
                aria-label={`${SIDE[s].says}: ${v.sides[s]}`}
                title={SIDE[s].says}
                className="heap press"
                onClick={() => {
                  setSide(s);
                  setAll(false);
                  setOpen(null);
                }}
              >
                <b className="num">{v.sides[s].toLocaleString('en-US')}</b>
                <span>{SIDE[s].label}</span>
              </button>
            ))}
          </div>
          {!phone && (
            <div className="line-row line-head" aria-hidden>
              <span className="w-[240px] shrink-0" />
              <span className="min-w-0 flex-1 px-3">
                <span className="race-axis tnum">
                  {[1, 3, 10].map((p) => (
                    <i key={p} style={{ insetInlineStart: `${spot(p)}%` }}>
                      {p}
                    </i>
                  ))}
                  <i style={{ insetInlineStart: `${spot(15)}%` }}>Page 2</i>
                </span>
              </span>
              <span className="w-16 shrink-0 text-right">A month</span>
              <span className="w-[96px] shrink-0">To win</span>
            </div>
          )}
          <ol className="line-list">{shown.map(line)}</ol>
          {!rows.length && <p className="py-8 text-center text-[16px] text-muted">{SIDE[picked].none}</p>}
          {rows.length > shown.length && <ShowAll n={rows.length} onClick={() => setAll(true)} />}
          {picked === 'theirs' && unsure.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                aria-expanded={others}
                onClick={() => setOthers(!others)}
                className="press inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-[16px] text-muted hover:text-ink"
              >
                <b className="tnum font-semibold">{unsure.length.toLocaleString('en-US')}</b> others, likely not for you
                <Icon name="chevronDown" size={16} className={`transition-transform ${others ? 'rotate-180' : ''}`} />
              </button>
              {others && <ol className="line-list fade-in opacity-80">{unsure.slice(0, 40).map(line)}</ol>}
            </div>
          )}
          {(reading || v.stopped || v.homeless.length > 0) && (
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-muted">
              {reading && (
                <span className="inline-flex items-center gap-2">
                  <Spinner size={14} /> Reading
                </span>
              )}
              {v.stopped && <span>{v.stopped}</span>}
              {v.homeless.length > 0 && (
                <span>
                  {v.homeless.join(', ')}: no website of {v.homeless.length === 1 ? 'its' : 'their'} own to race.
                </span>
              )}
            </div>
          )}
        </section>
      ),
    },
  ];
}
