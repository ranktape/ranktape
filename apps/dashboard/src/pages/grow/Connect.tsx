import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { useApp } from '../../context';
import { shortDate, timeAgo } from '../../format';
import { useLiveEvent } from '../../live';
import { navigate } from '../../router';
import { GoogleSheet, told } from '../../components/ToGoogle';
import { Icon } from '../../components/icons';
import { BrandIcon, SiteIcon } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { Confirm, InfoTip, LiveDot, Spinner } from '../../components/ui';
import { OldDoor } from '../../components/OldNumbers';
import { oldTool, type OldLine } from '@ranktape/shared/src/old/days';
import { chooseOld, noon, whereTheyShow } from '../../old';
import { FoundTrack } from './Found';

/**
 * Connect: sign in once on the platform's own page, and its numbers come here by themselves. Logos and one
 * word. Everything else appears only once there's something to show.
 */

type State = 'off' | 'ready' | 'choose' | 'reading' | 'live' | 'error';

interface Connection {
  id: string;
  name: string;
  recommended: boolean;
  ready: boolean;
  own: boolean;
  state: State;
  property: string | null;
  choices: Array<{ id: string; name: string; on?: boolean }>;
  /** pick one of them, or (PostHog's events) as many as matter */
  pick: 'one' | 'some';
  /** no real sign-in has worked with it yet: only the person who runs this server sees it */
  testing: boolean;
  lastReadAt: number | null;
  error: string | null;
  months: number;
  /** null: the visits database couldn't be asked just now */
  visits: number | null;
  /** one line about what else it brings (Vercel: AI reads from its logs, or what Pro would add) */
  note: string | null;
}

interface ConnectData {
  /** something here can be connected */
  on: boolean;
  /** one-click sign-in through Composio is switched on */
  composio: boolean;
  platforms: Connection[];
}

const BRAND: Record<string, string> = {
  gsc: 'Search Console',
  ga4: 'Google Analytics',
  vercel: 'Vercel',
  github: 'GitHub',
  supabase: 'Supabase',
  posthog: 'PostHog',
  googleads: 'Google Ads',
  metaads: 'Meta Ads',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  tiktok: 'TikTok',
  x: 'X (Twitter)',
  pinterest: 'Pinterest',
  mailchimp: 'Mailchimp',
  brevo: 'Brevo',
};

function Logo({ id, size }: { id: string; size: number }) {
  const brand = BRAND[id];
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      {brand ? <BrandIcon name={brand} size={size} /> : <SiteIcon domain={`${id}.com`} size={size} />}
    </span>
  );
}

const WHAT: Record<string, string> = {
  gsc: 'clicks',
  ga4: 'visits',
  vercel: 'releases',
  github: 'releases',
  supabase: 'new accounts',
  posthog: 'events',
};

/** Said before the press: what comes here, and what never does. */
const BRINGS: Record<string, string> = {
  vercel: 'Every release, on your traffic chart',
  github: 'Every release. Never your code',
  supabase: 'How many new accounts. Never who',
  posthog: 'The events you pick, joined to the visit',
};

/** These send each thing as it happens, so there is nothing to go and read. */
const SENDS = new Set(['github', 'posthog']);

/** What Disconnect does to what is already here. */
const LEAVES: Record<string, string> = {
  vercel: 'Releases already here stay.',
  github: 'Releases already here stay. To take the app off GitHub too: GitHub, Settings, Applications.',
  posthog: 'New events stop coming. The ones already here stay.',
  supabase: 'The counts it brought are removed. Your Supabase stays as it is.',
};

/**
 * The owner's one-time switch, right where it's needed. One key from Composio, whose Google sign-in is
 * already approved, turns on one-click sign-in for every site on this server. Customers never see this, only
 * the Connect buttons after it.
 */
function SwitchOn({ ready, onDone }: { ready: Connection[]; onDone: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await send('PUT', '/api/owner/keys/composio', { value: value.trim() });
      setValue('');
      toast('Switched on. Press Connect.');
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  const step = 'num grid h-9 w-9 shrink-0 place-items-center rounded-full bg-hover text-[17px]';
  return (
    <section className="card rise p-5 sm:p-8">
      <div className="flex items-center gap-3">
        {ready.map((c) => (
          <Logo key={c.id} id={c.id} size={30} />
        ))}
      </div>
      <h2 className="num mt-5 text-[30px] leading-[1.12] sm:text-[44px]">Switch on one-click sign-in</h2>
      <p className="mt-2 text-[17px] text-muted">
        {ready.map((c) => c.name).join(' and ')}, for every site here. Once.
      </p>
      <ol className="mt-7 space-y-4">
        <li className="flex items-center gap-4">
          <span className={step}>1</span>
          <a
            href="https://platform.composio.dev"
            target="_blank"
            rel="noreferrer"
            className="press inline-flex min-w-0 items-center gap-1.5 text-[17px] font-medium underline-offset-4 hover:underline"
          >
            Make a free Composio account, copy its API key <Icon name="external" size={15} className="shrink-0" />
          </a>
        </li>
        <li className="flex items-center gap-4">
          <span className={step}>2</span>
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (value.trim() && !busy) void save();
            }}
          >
            <input
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-label="Composio API key"
              placeholder="Paste the key here"
              className="h-12 min-w-0 flex-1 rounded-xl bg-hover px-4 text-[17px] outline-none"
            />
            <button
              type="submit"
              disabled={busy || !value.trim()}
              className="press inline-flex h-12 shrink-0 items-center rounded-xl bg-s1 px-5 text-[17px] font-semibold text-on-s1 disabled:opacity-40"
            >
              {busy ? <Spinner /> : 'Switch on'}
            </button>
          </form>
        </li>
      </ol>
    </section>
  );
}
const longAgo = (months: number) => (months === 1 ? '1 month' : `${months} months`);

const QUIET =
  'press inline-flex h-10 items-center rounded-xl px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink';

const ROW = 'line-row line-press press min-h-[58px]';
const MARK = 'grid w-8 shrink-0 place-items-center';
const GO = 'inline-flex h-10 shrink-0 items-center gap-2 rounded-xl bg-hover px-3.5 text-[15px] font-semibold';

/**
 * One that can be connected: its logo, its name, and the press. What it brings here, and what never comes, is
 * said when pointed at.
 */
function Ready({
  c,
  can,
  warns,
  busy,
  onConnect,
}: {
  c: Connection;
  can: boolean;
  warns?: boolean;
  busy: boolean;
  onConnect: () => void;
}) {
  const says = c.testing ? 'Only you see this, until your first sign-in works' : (BRINGS[c.id] ?? '');
  return (
    <button
      type="button"
      disabled={!can || busy}
      onClick={onConnect}
      title={says || undefined}
      className={`${ROW} disabled:cursor-default`}
    >
      <span className={MARK}>
        <Logo id={c.id} size={26} />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <span className="shrink-0 text-[16px] font-medium">{c.name}</span>
        {says && <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">{says}</span>}
      </span>
      {can && (
        <span className={GO}>
          {busy ? <Spinner /> : 'Connect'}
          {warns && <Icon name="info" size={16} className="text-muted" />}
        </span>
      )}
    </button>
  );
}

/** The one question some of them ask after signing in: which of these is this website? */
function Choose({
  c,
  can,
  busy,
  onConnect,
  onChoose,
}: {
  c: Connection;
  can: boolean;
  busy: boolean;
  onConnect: () => void;
  onChoose: (picked: string[]) => void;
}) {
  return (
    <section className="card p-4 sm:p-6">
      <h2 className="flex items-center gap-3 text-[18px] font-semibold tracking-[-0.012em]">
        <Logo id={c.id} size={26} /> {c.choices.length ? 'Which one is this site?' : 'Nothing on this account'}
      </h2>
      <ul className="scroll-thin mt-2 max-h-64 overflow-auto">
        {c.choices.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              disabled={!can || busy}
              onClick={() => onChoose([x.id])}
              className="line-row line-press press text-[16px] font-medium"
            >
              <span className="truncate">{x.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {can && !c.choices.length && (
        <button type="button" onClick={onConnect} className={`${QUIET} mt-2`}>
          Use another account
        </button>
      )}
    </section>
  );
}

/**
 * One that is connected: how much it brought, and whether it still comes. Reading again and letting go of it
 * are one press under.
 */
function Made({
  c,
  old,
  can,
  progress,
  onConnect,
  onRead,
  onRemove,
}: {
  c: Connection;
  old?: OldLine;
  can: boolean;
  progress?: { done: number; of: number };
  onConnect: () => void;
  onRead: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const reading = c.state === 'reading';
  const bad = c.state === 'error';
  // Each is read about once a day. Two days with no read means these numbers stop at that day: say so, not a
  // live dot.
  const stale =
    !reading && !bad && !SENDS.has(c.id) && Boolean(c.lastReadAt) && Date.now() - (c.lastReadAt ?? 0) > 2 * 86_400_000;
  return (
    <li>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={ROW}>
        <span className={MARK}>
          <Logo id={c.id} size={26} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <span className="truncate text-[16px] font-medium">{c.name}</span>
          <span
            className={`shrink-0 text-[15px] max-sm:hidden ${bad || stale ? 'font-medium text-down-bad' : 'text-muted'}`}
          >
            {bad
              ? 'Stopped'
              : stale
                ? `Not read since ${shortDate(c.lastReadAt ?? 0)}`
                : c.months > 0
                  ? longAgo(c.months)
                  : ''}
          </span>
        </span>
        {!bad && (
          <span className="shrink-0 text-right">
            <b
              className="num text-[20px]"
              title={c.visits === null ? "Couldn't count this just now. It comes back by itself." : undefined}
            >
              {c.visits === null ? '–' : c.visits.toLocaleString('en-US')}
            </b>
            <span className="ml-1.5 text-[15px] text-muted">{WHAT[c.id] ?? 'rows'}</span>
          </span>
        )}
        <span className="grid w-5 shrink-0 place-items-center">
          {reading ? (
            <Spinner />
          ) : bad ? (
            <i className="h-2 w-2 rounded-full bg-[var(--down-bad)]" />
          ) : (
            <LiveDot on={!stale} />
          )}
        </span>
      </button>
      {reading && (
        <div className="mx-2.5 mb-2 h-[3px] overflow-hidden rounded-full bg-hover">
          <div
            className="h-full rounded-full bg-[var(--d1)] transition-[width] duration-500"
            style={
              { width: progress?.of ? `${Math.round((progress.done / progress.of) * 100)}%` : '10%' } as CSSProperties
            }
          />
        </div>
      )}
      {open && (
        <div className="fade-in space-y-2.5 px-1.5 pb-4 pt-1 text-[16px] sm:pl-[56px] sm:pr-2.5">
          {c.property && (
            <div className="truncate" title={c.property}>
              {c.property}
            </div>
          )}
          {c.error && <div className="leading-snug text-muted">{c.error}</div>}
          {stale && (
            <div className="text-ink-2 sm:hidden">{`Not read since ${shortDate(c.lastReadAt ?? 0)}: these numbers stop there`}</div>
          )}
          {c.note && !bad && <p className="leading-snug text-ink-2">{c.note}</p>}
          {c.lastReadAt && (
            <div className="text-[15px] text-muted">
              {SENDS.has(c.id) ? 'Last heard' : 'Read'} {timeAgo(c.lastReadAt)}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {old && <SeeOnChart id={old.id} from={old.from} to={old.to} />}
            {can && (
              <>
                {bad ? (
                  <button type="button" onClick={onConnect} className={GO}>
                    Connect again
                  </button>
                ) : (
                  !SENDS.has(c.id) && (
                    <button
                      type="button"
                      onClick={onRead}
                      disabled={reading}
                      aria-label="Read now"
                      title="Read now"
                      className="press grid h-10 w-10 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink"
                    >
                      <Icon name="refresh" size={18} />
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={onRemove}
                  className="press ml-auto inline-flex h-10 items-center rounded-xl px-3 text-[15px] font-medium text-down-bad hover:bg-hover"
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/** Every way to the chart that shows a tool's numbers: its line switched on, on dates that have it. */
function SeeOnChart({ id, from, to }: { id: string; from: string; to: string }) {
  const { site } = useApp();
  return (
    <button
      type="button"
      onClick={() => {
        chooseOld(site.id, id);
        navigate({ view: 'overview', filters: {}, params: {}, ...whereTheyShow(from, to, site.timezone) });
      }}
      className={GO}
    >
      <Icon name="lineChart" size={17} /> See the chart
    </button>
  );
}

/** Numbers brought in a file (components/BringOld.tsx): how many, from when to when, and the way to them. */
function Brought({ line, can, onRemove }: { line: OldLine; can: boolean; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const when = `${shortDate(noon(line.from))} to ${shortDate(noon(line.to))}`;
  return (
    <li>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={ROW} title={when}>
        <span className={MARK}>
          <BrandIcon name={line.name} size={26} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <span className="truncate text-[16px] font-medium">{line.name}</span>
          <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">{when}</span>
        </span>
        <span className="shrink-0 text-right">
          <b className="num text-[20px]">{line.visits.toLocaleString('en-US')}</b>
          <span className="ml-1.5 text-[15px] text-muted">visits</span>
        </span>
        <span className="grid w-5 shrink-0 place-items-center">
          <Icon name="check" size={16} className="text-up-good" />
        </span>
      </button>
      {open && (
        <div className="fade-in flex flex-wrap items-center gap-1.5 px-1.5 pb-4 pt-1 sm:pl-[56px] sm:pr-2.5">
          <SeeOnChart id={line.id} from={line.from} to={line.to} />
          {can && (
            <button
              type="button"
              onClick={onRemove}
              className="press ml-auto inline-flex h-10 items-center rounded-xl px-3 text-[15px] font-medium text-down-bad hover:bg-hover"
            >
              Remove
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Sales come another way: the payment company writes to us about each one. So they have a page of their own,
 * in Money.
 */
function MoneyRow({ can }: { can: boolean }) {
  const { base } = useApp();
  const q = useData<{ integrations: Array<{ provider: string }>; providers: Array<{ id: string; name: string }> }>(
    `${base}/integrations`,
  );
  const on = (q.data?.providers ?? [])
    .filter((p) => q.data!.integrations.some((i) => i.provider === p.id))
    .map((p) => p.name);
  // Until we know whether one is connected, the line asks for nothing.
  const known = Boolean(q.data || q.error);
  return (
    <button
      type="button"
      onClick={() => navigate({ view: 'revenue', params: { tab: 'connect' } })}
      title={on.length ? on.join(', ') : 'Which visit brought each sale'}
      className={ROW}
    >
      <span className={MARK}>
        <Icon name="card" size={24} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[16px] font-medium">Payments</span>
      <span className={`flex shrink-0 items-center gap-2 transition-opacity duration-200 ${known ? '' : 'opacity-0'}`}>
        {(on.length ? on.slice(0, 4) : ['Stripe', 'Razorpay', 'Shopify']).map((name) => (
          <BrandIcon key={name} name={name} size={name === 'WooCommerce' ? 26 : 20} />
        ))}
      </span>
      {known && can && !on.length ? (
        <span className={GO}>Connect</span>
      ) : (
        <Icon name="chevronRight" size={18} className="shrink-0 text-muted" />
      )}
    </button>
  );
}

/** The owner's own events, the ones worth money first and already ticked. A tap is all it takes. */
function PickSome({
  c,
  can,
  busy,
  onChoose,
  onRemove,
}: {
  c: Connection;
  can: boolean;
  busy: boolean;
  onChoose: (picked: string[]) => void;
  onRemove: () => void;
}) {
  const [on, setOn] = useState<Set<string>>(() => new Set(c.choices.filter((x) => x.on).map((x) => x.id)));
  const [all, setAll] = useState(false);
  const shown = all ? c.choices : c.choices.slice(0, 12);
  const full = on.size >= MOST_EVENTS;
  return (
    <section className="card p-5 sm:p-6">
      <div className="flex items-center gap-4">
        <Logo id={c.id} size={30} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[20px] font-semibold tracking-[-0.012em]">{c.name}</span>
          {c.property && <span className="block truncate text-[15px] text-muted">{c.property}</span>}
        </span>
      </div>
      <div className="mt-4 text-[16px] text-ink-2">
        {c.choices.length
          ? 'Which ones matter to you?'
          : 'This project has no events of its own yet. Send one from your site, then connect again.'}
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Events to bring here">
        {shown.map((x) => {
          const picked = on.has(x.id);
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={picked}
              disabled={!can || busy || (full && !picked)}
              onClick={() =>
                setOn((s) => {
                  const next = new Set(s);
                  if (!next.delete(x.id)) next.add(x.id);
                  return next;
                })
              }
              className={`press inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 text-left text-[16px] font-medium transition-colors duration-150 disabled:opacity-45 ${picked ? 'bg-s1 text-on-s1' : 'bg-hover text-ink-2 hover:text-ink'}`}
            >
              {picked && <Icon name="check" size={15} className="shrink-0" />}
              <span className="truncate">{x.name}</span>
            </button>
          );
        })}
        {!all && c.choices.length > shown.length && (
          <button type="button" onClick={() => setAll(true)} className={QUIET}>
            {c.choices.length - shown.length} more
          </button>
        )}
      </div>
      {can && (
        <div className="mt-5 flex items-center justify-between gap-2">
          <button type="button" onClick={onRemove} className={QUIET}>
            Cancel
          </button>
          {c.choices.length > 0 && (
            <button
              type="button"
              disabled={busy || on.size === 0}
              onClick={() => onChoose([...on])}
              className="press inline-flex h-11 items-center rounded-xl bg-s1 px-5 text-[16px] font-semibold text-on-s1 disabled:opacity-40"
            >
              {busy ? <Spinner /> : `Bring ${on.size === 1 ? 'this one' : `these ${on.size || ''}`}`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** As many as the server takes from one PostHog project (connect/posthog.ts). */
const MOST_EVENTS = 10;

/** Copy one line for a form on another site. */
function CopyLine({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(
          () => (setDone(true), setTimeout(() => setDone(false), 1600)),
          () => toast("Couldn't copy. Select it and copy it yourself.", 'bad'),
        )
      }
      className="press flex w-full items-center gap-3 rounded-xl bg-hover px-3.5 py-2.5 text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] text-muted">{label}</span>
        <span className="block truncate font-mono text-[15px]">{value}</span>
      </span>
      <Icon name={done ? 'check' : 'copy'} size={17} className="shrink-0 text-muted" />
    </button>
  );
}

interface AppsHere {
  github: boolean;
  supabase: boolean;
  supabaseBack: string;
}

function MakeOurApps({ onDone }: { onDone: () => void }) {
  const q = useData<AppsHere>('/api/owner/apps');
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const d = q.data;
  if (!d || (d.github && d.supabase)) return null;
  const save = async () => {
    setBusy(true);
    try {
      await send('PUT', '/api/owner/apps/supabase', { id: id.trim(), secret: secret.trim() });
      toast('Saved. Now press Connect on Supabase.');
      setSecret('');
      q.reload();
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  const field = 'h-12 w-full min-w-0 rounded-xl bg-hover px-4 text-[17px] outline-none';
  return (
    <section className="card rise p-4 sm:p-6">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Only you see this. Once each, and free."
        className="press flex min-h-9 w-full items-center gap-3 text-left"
      >
        <h2 className="card-h flex-1">Switch on for everyone</h2>
        {!d.github && <Logo id="github" size={22} />}
        {!d.supabase && <Logo id="supabase" size={22} />}
        <Icon
          name="chevronDown"
          size={18}
          className={`shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div className="fade-in mt-5 grid grid-cols-1 gap-8 lg:grid-cols-2">
          {!d.github && (
            // A plain form, because it leaves for GitHub. The server refuses to make the app under a person's
            // name.
            <form action="/api/auth/apps/github/make" method="get" className="space-y-2.5">
              <div className="flex items-center gap-3 text-[17px] font-semibold">
                <Logo id="github" size={24} /> GitHub
              </div>
              <p className="pb-1 text-[16px] leading-snug text-ink-2">
                Everyone who connects sees who made the app, so it's made in the company's account. None yet?{' '}
                <a
                  href="https://github.com/account/organizations/new?plan=free"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline underline-offset-4"
                >
                  Make one, free
                </a>
                .
              </p>
              <label className="block space-y-1.5 text-[15px] text-muted">
                <span className="block">Company account on GitHub</span>
                <input
                  name="company"
                  defaultValue="ranktape"
                  required
                  maxLength={39}
                  pattern="[A-Za-z0-9]+(-[A-Za-z0-9]+)*"
                  title="Letters, numbers and single dashes"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className={`${field} text-ink`}
                />
              </label>
              <button
                type="submit"
                className="press inline-flex h-12 items-center rounded-xl bg-s1 px-5 text-[17px] font-semibold text-on-s1"
              >
                Make the GitHub app
              </button>
            </form>
          )}
          {!d.supabase && (
            <form
              className="space-y-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (id.trim() && secret.trim() && !busy) void save();
              }}
            >
              <div className="flex items-center gap-3 text-[17px] font-semibold">
                <Logo id="supabase" size={24} /> Supabase
              </div>
              <p className="pb-1 text-[16px] leading-snug text-ink-2">
                <a
                  href="https://supabase.com/dashboard/org/_/apps"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline underline-offset-4"
                >
                  Open OAuth Apps
                </a>
                , press Add application, and copy these two in. Tick Read for Projects, Auth and Database, nothing else.
              </p>
              <CopyLine label="Website" value={window.location.origin} />
              <CopyLine label="Authorization callback" value={d.supabaseBack} />
              <input
                value={id}
                onChange={(e) => setId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                aria-label="Client ID"
                placeholder="Client ID"
                className={field}
              />
              <div className="flex gap-2">
                <input
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Client secret"
                  placeholder="Client secret"
                  className={field}
                />
                <button
                  type="submit"
                  disabled={busy || !id.trim() || !secret.trim()}
                  className="press inline-flex h-12 shrink-0 items-center rounded-xl bg-s1 px-5 text-[17px] font-semibold text-on-s1 disabled:opacity-40"
                >
                  {busy ? <Spinner /> : 'Save'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

/** `first`: the very first screen in Grow, where only what can be connected now has a place. */
export function ConnectTab({ onData, first = false }: { onData?: (d: ConnectData) => void; first?: boolean }) {
  const { base, isAdmin, isOwner, isDemo, me, route } = useApp();
  const q = useData<ConnectData>(`${base}/connect`);
  const olds = useData<{ old: OldLine[] }>(`${base}/old?period=12m`);
  const [dropping, setDropping] = useState<OldLine | null>(null);
  const [fresh, setFresh] = useState<ConnectData | null>(null);
  const d = fresh ?? q.data;
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, { done: number; of: number }>>({});
  const [removing, setRemoving] = useState<Connection | null>(null);
  const both = () => {
    q.reload();
    olds.reload();
  };
  const reload = useRef(both);
  reload.current = both;
  const can = isAdmin && !isDemo;

  useEffect(() => {
    if (q.data) setFresh(null);
  }, [q.data]);
  useEffect(() => {
    if (d) onData?.(d);
  }, [d, onData]);

  // The numbers change as they arrive, without anyone pressing anything.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useLiveEvent<{ type: string; id?: string; done?: number; of?: number }>(base, 'grow', (m) => {
    if (m.type !== 'connect') return;
    if (m.id && m.of) setProgress((p) => ({ ...p, [m.id!]: { done: m.done ?? 0, of: m.of! } }));
    clearTimeout(soon.current);
    soon.current = setTimeout(() => reload.current(), 400);
  });
  const reading = Boolean(d?.platforms.some((p) => p.state === 'reading'));
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => reload.current(), 5000);
    return () => clearInterval(t);
  }, [reading]);

  // Back from signing in: the platform may take a moment to say it's done.
  const back = route.params.connected;
  useEffect(() => {
    if (!back) return;
    let alive = true;
    void (async () => {
      setBusy(back);
      let connected = false;
      for (let i = 0; i < 6 && alive && !connected; i++) {
        if (i) await new Promise((r) => setTimeout(r, 2000));
        const r = await send<ConnectData & { connected: boolean }>('POST', `${base}/connect/${back}/check`).catch(
          () => null,
        );
        if (r?.connected) {
          connected = true;
          setFresh(r);
        }
      }
      if (!alive) return;
      setBusy(null);
      if (!connected) toast("It didn't connect. Try again.", 'bad');
      navigate({ view: 'grow', params: { tab: 'connect' } });
    })();
    return () => {
      alive = false;
    };
  }, [back, base]);

  const act = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    try {
      await work();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
    setBusy(null);
  };
  const [telling, setTelling] = useState<string | null>(null);
  const warns = (c: Connection) =>
    Boolean(me?.features.googleChecking) && !d?.composio && (c.id === 'gsc' || c.id === 'ga4');
  const connect = (c: Connection) =>
    act(c.id, async () => {
      const r = await send<{ url: string }>('POST', `${base}/connect/${c.id}`);
      if (warns(c) && r.url.startsWith('/api/') && !told()) setTelling(r.url);
      else window.location.assign(r.url);
    });

  if (!d)
    return (
      <div className="grid h-60 place-items-center text-muted">
        {q.error ? <span className="text-[17px]">{q.error}</span> : <Spinner />}
      </div>
    );

  // A question comes first, and gets the width its answers need.
  const asking = d.platforms.filter((p) => p.state === 'choose');
  const made = d.platforms.filter((p) => p.state !== 'ready' && p.state !== 'off' && p.state !== 'choose');
  // Without Composio, Google is asked once, in Get found above: a second button for the same yes would only
  // confuse.
  const ready = d.platforms.filter((p) => p.state === 'ready' && (d.composio || p.own));
  const open = ready;
  // Before the switch, the platforms it turns on are shown in it, not under Soon.
  const waiting = !d.composio && me?.owner ? d.platforms.filter((p) => p.state === 'off' && p.ready && !p.own) : [];
  // Nor are the two whose app the server's owner still has to make: they stand in the box above
  // (MakeOurApps).
  const toMake = (p: Connection) => Boolean(me?.owner) && !isDemo && (p.id === 'github' || p.id === 'supabase');
  // PostHog connects today with its key (Settings, Other tools), so it isn't one for later.
  const later = first
    ? []
    : d.platforms.filter((p) => p.state === 'off' && p.id !== 'posthog' && !waiting.includes(p) && !toMake(p));
  const lines = olds.data?.old ?? [];
  const brought = lines.filter((l) => oldTool(l.id));
  // A key and an admin can't bring a file, so they are shown no door they can't open.
  const mayBring = isOwner && !isDemo;
  const choose = (c: Connection, picked: string[]) =>
    void act(c.id, async () => {
      setFresh(
        await send<ConnectData>(
          'POST',
          `${base}/connect/${c.id}/property`,
          c.pick === 'some' ? { properties: picked } : { property: picked[0] },
        ),
      );
    });
  // The first thing anyone asks before signing in somewhere: who sees this? And said before they meet it:
  // where Composio carries the numbers, the platform's own page names it.
  const carried = open.some((p) => !p.own);
  const safe = `Only your team sees your connections. ${carried ? 'The sign-in page will name Composio: it carries your numbers here. Your password never leaves that page.' : 'Your password never comes to us.'}`;
  const has = made.length + brought.length > 0;
  const mine = has && (
    <section className="card rise min-w-0 p-4 sm:p-6" aria-label="Connected">
      <h2 className="card-h flex h-9 items-center">Connected</h2>
      <ul>
        {made.map((c) => (
          <Made
            key={c.id}
            c={c}
            old={c.id === 'ga4' ? lines.find((l) => l.id === 'ga4') : undefined}
            can={can}
            progress={progress[c.id]}
            onConnect={() => void connect(c)}
            onRead={() =>
              void act(c.id, async () => {
                setFresh(await send<ConnectData>('POST', `${base}/connect/${c.id}/read`));
              })
            }
            onRemove={() => setRemoving(c)}
          />
        ))}
        {brought.map((l) => (
          <Brought key={l.id} line={l} can={mayBring} onRemove={() => setDropping(l)} />
        ))}
      </ul>
    </section>
  );
  const add = (
    <section className="card rise min-w-0 p-4 sm:p-6" style={{ '--i': 1 } as CSSProperties} aria-label="Connect">
      <header className="flex h-9 items-center gap-1">
        <h2 className="card-h">Add</h2>
        <InfoTip>{safe}</InfoTip>
      </header>
      <div>
        {open.map((c) => (
          <Ready key={c.id} c={c} can={can} warns={warns(c)} busy={busy === c.id} onConnect={() => void connect(c)} />
        ))}
        <MoneyRow can={can} />
        {mayBring && <OldDoor line />}
      </div>
      {carried && <p className="mt-2 px-1.5 text-[15px] leading-snug text-muted sm:px-2.5">{safe}</p>}
      {later.length > 0 && (
        <div className="mt-3 flex items-center gap-4 border-t border-[var(--border)] px-1.5 pt-4 sm:px-2.5">
          <span className="shrink-0 text-[15px] text-muted">Soon</span>
          <ul className="no-scrollbar flex min-w-0 gap-4 overflow-x-auto sm:flex-wrap">
            {later.map((c) => (
              <li key={c.id} title={c.name} aria-label={c.name} className="shrink-0 opacity-60 grayscale">
                <Logo id={c.id} size={20} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
  const apps = (
    <>
      {waiting.length > 0 && <SwitchOn ready={waiting} onDone={() => reload.current()} />}
      {asking.map((c) =>
        c.pick === 'some' ? (
          <PickSome
            key={c.id}
            c={c}
            can={can}
            busy={busy === c.id}
            onChoose={(picked) => choose(c, picked)}
            onRemove={() => setRemoving(c)}
          />
        ) : (
          <Choose
            key={c.id}
            c={c}
            can={can}
            busy={busy === c.id}
            onConnect={() => void connect(c)}
            onChoose={(picked) => choose(c, picked)}
          />
        ),
      )}
      <div className={mine ? 'grid grid-cols-1 items-start gap-4 lg:grid-cols-2' : ''}>
        {mine}
        {add}
      </div>
      {me?.owner && !isDemo && <MakeOurApps onDone={() => reload.current()} />}
    </>
  );

  return (
    <div className="space-y-4">
      <Panes
        id="connect"
        panes={
          asking.length
            ? [
                { key: 'apps', label: 'Apps', icon: 'grid', body: apps },
                { key: 'found', label: 'Google & Bing', icon: 'search', body: <FoundTrack /> },
              ]
            : [
                { key: 'found', label: 'Google & Bing', icon: 'search', body: <FoundTrack /> },
                { key: 'apps', label: 'Apps', icon: 'grid', body: apps },
              ]
        }
      />
      <Confirm
        open={Boolean(dropping)}
        onClose={() => setDropping(null)}
        title={`Remove ${dropping?.name ?? ''}?`}
        confirmLabel="Remove"
        onConfirm={async () => {
          if (dropping) await send('DELETE', `${base}/old/${dropping.id}`);
          setDropping(null);
          olds.reload();
        }}
      >
        Its line leaves your chart. Your RankTape numbers stay as they are.
      </Confirm>
      <GoogleSheet open={telling !== null} onClose={() => setTelling(null)} href={telling || undefined} />
      <Confirm
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Disconnect ${removing?.name ?? ''}?`}
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (removing) setFresh(await send<ConnectData>('DELETE', `${base}/connect/${removing.id}`));
          setRemoving(null);
        }}
      >
        {LEAVES[removing?.id ?? ''] ?? 'What it brought here is removed too.'}
      </Confirm>
    </div>
  );
}

/** The very first thing in Grow, once: connect what you have, then see it. */
export function FirstConnect({ onDone }: { onDone: () => void }) {
  const [d, setD] = useState<ConnectData | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  // Nothing can be connected on this server yet, so there's nothing to ask.
  useEffect(() => {
    if (d && !d.on) done.current();
  }, [d]);
  const any = Boolean(d?.platforms.some((p) => p.state === 'live' || p.state === 'reading' || p.state === 'choose'));
  return (
    <div className="rise mx-auto max-w-[1040px] space-y-7 pt-2">
      {d?.on && <h1 className="num text-[34px] leading-[1.1] sm:text-[52px]">Connect your data</h1>}
      <ConnectTab onData={setD} first />
      {d && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onDone}
            className={
              any
                ? 'press inline-flex h-12 items-center gap-2 rounded-xl bg-s1 px-6 text-[17px] font-semibold text-on-s1'
                : QUIET
            }
          >
            {any ? 'Continue' : 'Later'}
          </button>
        </div>
      )}
    </div>
  );
}
