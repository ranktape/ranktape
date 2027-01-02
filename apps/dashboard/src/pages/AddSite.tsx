import { TAG_FILE } from '@ranktape/shared/src/install-guides';
import { useEffect, useRef, useState } from 'react';
import { ApiError, getJSON, send, useData, type Me, type Site } from '../api';
import { useAiSignal, type AiSignal } from '../aiSignal';
import { Logo, Mark, TeamSelect } from '../components/brand';
import { Icon } from '../components/icons';
import { BrandIcon, hasBrand, SiteIcon } from '../components/logos';
import { FirstLook, useLook } from '../components/FirstLook';
import {
  agentLine,
  HelpPanel,
  HelperPicker,
  InstallStatus,
  useHelper,
  useSetup,
  useTestVisit,
} from '../components/setup';
import { helperGuess, nowLine } from '../setupHelp';
import { Button, LiveDot, Select, Spinner, useCopy } from '../components/ui';
import { GoogleMark } from '../components/GoogleMark';
import { ToGoogle } from '../components/ToGoogle';

/**
 * Adding a website. One question at a time, and the screen answers while you type: we look the address up,
 * show you your own site, and work out the small stuff for you.
 *
 * Then we give before we ask: the moment the site is added you watch it being read, and see what Google and
 * ChatGPT see, with how to fix the gaps. Only after that comes the one line to install, and it can wait. What
 * to watch and how you get paid are asked on the dashboard, once there is something to watch: as steps here
 * they stood between a new person and the first true thing we could tell them.
 */

const CURRENCIES = [
  'USD',
  'INR',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'SGD',
  'AED',
  'JPY',
  'BRL',
  'IDR',
  'NGN',
  'ZAR',
  'CHF',
  'SEK',
  'NZD',
  'MXN',
  'PHP',
  'MYR',
  'THB',
];

export function guessCurrency(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (/Calcutta|Kolkata/.test(tz)) return 'INR';
  if (/^Europe\/London/.test(tz)) return 'GBP';
  if (/^Europe\//.test(tz)) return 'EUR';
  if (/^Australia\//.test(tz)) return 'AUD';
  if (/Singapore/.test(tz)) return 'SGD';
  if (/Dubai/.test(tz)) return 'AED';
  if (/Tokyo/.test(tz)) return 'JPY';
  if (/Sao_Paulo/.test(tz)) return 'BRL';
  if (/Toronto|Vancouver/.test(tz)) return 'CAD';
  return 'USD';
}

/** Where this RankTape server lives (in development the dashboard runs on :5173, the server on :3300). */
export function appOrigin(): string {
  return window.location.origin.replace(':5173', ':3300');
}

export function snippetFor(domain: string, attribution: boolean): string {
  return `<script defer src="${appOrigin()}${TAG_FILE}" data-site="${domain}"${attribution ? ' data-attribution="true"' : ''}></script>`;
}

interface Check {
  /** elsewhere, same_inbox: this person's free website looks to be in another account */
  state: 'invalid' | 'not_found' | 'free' | 'yours' | 'taken' | 'proof' | 'tried' | 'elsewhere' | 'same_inbox';
  domain: string;
  reason?: string;
  suggestion?: string;
  siteId?: string;
  online?: boolean;
  title?: string;
  description?: string;
  image?: string;
  platform?: string;
  platformName?: string;
  payments?: string[];
  currency?: string;
  redirectsTo?: string;
  hasTag?: boolean;
  hosting?: string;
  who?: string | null;
}

const signOut = () => void send('POST', '/api/auth/logout').finally(() => (window.location.href = '/'));

/** People paste whole links. Keep the part that matters. */
function tidy(value: string): string {
  const v = value.trim().toLowerCase();
  if (!/[/:@]/.test(v)) return v;
  return v
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^[^/@]*@/, '')
    .replace(/[/?#:].*$/, '');
}

const onlyHere = (v: string) => /^(localhost|127(\.\d+){3}|0\.0\.0\.0)$|\.(local|localhost|test)$/.test(v);

/** Worth asking about yet? Don't nag while someone is still typing "clipfen". */
const ready = (v: string) => /^[^\s.]+(\.[^\s.]+)*\.[^\s.]{2,}$/.test(v);

const STEP_NAMES = ['Website', 'First look', 'Install'];

export function AddSite({
  me,
  onAdded,
  onCancel,
}: {
  me: Me | null;
  onAdded: (s: Site) => void;
  onCancel?: () => void;
}) {
  const [created, setCreated] = useState<Site | null>(null);
  const [step, setStep] = useState(0);
  const [signal, setSignal] = useState<AiSignal | null>(null);

  // The key that leads on stands at the foot of a step; the next one begins at its heading.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);

  // If their AI adds the site while this screen is open, move on with it.
  const list = useData<Site[]>(created ? null : '/api/sites', 4000);
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!list.data) return;
    if (!known.current) {
      known.current = new Set(list.data.map((s) => s.id));
      return;
    }
    const fresh = list.data.find((s) => !known.current!.has(s.id));
    if (fresh) {
      setCreated(fresh);
      setStep(1);
    }
  }, [list.data]);

  // The approval page, open in another tab of this browser, says who's connecting the moment it opens.
  useAiSignal((s) => {
    setSignal(s.type === 'denied' ? null : s);
    if (s.type !== 'approved') return;
    // Approving an existing site of theirs: go straight to it. A new one: the list finds it.
    const mine = list.data?.find((x) => x.id === s.site.id);
    if (mine && known.current?.has(mine.id)) {
      setCreated(mine);
      setStep(1);
    } else list.reload();
  });

  return (
    <div className="flex min-h-screen flex-col">
      <header className="mx-auto grid h-16 w-full sm:h-20 max-w-[1180px] grid-cols-[1fr_auto_1fr] items-center gap-4 px-5 sm:px-8">
        <Logo wakes />
        <ol className="flex items-center gap-1 text-[16px] sm:gap-2" aria-label="Steps">
          {STEP_NAMES.map((name, i) => {
            // Once the site is in, the look and the tag can be opened in any order. Only the address is
            // settled.
            const mayGo = Boolean(created) && i > 0 && i !== step;
            const words = (
              <>
                {i < step && <Icon name="check" size={14} strokeWidth={2.5} />}
                {name}
              </>
            );
            return (
              <li
                key={name}
                aria-current={i === step ? 'step' : undefined}
                className={`${i === step ? 'font-semibold' : mayGo || i < step ? 'text-muted' : 'text-faint'} ${i !== step ? 'max-sm:hidden' : ''}`}
              >
                {mayGo ? (
                  <button
                    type="button"
                    onClick={() => setStep(i)}
                    className="press flex items-center gap-1.5 px-1.5 py-2 hover:text-ink sm:px-2"
                  >
                    {words}
                  </button>
                ) : (
                  <span className="flex items-center gap-1.5 px-1.5 py-2 sm:px-2">{words}</span>
                )}
              </li>
            );
          })}
        </ol>
        <div className="flex justify-end">
          {created ? (
            <button
              type="button"
              onClick={() => onAdded(created)}
              className="press text-[16px] font-medium text-muted hover:text-ink"
            >
              Skip
            </button>
          ) : onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="press text-[16px] font-medium text-muted hover:text-ink"
            >
              Close
            </button>
          ) : (
            <button type="button" onClick={signOut} className="press text-[16px] font-medium text-muted hover:text-ink">
              Log out
            </button>
          )}
        </div>
      </header>
      <main className="mx-auto w-full max-w-[680px] flex-1 px-5 pb-8 pt-6 sm:px-6 sm:pb-20 sm:pt-[6vh]">
        {step === 0 && (
          <WebsiteStep
            me={me}
            signal={signal}
            onDone={(site) => {
              setCreated(site);
              // A copy on your own computer can't be read from here: straight to the tag.
              setStep(site.domain.endsWith('.local') ? 2 : 1);
            }}
            onOpen={(domain) => {
              window.location.href = `/?site=${encodeURIComponent(domain)}`;
            }}
          />
        )}
        {step === 1 && created && <LookStep site={created} onNext={() => setStep(2)} onDone={() => onAdded(created)} />}
        {step === 2 && created && <InstallStep me={me} site={created} onNext={() => onAdded(created)} />}
      </main>
    </div>
  );
}

// or: your AI does it

/**
 * AIs that run commands on your computer. ChatGPT in a browser can't, so it isn't here: it has its own way,
 * next step.
 */
const AI_FACES = ['Claude', 'Cursor', 'VS Code', 'Windsurf'];
const AGENT_LOGO: Record<string, string> = {
  'Claude Code': 'Claude',
  Codex: 'ChatGPT',
  'Gemini CLI': 'Gemini',
  'GitHub Copilot': 'Copilot',
  'VS Code': 'VS Code',
};

/** Any of the AIs that can do this, taking turns. Still for people who'd rather nothing moved. */
function AnyAi({ size }: { size: number }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % AI_FACES.length), 1700);
    return () => clearInterval(t);
  }, []);
  return (
    <span key={AI_FACES[i]} className="ai-face inline-flex">
      <BrandIcon name={AI_FACES[i]!} size={size} />
    </span>
  );
}

/**
 * The other way in: one line for the AI that already works on their website. No instructions, just the
 * connection itself: their AI, the line between, us. It shows who's connecting the moment the approval page
 * opens, and the screen moves on by itself once the site is added.
 */
function AiConnect({ line, signal }: { line: string; signal: AiSignal | null }) {
  const [copied, copy] = useCopy();
  const agent = signal && signal.type !== 'denied' ? signal.agent : null;
  const face = agent ? (AGENT_LOGO[agent] ?? agent) : null;
  const approved = signal?.type === 'approved';
  const who = agent ?? 'Your AI';
  return (
    <section className="card p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="conn-tile h-14 w-14">
          {face && hasBrand(face) ? (
            <span key={face} className="arrive inline-flex">
              <BrandIcon name={face} size={28} />
            </span>
          ) : (
            <AnyAi size={28} />
          )}
        </span>
        <span className={`conn ${approved ? 'is-live' : 'is-waiting'}`} aria-hidden />
        <span className="conn-tile h-14 w-14">
          <Mark size={28} />
        </span>
      </div>
      <button
        type="button"
        onClick={() => copy(line)}
        className="copy-line press mt-5 w-full cursor-copy text-left"
        title="Copy"
      >
        <code className="no-scrollbar min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2 font-mono text-[15px]">
          {line}
        </code>
        <span className="flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[16px] font-medium">
          <Icon name={copied ? 'check' : 'copy'} size={15} />
          {copied ? 'Copied' : 'Copy'}
        </span>
      </button>
      <div className="mt-4 flex items-center justify-center gap-2 text-[16px] text-muted" aria-live="polite">
        {approved ? (
          <span className="arrive grid h-5 w-5 place-items-center rounded-full bg-[var(--neon-2)] text-black">
            <Icon name="check" size={12} strokeWidth={3} />
          </span>
        ) : (
          <LiveDot />
        )}
        <span key={signal?.type ?? 'idle'} className="step-in">
          {approved
            ? `${who} is connected`
            : signal?.type === 'asking'
              ? `${who} is asking to connect`
              : 'Waiting for your AI to run this'}
        </span>
      </div>
      {!signal && (
        <p className="mt-2 text-center text-[15px] text-faint">
          For an AI that runs commands, like Claude Code or Codex. Using ChatGPT or Lovable? Add your website above.
        </p>
      )}
    </section>
  );
}

// 1. the address

function WebsiteStep({
  me,
  signal,
  onDone,
  onOpen,
}: {
  me: Me | null;
  signal: AiSignal | null;
  onDone: (s: Site) => void;
  onOpen: (domain: string) => void;
}) {
  const [value, setValue] = useState('');
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [, setPlans] = useState(false);
  const [more, setMore] = useState(false);
  // Pressed before our look at the address was back: it goes on by itself the moment it is.
  const [eager, setEager] = useState(false);
  // Pressed with half an address: said in words, not by a button that does nothing.
  const [half, setHalf] = useState(false);
  const [ai, setAi] = useState(false);
  const owned = (me?.teams ?? []).filter((t) => t.role === 'owner' || t.role === 'admin');
  const [teamId, setTeamId] = useState(owned[0]?.id ?? '');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [currency, setCurrency] = useState(guessCurrency);
  const chose = useRef(false);
  const seq = useRef(0);
  const domain = tidy(value);

  useEffect(() => {
    const id = ++seq.current;
    setCheck(null);
    setError('');
    setClaiming(false);
    setPlans(false);
    setEager(false);
    setHalf(false);
    if (!ready(domain) || onlyHere(domain)) {
      setChecking(false);
      return;
    }
    setChecking(true);
    const t = setTimeout(() => {
      getJSON<Check>(`/api/sites/check?domain=${encodeURIComponent(domain)}`)
        .then((r) => {
          if (id !== seq.current) return;
          setCheck(r);
          setChecking(false);
          if (r.currency && !chose.current && CURRENCIES.includes(r.currency)) setCurrency(r.currency);
        })
        .catch((e: Error) => {
          if (id !== seq.current) return;
          setChecking(false);
          setError(e.message);
        });
    }, 420);
    return () => clearTimeout(t);
  }, [domain]);

  const add = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await send<{ site: Site }>('POST', '/api/sites', {
        domain: check?.domain ?? domain,
        timezone: tz,
        currency,
        teamId: teamId || undefined,
      });
      onDone(r.site);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (check && (code === 'taken' || code === 'proof' || code === 'elsewhere' || code === 'same_inbox'))
        setCheck({ ...check, state: code });
      else setError((e as Error).message);
    }
    setBusy(false);
  };

  const state = check?.state;
  const away = state === 'elsewhere' || state === 'same_inbox';
  const showIcon = check && state !== 'invalid' && state !== 'not_found';
  const go = () => {
    if (!ready(domain)) setHalf(true);
    else if (checking) setEager(true);
    else if (state === 'free') void add();
    else if (state === 'yours') onOpen(check!.domain);
    else if (state === 'taken' || state === 'proof') setClaiming(true);
    else if (state === 'tried' || away) setPlans(true);
  };
  const latestGo = useRef(go);
  latestGo.current = go;
  useEffect(() => {
    if (!check || !eager) return;
    setEager(false);
    latestGo.current();
  }, [check, eager]);

  return (
    <div>
      <h1 className="text-center font-display text-[34px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[52px]">
        What's your website?
      </h1>
      <p className="mx-auto mt-4 max-w-[520px] text-center text-[17px] text-muted [text-wrap:balance]">
        We read it the way Google and ChatGPT do. Nothing to install yet.
      </p>
      <form
        className="mt-8"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <label className="flex h-[76px] items-center gap-3 rounded-[20px] bg-surface pl-4 pr-3 transition-shadow focus-within:shadow-[0_0_0_2px_var(--ink)] sm:h-[88px] sm:gap-4 sm:pl-6 sm:pr-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center text-faint">
            {showIcon ? (
              <span key={check.domain} className="arrive inline-flex">
                <SiteIcon domain={check.domain} size={34} />
              </span>
            ) : (
              <Icon name="globe" size={28} />
            )}
          </span>
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(/[/:@]/.test(e.target.value) ? tidy(e.target.value) : e.target.value)}
            onPaste={(e) => {
              e.preventDefault();
              setValue(tidy(e.clipboardData.getData('text')).replace(/^www\./, ''));
            }}
            onBlur={() => setValue((v) => tidy(v).replace(/^www\./, ''))}
            placeholder="yourwebsite.com"
            aria-label="Website address"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            enterKeyHint="go"
            maxLength={253}
            className="big-input min-w-0 flex-1 text-[22px] sm:text-[30px]"
          />
          {(!state || state === 'free' || state === 'yours') && (
            <button
              type="submit"
              disabled={!domain || onlyHere(domain) || busy || eager}
              className="press grid h-[52px] w-[52px] shrink-0 place-items-center rounded-[14px] bg-s1 text-[17px] font-medium text-on-s1 transition-opacity disabled:opacity-25 sm:h-14 sm:w-[104px]"
            >
              {busy || eager ? (
                <Spinner size={20} />
              ) : (
                <>
                  <span className="max-sm:sr-only">{state === 'yours' ? 'Open it' : 'Read it'}</span>
                  <Icon name="arrowRight" size={22} strokeWidth={2.25} className="sm:hidden" />
                </>
              )}
            </button>
          )}
        </label>
      </form>

      <div className="mt-4 min-h-[60px]">
        {!domain && me?.features?.google && <FromGoogle timezone={tz} checking={me?.features?.googleChecking} />}
        {onlyHere(domain) && <Line>That address only works on your own computer. Type the one your visitors use.</Line>}
        {half && <Line>Type the whole address, like yourwebsite.com.</Line>}
        {state === 'invalid' && <Line>{check!.reason ?? "That doesn't look like a website address."}</Line>}

        {state === 'not_found' && (
          <div className="step-in flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[16px]">
            {check!.suggestion ? (
              <>
                <span className="text-muted">Did you mean</span>
                <button
                  type="button"
                  onClick={() => setValue(check!.suggestion!)}
                  className="press -ml-3 font-semibold"
                >
                  {check!.suggestion}?
                </button>
              </>
            ) : (
              <span className="text-muted">We can't find {check!.domain} online.</span>
            )}
            <button
              type="button"
              onClick={() => void add()}
              className="press font-medium text-muted underline underline-offset-4 hover:text-ink"
            >
              {busy ? 'Adding…' : 'Add it anyway'}
            </button>
          </div>
        )}

        {state === 'yours' && <Line>This one is already in your account.</Line>}

        {state === 'taken' && !claiming && (
          <div className="step-in mb-5 mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[16px]">
            <span className="text-muted">Someone already added this website.</span>
            <button type="button" onClick={() => setClaiming(true)} className="press font-semibold">
              It's mine
            </button>
          </div>
        )}

        {state === 'proof' && !claiming && (
          <div className="step-in mb-5 mt-4">
            <Button
              variant="primary"
              onClick={() => setClaiming(true)}
              className="!h-14 w-full !rounded-[16px] !text-[17px]"
            >
              Prove it's yours
            </Button>
          </div>
        )}

        {claiming && check && (
          <Claim domain={check.domain} teamId={teamId} timezone={tz} currency={currency} onDone={onDone} />
        )}

        {error && (
          <div className="mt-3">
            <Line bad>{error}</Line>
          </div>
        )}

        {check &&
          (state === 'free' ||
            state === 'proof' ||
            state === 'taken' ||
            ((state === 'tried' || away) && (check.title || check.image))) && <Preview check={check} />}

        {state === 'free' && (
          <div className="step-in">
            <div className="mt-3 flex items-center justify-center gap-2 text-[16px] text-muted">
              {more ? (
                <div className="flex w-full flex-wrap items-center justify-center gap-2">
                  <Select
                    aria-label="Currency"
                    value={currency}
                    onChange={(e) => {
                      chose.current = true;
                      setCurrency(e.target.value);
                    }}
                    className="!w-auto"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Select>
                  <TeamSelect me={me} value={teamId} onChange={setTeamId} />
                </div>
              ) : (
                <button type="button" onClick={() => setMore(true)} className="press hover:text-ink">
                  {tz.replace(/_/g, ' ')} · {currency}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {ai || signal ? (
        <div className="step-in mt-6">
          <AiConnect
            line={agentLine(
              me?.features,
              check && (state === 'free' || state === 'yours') ? `setup ${check.domain}` : 'setup',
            )}
            signal={signal}
          />
        </div>
      ) : (
        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={() => setAi(true)}
            className="press inline-flex h-11 items-center gap-2.5 px-3 text-[16px] font-medium text-muted hover:text-ink"
          >
            <BrandIcon name="Claude" size={18} />
            Or let Claude Code or Codex set it up
          </button>
        </div>
      )}
    </div>
  );
}

/** Every site in the person's Search Console, added and connected in one Google consent (server gsc/bring.ts). */
function FromGoogle({ timezone, checking }: { timezone: string; checking?: boolean }) {
  return (
    <div className="step-in">
      <ToGoogle
        checking={checking}
        wide
        href={`/api/auth/google/more?with=sites&tz=${encodeURIComponent(timezone)}`}
        className="press inline-flex h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl bg-surface text-[17px] font-medium"
      >
        <GoogleMark />
        Bring my sites from Google
      </ToGoogle>
      <p className="mt-2 text-center text-[15px] text-muted">
        Your sites from Search Console, with 90 days of searches.
      </p>
    </div>
  );
}

function Line({ children, bad }: { children: React.ReactNode; bad?: boolean }) {
  return <p className={`step-in text-center text-[16px] ${bad ? 'text-down-bad' : 'text-muted'}`}>{children}</p>;
}

/** Hosts by the name their logo goes by. */
const HOST_LOGO: Record<string, string> = { 'GitHub Pages': 'GitHub' };

/**
 * Your own site, looking back at you: its share picture whole (never cropped to fit), its name, and what we
 * could tell from one look at it: where it's hosted, what it's built with, how it takes payments, and whether
 * our tag is already there.
 */
function Preview({ check }: { check: Check }) {
  const [broken, setBroken] = useState(false);
  // Share pictures are made 1.91 to 1. Others (a square logo) are shown whole on the paper, never cut.
  const [wide, setWide] = useState<boolean | null>(null);
  const found = [
    check.hosting ? (HOST_LOGO[check.hosting] ?? check.hosting) : undefined,
    check.platformName,
    ...(check.payments ?? []).map(paymentName),
  ].filter((n, i, all): n is string => Boolean(n) && hasBrand(n!) && all.indexOf(n) === i);
  const named = [check.hosting, check.platformName].filter(Boolean).join(' · ');
  const picture = check.image && !broken;
  return (
    <div className="card step-in overflow-hidden">
      {picture && (
        <div
          className={`relative w-full overflow-hidden bg-[var(--sunken)] ${wide === false ? 'grid place-items-center p-8' : ''}`}
          style={{ aspectRatio: '1.91' }}
        >
          <img
            src={check.image}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
            onLoad={(e) => {
              const r = e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight);
              setWide(r > 1.5 && r < 2.4);
            }}
            className={`transition-opacity duration-500 ${wide === null ? 'opacity-0' : 'opacity-100'} ${wide === false ? 'max-h-full max-w-full object-contain' : 'absolute inset-0 h-full w-full object-cover'}`}
          />
        </div>
      )}
      <div className="flex items-start gap-4 p-5">
        {!picture && (
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[12px] bg-[var(--sunken)]">
            <SiteIcon domain={check.domain} size={28} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold tracking-[-0.01em]">{check.title || check.domain}</div>
          {check.description && (
            <p className="mt-1 line-clamp-2 text-[16px] leading-snug text-muted">{check.description}</p>
          )}
          {(found.length > 0 || check.hasTag) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              {found.map((n) => (
                <span key={n} title={n} className="inline-flex">
                  <BrandIcon name={n} size={20} />
                </span>
              ))}
              {named && <span className="text-[15px] text-muted">{named}</span>}
              {check.hasTag && (
                <span className="inline-flex items-center gap-1.5 text-[15px] text-muted">
                  <Mark size={16} />
                  Already has RankTape
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const PAYMENT_NAMES: Record<string, string> = {
  stripe: 'Stripe',
  razorpay: 'Razorpay',
  lemonsqueezy: 'Lemon Squeezy',
  paddle: 'Paddle',
  polar: 'Polar',
  dodo: 'Dodo Payments',
  cashfree: 'Cashfree',
  shopify: 'Shopify',
  woocommerce: 'WooCommerce',
};
const paymentName = (id: string) => PAYMENT_NAMES[id] ?? id;

/** A website that's already taken, or famous: whoever controls its DNS can have it. Nobody else can. */
function Claim({
  domain,
  teamId,
  timezone,
  currency,
  onDone,
}: {
  domain: string;
  teamId: string;
  timezone: string;
  currency: string;
  onDone: (s: Site) => void;
}) {
  const [record, setRecord] = useState<{ type: string; name: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    void send<{ record: { type: string; name: string; value: string } }>('POST', '/api/sites/claim', {
      domain,
      teamId: teamId || undefined,
    })
      .then((r) => setRecord(r.record))
      .catch((e: Error) => setNote(e.message));
  }, [domain, teamId]);
  const verify = async () => {
    setBusy(true);
    setNote('');
    try {
      const r = await send<{ site: Site }>('POST', '/api/sites/claim/verify', {
        domain,
        teamId: teamId || undefined,
        timezone,
        currency,
      });
      onDone(r.site);
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="card step-in mt-4 p-6">
      <h2 className="text-[20px] font-semibold tracking-[-0.015em]">Add this record to your domain</h2>
      {record ? (
        <>
          <div className="mt-4 space-y-2">
            <RecordRow label="Type" value={record.type} />
            <RecordRow label="Name" value={record.name} />
            <RecordRow label="Value" value={record.value} />
          </div>
          <Button variant="primary" loading={busy} onClick={() => void verify()} className="mt-4 !h-12 w-full">
            I've added it
          </Button>
        </>
      ) : !note ? (
        <div className="mt-4 text-muted">
          <Spinner />
        </div>
      ) : null}
      {note && <p className="mt-3 text-center text-[16px] text-muted">{note}</p>}
    </div>
  );
}

function RecordRow({ label, value }: { label: string; value: string }) {
  const [copied, copy] = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(value)}
      className="press flex w-full items-center gap-3 rounded-xl bg-[var(--sunken)] px-4 py-3 text-left"
      title="Copy"
    >
      <span className="w-12 shrink-0 text-[15px] text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-all font-mono text-[15px]">{value}</span>
      <Icon name={copied ? 'check' : 'copy'} size={15} className="shrink-0 text-muted" />
    </button>
  );
}

// 2. the first look

function LookStep({ site, onNext, onDone }: { site: Site; onNext: () => void; onDone: () => void }) {
  const base = `/api/sites/${site.id}`;
  const { look, now, reload } = useLook(base);
  const [over, setOver] = useState(false);
  const shut = Boolean(over && look?.unreachable);
  const title = shut
    ? `We couldn't open ${site.domain}`
    : over
      ? 'What Google and ChatGPT see'
      : `Reading ${site.domain}`;
  const line = shut
    ? 'Is it online yet? Set up the rest now, and read it again later.'
    : !over && 'The way Google and ChatGPT read it.';
  return (
    <div>
      <div key={title} className="step-in text-center" aria-live="polite">
        <h1 className="font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] [overflow-wrap:anywhere] [text-wrap:balance] sm:text-[44px]">
          {title}
        </h1>
        {line && <p className="mx-auto mt-3 max-w-[520px] text-[17px] text-muted">{line}</p>}
      </div>
      <div className="mt-6 sm:mt-8">
        <FirstLook base={base} domain={site.domain} look={look} now={now} onAsk={reload} onOver={setOver} />
      </div>
      <div className={`next-key ${over ? 'step-in' : 'invisible'}`}>
        <Button
          variant="primary"
          onClick={onNext}
          className="!h-14 w-full !rounded-[16px] !text-[17px] sm:!w-auto sm:!min-w-[320px]"
        >
          Now count your visitors
        </Button>
        <button
          type="button"
          onClick={onDone}
          className="press h-11 px-4 text-[16px] font-medium text-muted hover:text-ink max-sm:hidden"
        >
          Show me the dashboard
        </button>
      </div>
    </div>
  );
}

// 3. the tag

function InstallStep({ me, site, onNext }: { me: Me | null; site: Site; onNext: () => void }) {
  const setup = useSetup(`/api/sites/${site.id}`);
  const s = setup.status;
  const test = useTestVisit(setup);
  const [signal, setSignal] = useState<AiSignal | null>(null);
  useAiSignal((x) => setSignal(x.type === 'denied' ? null : x));
  const broken = Boolean(s?.tracking.broken);
  const receiving = test.arrived || Boolean(s?.tracking.receiving || s?.tracking.ever);
  const blocked = Boolean(s?.server_is_public && s.page?.blocked_by_security_header);
  // Once the tag is on the page, the first visit is only a matter of time: moving on is fine.
  const onSite = receiving || Boolean(s?.page?.has_tag);
  const platform = s?.page?.platform ?? null;
  const working = s?.agents?.find((a) => a.via === 'cli' && Date.now() - a.at < 15 * 60_000)?.name ?? null;
  const [helper, setHelper] = useHelper(
    site.id,
    helperGuess({ platform, agent: signal && signal.type !== 'denied' ? signal.agent : null, agents: s?.agents }),
  );
  const app = me?.features?.appUrl ?? appOrigin();
  const say = nowLine({
    domain: site.domain,
    loaded: Boolean(s),
    receiving,
    broken,
    blocked,
    onSite,
    local: Boolean(s && !s.server_is_public),
    agent: signal?.type === 'asking' ? (signal.agent ?? 'Your AI') : working,
    asking: signal?.type === 'asking',
    deploy: Boolean(s?.todo?.some((t) => t.key === 'deploy')),
    helper,
    test: test.state,
    platform,
  });
  // Nothing is there yet: the question comes first, and "is it working?" waits under it until there is
  // something to check.
  const begin = !onSite && !broken && !blocked && test.state === 'idle';
  return (
    <div>
      <h1 className="text-center font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] [text-wrap:balance] sm:text-[44px]">
        One line, and you see every visitor
      </h1>
      <p
        key={say}
        className="step-in mx-auto mt-4 max-w-[520px] text-center text-[17px] text-muted"
        aria-live="polite"
        data-now
      >
        {say}
      </p>
      <div className="mt-8 flex flex-col gap-3">
        <div className={begin ? 'order-2' : ''}>
          <InstallStatus setup={setup} domain={site.domain} test={test} />
        </div>
        {!receiving && (
          <section className="card p-6 sm:p-7" aria-label="Who helps you">
            <HelperPicker value={helper} onChange={setHelper} />
            {helper && (
              <div key={helper} className="step-in mt-6 border-t border-line pt-6">
                <HelpPanel
                  helper={helper}
                  status={s}
                  mcpUrl={`${app}/mcp`}
                  fallback={snippetFor(site.domain, false)}
                  ctx={{
                    domain: site.domain,
                    tag: s?.tag ?? snippetFor(site.domain, false),
                    line: agentLine(me?.features, `setup ${site.domain}`),
                    statusLine: agentLine(me?.features, `status ${site.domain} --wait 90`),
                    platform,
                    app,
                  }}
                />
              </div>
            )}
          </section>
        )}
      </div>
      <div className="mt-6 flex justify-center">
        {onSite ? (
          <Button variant="primary" onClick={onNext} className="!h-14 !min-w-[240px] !rounded-[16px] !text-[17px]">
            Continue
          </Button>
        ) : (
          <button
            type="button"
            onClick={onNext}
            className="press h-11 px-4 text-[16px] font-medium text-muted hover:text-ink"
          >
            Do this later
          </button>
        )}
      </div>
    </div>
  );
}
