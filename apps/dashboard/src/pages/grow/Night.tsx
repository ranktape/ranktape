import { useRef, useState, type CSSProperties } from 'react';
import { fillLine, HOLE, tidyLine } from '@ranktape/shared';
import { attempt, send, useData } from '../../api';
import { useAgent } from '../../components/agent';
import { StillComing, type Room } from '../../components/AtOnce';
import { Icon } from '../../components/icons';
import { SiteIcon } from '../../components/logos';
import { Sign } from '../../components/Sign';
import { Button, Fold, useCopy } from '../../components/ui';
import { useApp } from '../../context';
import { shortDate } from '../../format';
import { useLiveEvent } from '../../live';
import { OpenGoogle, useOwnGoogle } from './OpenGoogle';
import { CopyPrompt } from './shared';
import { BTN, BTN_ICON, BTN_QUIET } from './trafficKit';

/**
 * One thing for today, prepared overnight. The night is drawn as the moon's own night: five moons on their
 * way over the sky, each fuller than the last, one for each of the crew. Press one to read what it did.
 */

/** What GET /:site/night answers (apps/server/src/night/night.ts). */
interface NightView {
  night: {
    day: string;
    at: number;
    crew: Array<{ who: 'scout' | 'analyst' | 'maker' | 'guard' | 'reporter'; n: number | null; did: string }>;
    offer: {
      id: string;
      kind: string;
      title: string;
      why: string;
      how: string;
      who: 'you' | 'ai' | 'both';
      host?: string;
      page?: { url: string; title: string };
      href?: string;
      contact?: string;
      words?: string;
      needsLine: boolean;
      effort?: string;
      sign?: string;
      move?: { from: number | null; to: number };
      checks: Array<{ id: string; ok: boolean; says: string }>;
    } | null;
    stopped: Array<{ title: string; why: string }>;
    names?: NewName[];
    answer: { what: 'done' | 'ai' | 'no'; at: number } | null;
  } | null;
  taken: number;
}
interface NewName {
  domain: string;
  created_at: number | null;
  free_at: number | null;
  kind: string;
}
type Offer = NonNullable<NonNullable<NightView['night']>['offer']>;
type Crew = NonNullable<NightView['night']>['crew'];

const NAME = { scout: 'Scout', analyst: 'Analyst', maker: 'Maker', guard: 'Guard', reporter: 'Reporter' } as const;
/** How high each moon stands on its way over: up, across, down. */
const HIGH = [20, 6, 0, 6, 20];

/** The lit part of a moon, `k` of it: a half circle and the edge of the shadow, which is an ellipse. */
function lit(k: number): string {
  return `M0,-10 A10,10 0 0 1 0,10 A${(Math.abs(1 - 2 * k) * 10).toFixed(2)},10 0 0 ${k < 0.5 ? 0 : 1} 0,-10 Z`;
}

function Moons({ crew }: { crew: Crew }) {
  const [at, setAt] = useState(crew.length - 1);
  const now = crew[at] ?? crew.at(-1);
  return (
    <div>
      <h3 className="card-h">While you slept</h3>
      <div role="group" aria-label="The night crew" className="mt-2 flex max-w-[280px] justify-between">
        {crew.map((c, i) => (
          <button
            key={c.who}
            type="button"
            aria-pressed={i === at}
            aria-label={`${NAME[c.who]}: ${c.did}`}
            title={NAME[c.who]}
            onClick={() => setAt(i)}
            className="moon press grid h-11 w-11 place-items-center rounded-full"
            style={{ marginTop: HIGH[i] ?? 0, '--i': i } as CSSProperties}
          >
            <svg viewBox="-11 -11 22 22" width={28} height={28} aria-hidden>
              <circle r={10} className="moon-dark" />
              <path
                d={i === crew.length - 1 ? 'M0,-10 A10,10 0 1 1 0,10 A10,10 0 1 1 0,-10 Z' : lit((i + 1) / crew.length)}
                className="moon-lit"
              />
            </svg>
          </button>
        ))}
      </div>
      {now && (
        <p key={now.who} className="fade-in mt-2 min-h-[44px] max-w-[34ch] text-[15px] leading-normal text-muted">
          <span className="font-semibold text-ink">{NAME[now.who]}.</span> {now.did}
        </p>
      )}
    </div>
  );
}

/** The message, with the owner's own words landing in it as they type. */
function Words({ text, line }: { text: string; line: string }) {
  const [before, after] = line ? [] : text.split(HOLE);
  return (
    <div className="max-w-[62ch] whitespace-pre-line break-words rounded-2xl bg-hover p-3.5 text-[16px] leading-relaxed">
      {after === undefined ? (
        <Fold lines={2}>{fillLine(text, line)}</Fold>
      ) : (
        <>
          {before}
          <span className="whitespace-nowrap rounded-md bg-[var(--d1-area)] px-1.5 py-0.5">your difference</span>
          {after}
        </>
      )}
    </div>
  );
}

function OneThing({ o, day, onDone }: { o: Offer; day: string; onDone: () => void }) {
  const { base, canEdit, isDemo } = useApp();
  const { name } = useAgent();
  const edit = canEdit && !isDemo;
  const [line, setLine] = useState('');
  const [went, setWent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, copy] = useCopy();
  const field = useRef<HTMLInputElement>(null);
  const place = o.page?.url ?? o.href;
  const to = o.contact ?? place;
  const plan = o.kind === 'plan';
  // Google's numbers are the one step a press brings in: straight to Google's own page, where this server can
  // ask it.
  const google = useOwnGoogle() && o.id === 'plan:connect';

  const answer = async (what: 'done' | 'ai' | 'no') => {
    setBusy(true);
    if (await attempt(() => send('POST', `${base}/night/answer`, { day, answer: what }))) onDone();
    setBusy(false);
  };
  /** Copies the message, keeps the owner's line for every message after, and opens where it goes. */
  const go = () => {
    if (o.needsLine && edit && tidyLine(line).length < 3) return field.current?.focus();
    if (o.words) copy(fillLine(o.words, line));
    if (to) window.open(to, '_blank', 'noopener,noreferrer');
    if (o.needsLine && edit) void attempt(() => send('POST', `${base}/night/line`, { line }));
    setWent(true);
  };
  const label = !o.words
    ? 'Open it'
    : o.contact
      ? 'Copy and write'
      : place
        ? o.page
          ? 'Copy and open'
          : 'Copy and find it'
        : 'Copy the message';
  const ai = name ?? 'my AI';
  // The line above the message already says who the page names.
  const checks = o.checks.filter((c) => c.id !== 'names');
  const [asked, setAsked] = useState(false);

  return (
    <div className="min-w-0">
      <div className="flex items-start gap-3.5">
        {o.host && <SiteIcon domain={o.host} size={28} />}
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 break-words text-[20px] font-semibold leading-tight tracking-[-0.02em] sm:text-[22px]">
            {o.title}
            {o.move && (
              <span
                data-night-move
                title={`Your place among all websites: ${o.move.from ? `#${o.move.from.toLocaleString()}` : 'none'} now, #${o.move.to.toLocaleString()} with this one link`}
                className="inline-flex"
              >
                {o.move.from ? (
                  <Sign now={o.move.from} before={o.move.to} as={o.move.from - o.move.to} />
                ) : (
                  <span className="badge badge-good">#{o.move.to.toLocaleString()}</span>
                )}
              </span>
            )}
          </h2>
          <p className="mt-1.5 max-w-[56ch] text-[16px] leading-relaxed text-ink-2">{o.why}</p>
        </div>
      </div>

      {o.words && (
        <div className="mt-4">
          <Words text={o.words} line={o.needsLine ? tidyLine(line) : ''} />
          {o.needsLine && edit && (
            <label className="mt-3 block max-w-[62ch]">
              <span className="text-[16px] font-medium">What does yours do that the others don't?</span>
              <input
                ref={field}
                value={line}
                maxLength={160}
                onChange={(e) => setLine(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && go()}
                placeholder="Sends the reminder for me"
                className="rt-field mt-2 h-12 w-full rounded-xl px-4 text-[17px]"
              />
            </label>
          )}
        </div>
      )}
      {!o.words && o.how && !plan && <p className="mt-2.5 max-w-[56ch] text-[16px] leading-relaxed">{o.how}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {google ? (
          <>
            <OpenGoogle />
            {name && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void answer('ai')}
                aria-label={`Let ${name} do it`}
                title={`Let ${name} do it`}
                className={BTN_ICON}
              >
                <Icon name="ai" size={19} />
              </button>
            )}
          </>
        ) : plan ? (
          <>
            {edit && name ? (
              <Button variant="primary" className={BTN} icon="ai" loading={busy} onClick={() => void answer('ai')}>
                Let {name} do it
              </Button>
            ) : (
              <CopyPrompt primary text={o.how} id={o.id} className={BTN} />
            )}
            {edit && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void answer('done')}
                aria-label="Done"
                title="Done"
                className={BTN_ICON}
              >
                <Icon name="check" size={19} />
              </button>
            )}
          </>
        ) : went && edit ? (
          <>
            <Button variant="primary" className={BTN} icon="check" loading={busy} onClick={() => void answer('done')}>
              {o.words ? 'I sent it' : 'Done'}
            </Button>
            <button type="button" onClick={go} className={BTN_QUIET}>
              {o.words ? 'Copy again' : 'Open again'}
            </button>
          </>
        ) : (
          <>
            <Button variant="primary" className={BTN} icon={o.words ? 'copy' : 'external'} onClick={go}>
              {label}
            </Button>
            {edit && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void answer('ai')}
                aria-label={`Let ${ai} do it`}
                title={`Let ${ai} do it`}
                className={BTN_ICON}
              >
                <Icon name="ai" size={19} />
              </button>
            )}
          </>
        )}
        {o.page && o.contact && (
          <a
            href={o.page.url}
            target="_blank"
            rel="noreferrer"
            aria-label="See the page"
            title={`See the page: ${o.page.title}`}
            className={BTN_ICON}
          >
            <Icon name="external" size={18} />
          </a>
        )}
        {edit && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer('no')}
            aria-label="Not for me"
            title="Not for me"
            className={BTN_ICON}
          >
            <Icon name="x" size={18} />
          </button>
        )}
      </div>

      {(o.effort || checks.length > 0) && (
        <p className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-muted">
          {o.effort && (
            <span className="inline-flex items-center gap-1.5" title={o.sign ? `It worked when: ${o.sign}` : undefined}>
              <Icon name="history" size={14} /> {o.effort}
            </span>
          )}
          {checks.length > 0 && (
            <button
              type="button"
              onClick={() => setAsked(!asked)}
              aria-expanded={asked}
              aria-label="Checked overnight"
              title="Checked overnight"
              className="press inline-flex items-center gap-1.5 hover:text-ink"
            >
              <Icon name="check" size={14} strokeWidth={2.5} className="shrink-0" />
              {checks.length} checked
              <Icon name="chevronDown" size={14} className={`transition-transform ${asked ? 'rotate-180' : ''}`} />
            </button>
          )}
        </p>
      )}
      {asked && checks.length > 0 && (
        <ul aria-label="Checked overnight" className="mt-2 space-y-1 text-[15px] text-muted">
          {checks.map((c) => (
            <li key={c.id} className="flex items-center gap-1.5">
              <Icon name="check" size={14} strokeWidth={2.5} className="shrink-0" />
              {c.says.replace(/\.$/, '')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const THERE: Record<string, string> = {
  live: 'Live',
  sale: 'For sale',
  script: 'Runs your script',
  empty: 'Nothing on it yet',
};

/** A name like the site's that somebody registered lately. The owner says whose it is right here. */
function Names({ names, onSaid }: { names: NewName[]; onSaid: () => void }) {
  const { base, canEdit, isDemo } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const say = async (domain: string, mark: 'mine' | 'hide') => {
    setBusy(domain);
    if (await attempt(() => send('POST', `${base}/mentions/domains/mark`, { domain, mark }))) onSaid();
    setBusy(null);
  };
  return (
    <div data-new-names>
      <h3
        className="card-h"
        title={names.length === 1 ? 'Somebody took a name like yours' : 'Somebody took names like yours'}
      >
        {names.length === 1 ? 'A name like yours' : 'Names like yours'}
      </h3>
      <ul className="mt-1.5">
        {names.map((n) => (
          <li key={n.domain} className="flex items-center gap-1">
            <span className="min-w-0 flex-1">
              <a
                href={`https://${n.domain}`}
                target="_blank"
                rel="noreferrer noopener nofollow"
                className="block truncate text-[16px] font-medium hover:underline"
                title={n.domain}
              >
                {n.domain}
              </a>
              <span className="block truncate text-[15px] text-muted">
                {[
                  n.created_at ? shortDate(n.created_at) : n.free_at ? `Free until ${shortDate(n.free_at)}` : '',
                  THERE[n.kind],
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            {canEdit && !isDemo && (
              <>
                <button
                  type="button"
                  disabled={busy === n.domain}
                  onClick={() => void say(n.domain, 'mine')}
                  aria-label="That's mine"
                  title="That's mine"
                  className={BTN_ICON}
                >
                  <Icon name="check" size={17} />
                </button>
                <button
                  type="button"
                  disabled={busy === n.domain}
                  onClick={() => void say(n.domain, 'hide')}
                  aria-label="Not related"
                  title="Not related"
                  className={BTN_ICON}
                >
                  <Icon name="x" size={17} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const SAID = { done: 'Done for today', ai: "It's on your AI's list", no: "Dropped. It won't come back" } as const;

export const NIGHT_ROOM: Room = [357, 686];

export function NightCard() {
  const { base } = useApp();
  const q = useData<NightView>(`${base}/night`);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => {
    if (m.type === 'night') q.reload();
  });
  if (!q.data) return q.error ? null : <StillComing room={NIGHT_ROOM} />;
  const { night, taken } = q.data;
  const names = night?.names?.length ? <Names names={night.names} onSaid={q.reload} /> : null;

  if (!night?.offer || night.answer) {
    const title = !night
      ? 'Your night crew starts tonight'
      : night.answer
        ? SAID[night.answer.what]
        : 'Nothing needs you today';
    const sub = !night
      ? 'One thing worth doing, checked, every morning.'
      : `The next one comes tomorrow morning.${taken > 1 ? ` That's ${taken} in 30 nights.` : ''}`;
    return (
      <section
        className="card rise flex flex-wrap items-center gap-x-12 gap-y-4 p-4 sm:px-6"
        data-night={!night ? 'none' : night.answer ? 'answered' : 'quiet'}
      >
        <div className="flex min-w-0 flex-1 basis-[300px] items-center gap-5">
          <svg viewBox="-11 -11 22 22" width={30} height={30} aria-hidden className="shrink-0">
            <circle r={10} className="moon-dark" />
            <path d={lit(0.3)} className="moon-lit" />
          </svg>
          <div className="min-w-0">
            <h2 className="card-h">{title}</h2>
            <p className="text-[15px] text-muted">{sub}</p>
          </div>
        </div>
        {names}
      </section>
    );
  }

  return (
    <section
      className="card rise grid grid-cols-1 gap-x-12 gap-y-6 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_280px]"
      aria-label="One thing for today"
      data-night="open"
    >
      <OneThing key={night.day} o={night.offer} day={night.day} onDone={q.reload} />
      <div className="space-y-5">
        <Moons crew={night.crew} />
        {names}
      </div>
    </section>
  );
}
