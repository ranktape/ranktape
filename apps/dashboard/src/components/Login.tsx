import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { ApiError, getJSON, send, type Me } from '../api';
import { inboxOf } from '../inbox';
import {
  addPasskey,
  canOffer,
  mustChoose,
  notNow,
  stopAsking,
  usedPasskey,
  withPasskey,
  type CameIn,
  type CodeAnswer,
} from '../signin';
import { Dawn } from '../door/Dawn';
import { siteOf, tell } from '../door/tell';
import { GoogleMark } from './GoogleMark';
import { ToGoogle } from './ToGoogle';
import { Logo } from './brand';
import { Icon } from './icons';
import { PasswordSquares, SixNumbers, type CodeState } from './SixNumbers';
import { Button, Input, Spinner } from './ui';
import { PASSWORD_LEAST } from './WaysIn';

const BIG = 'door-big !h-[58px] w-full !text-[17px] !font-semibold';
const CAME_BACK: Record<string, string> = {
  expired: 'That link has run out, or was used already. Type your email for a new one.',
  closed: 'Sign-ups are closed right now.',
  failed: "Google didn't let us in. Try again, or use your email.",
  cancelled: 'Google was closed before it finished. Try again, or use your email.',
  unverified: "Google hasn't confirmed that address. Use your email instead.",
  paused: 'This account is paused. Ask whoever runs this server.',
};

/** A phone's keyboard would cover half of the page before it was seen: there the field waits to be touched. */
const byMouse = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

/**
 * One quiet place: the form in the sky, the mountain under it (door/Dawn.tsx). `kind`: somebody back, or
 * somebody new.
 */
function Shell({ kind = 'back', children }: { kind?: 'back' | 'new'; children: ReactNode }) {
  return (
    <div className="door">
      <header>
        <a href="https://ranktape.com/" aria-label="RankTape" className="press -m-2 inline-block p-2">
          <Logo />
        </a>
      </header>
      <main>{children}</main>
      <Dawn key={kind} kind={kind} />
      <AboutLinks className="door-about justify-center" />
    </div>
  );
}

/** What this moment asks, and one line under it. Read out when it changes. */
function Say({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div key={title} className="step-in" aria-live="polite">
      <h1 className="door-says">{title}</h1>
      {children && (
        <p className="mt-4 text-[18px] leading-[1.42] [overflow-wrap:anywhere] [text-wrap:balance]">{children}</p>
      )}
    </div>
  );
}

const Wrong = ({ children }: { children?: ReactNode }) => (
  <p role="status" className={`text-[16px] text-[var(--critical)] ${children ? 'step-in mt-3' : ''}`}>
    {children}
  </p>
);

const Quiet = ({ onClick, children, disabled }: { onClick: () => void; children: ReactNode; disabled?: boolean }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className="press inline-flex min-h-11 items-center px-2 text-[16px] font-medium text-muted hover:text-ink disabled:text-faint"
  >
    {children}
  </button>
);

/**
 * Where the mail is, as our mail service tells it. Waiting is only hard when nothing is said, and "check your
 * inbox" is a lie to someone whose address has a typo.
 */
function useFate(email: string, on: boolean, again: number): { says: string; bad?: boolean } | null {
  const [state, setState] = useState<'delivered' | 'delayed' | 'bounced' | 'sent' | null>(null);
  useEffect(() => {
    setState(null);
    if (!on) return;
    let gone = false;
    let n = 0;
    let t: ReturnType<typeof setTimeout>;
    const look = async () => {
      // A mail lands in seconds or it takes minutes: often at first, then seldom, for as long as a code
      // lives.
      const r = await getJSON<{ state: typeof state }>('/api/auth/code/mail').catch(() => null);
      if (gone) return;
      if (r?.state) setState(r.state);
      if (r?.state === 'delivered' || r?.state === 'bounced' || ++n > 40) return;
      t = setTimeout(() => void look(), n < 8 ? 2500 : 20_000);
    };
    t = setTimeout(() => void look(), 2000);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [email, on, again]);
  const who = /@(gmail|googlemail)\./.test(email)
    ? 'Gmail'
    : /@(outlook|hotmail|live|msn)\./.test(email)
      ? 'Outlook'
      : /@(yahoo|ymail)\./.test(email)
        ? 'Yahoo'
        : 'Your mail service';
  if (state === 'delivered') return { says: "It's there now. Not in sight? Look in spam." };
  if (state === 'delayed') return { says: `${who} is holding it back. It can take a few minutes.` };
  if (state === 'bounced') return { says: 'It came back. Is the address right?', bad: true };
  return null;
}

const words = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That went wrong. Try once more.');

type Step = 'email' | 'code' | 'password' | 'choose' | 'offer';

const NEW_SAYS = 'We email you a code. No password to remember.';

/**
 * One door for everyone: an email, then the six numbers we send to it. New here or back again, it is the same
 * question, so nobody has to remember whether they have an account. A password, Google and a passkey are
 * other ways through the same door. After it, someone new is asked for their website and nothing else.
 */
export function Login({ features, onDone }: { features: Me['features']; onDone: () => void }) {
  const q = new URLSearchParams(window.location.search);
  const invite = q.get('invite');
  const elsewhere =
    features.appUrl && features.appUrl !== window.location.origin ? (
      <p className="mt-4 text-[16px] text-muted">
        This server is set to{' '}
        <a href={features.appUrl} className="font-medium text-ink underline underline-offset-4">
          {features.appUrl}
        </a>
        . Sign in there, or change APP_URL in its .env file.
      </p>
    ) : null;
  const [up, setUp] = useState(
    () =>
      Boolean(invite) ||
      (features.signup && (Boolean(features.first) || window.location.pathname === '/signup' || q.has('signup'))),
  );
  const [step, setStep] = useState<Step>(q.get('reset') ? 'choose' : features.email ? 'email' : 'password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [purpose, setPurpose] = useState<'magic' | 'forgot'>('magic');
  const [choose, setChoose] = useState(q.get('reset') ?? '');
  const [msg, setMsg] = useState(CAME_BACK[q.get('auth') ?? ''] ?? '');
  const [busy, setBusy] = useState(false);
  const [paper, setPaper] = useState<CodeState>('ready');
  const [wait, setWait] = useState(0);
  const [sends, setSends] = useState(0);
  const fate = useFate(email, step === 'code', sends);
  const [asked, setAsked] = useState<{ email: string; team: string; role: string; hasAccount: boolean } | null>(null);
  const [came, setCame] = useState<CameIn | null>(null);
  // After sign-in, come back to where the person was going (but never to a one-time link).
  const next = (() => {
    const n = new URLSearchParams(window.location.search);
    for (const k of ['reset', 'auth', 'signup', 'in', 'notme']) n.delete(k);
    const s = n.toString();
    // /login and /signup are this screen's own addresses, not a place in the dashboard.
    return (
      (/^\/(login|signup)\/?$/.test(window.location.pathname) ? '/' : window.location.pathname) + (s ? `?${s}` : '')
    );
  })();
  const turn = (to: boolean) => {
    window.history.replaceState(
      null,
      '',
      (to ? '/signup' : '/login') + window.location.search.replace(/([?&])signup(=1)?(&|$)/, '$1').replace(/[?&]$/, ''),
    );
    setMsg('');
    setStep(features.email ? 'email' : 'password');
    setUp(to);
  };
  /** Not open yet, and nobody invited them: this side saves a place instead. */
  const kind = up ? 'new' : 'back';
  useEffect(() => tell({ name: siteOf(email) }), [email]);

  useEffect(() => {
    if (!invite) return;
    getJSON<{ email: string; team: string; role: string; hasAccount: boolean }>(
      `/api/auth/invite?token=${encodeURIComponent(invite)}`,
    )
      .then((d) => {
        setAsked(d);
        setEmail(d.email);
      })
      .catch((e: Error) => setMsg(e.message));
  }, [invite]);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const leave = useCallback(
    (r?: CameIn) => {
      // A code asked for on another page (an AI app's approval) goes back to that page.
      if (r?.next && new URL(r.next).pathname !== window.location.pathname) return void (window.location.href = r.next);
      window.history.replaceState(null, '', next);
      onDone();
    },
    [next, onDone],
  );

  /** In. Someone back on a device that could open RankTape with a face or a finger is asked once if it may. */
  const inside = async (r: CameIn) => {
    stopAsking();
    tell({ won: true });
    if (!r.isNew && r.passkeys === 0 && r.user?.email_verified_at && (await canOffer())) {
      setCame(r);
      setMsg('');
      setStep('offer');
      return;
    }
    // The sun comes out while the dashboard is on its way, so nobody waits for it.
    setTimeout(() => leave(r), 420);
  };
  const insideNow = useRef(inside);
  insideNow.current = inside;

  // The email field offers this device's passkeys in its own list, beside the addresses it remembers.
  useEffect(() => {
    if (invite) return;
    let on = true;
    withPasskey(true)
      .then((r) => (r && on ? insideNow.current({ ...r, passkeys: 1 }) : undefined))
      .catch((e: unknown) =>
        e instanceof ApiError ? on && setMsg(e.message) : console.warn('[sign in] passkeys are not offered here:', e),
      );
    return () => {
      on = false;
      stopAsking();
    };
  }, [invite]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMsg('');
    try {
      await fn();
    } catch (e) {
      setMsg(words(e));
    }
    setBusy(false);
  };

  const sendCode = (way: 'magic' | 'forgot') =>
    run(async () => {
      try {
        await send('POST', `/api/auth/${way}`, { email, next, invite: invite ?? undefined });
      } catch (e) {
        // They have a few in their inbox already: typing one of those is the way on.
        if (!(e instanceof ApiError && e.code === 'sent_already')) throw e;
        setMsg(e.message);
      }
      setPurpose(way);
      setPaper('ready');
      setWait(30);
      setSends((n) => n + 1);
      setStep('code');
    });

  const typed = async (code: string) => {
    setPaper('busy');
    setMsg('');
    try {
      const r = await send<CodeAnswer>('POST', '/api/auth/code', { code });
      setPaper('right');
      // The paper turns green before the page moves on: long enough to be seen, short enough not to wait for.
      setTimeout(() => {
        if (mustChoose(r)) {
          setChoose(r.choose);
          setEmail(r.email);
          setStep('choose');
        } else void inside(r);
      }, 480);
    } catch (e) {
      setPaper('wrong');
      setMsg(words(e));
      if (e instanceof ApiError && e.code === 'gone') setWait(0);
    }
  };

  const face = () =>
    run(async () => {
      stopAsking();
      const r = await withPasskey();
      if (r) await inside({ ...r, passkeys: 1 });
    });

  if (step === 'offer' && came)
    return (
      <Shell kind={kind}>
        <Offer onDone={() => leave(came)} />
      </Shell>
    );
  if (step === 'choose')
    return (
      <Shell kind={kind}>
        <Choose
          email={email}
          token={choose}
          onDone={(r) => void inside(r)}
          onGone={(why) => {
            setMsg(why);
            setPassword('');
            setStep('email');
          }}
        />
      </Shell>
    );

  if (step === 'code') {
    const box = inboxOf(email);
    return (
      <Shell kind={kind}>
        <Say title="Check your inbox">
          We sent six numbers to <b className="font-medium text-ink">{email}</b>
        </Say>
        <div className="mt-9">
          <SixNumbers state={paper} onFull={(c) => void typed(c)} />
        </div>
        <Wrong>{msg}</Wrong>
        {!msg && fate && (
          <p
            key={fate.says}
            role="status"
            className={`step-in mt-3 text-[16px] ${fate.bad ? 'text-[var(--critical)]' : 'text-muted'}`}
          >
            {fate.says}
          </p>
        )}
        {box && (
          <a
            href={box.to}
            target="_blank"
            rel="noopener"
            className="press mt-4 flex h-[58px] items-center justify-center gap-2 door-pane text-[17px] font-semibold"
          >
            {box.words}
            <Icon name="external" size={18} />
          </a>
        )}
        <div className="mt-2 flex flex-wrap justify-center gap-x-3">
          <Quiet onClick={() => void sendCode(purpose)} disabled={wait > 0 || busy}>
            {wait > 0 ? <>Send again in {wait}s</> : 'Send again'}
          </Quiet>
          {!asked && <Quiet onClick={() => (setMsg(''), setStep('email'))}>Another email</Quiet>}
          {purpose === 'magic' && <Quiet onClick={() => (setMsg(''), setStep('password'))}>Use a password</Quiet>}
        </div>
      </Shell>
    );
  }

  // Where no mail can be sent there is no code to type: a new account is an address and a password. So is the
  // first on a server.
  if (up && (!features.email || features.first))
    return (
      <Shell kind="new">
        <Say title={asked ? `Join ${asked.team}` : features.first ? 'This server is yours' : 'Create your account'}>
          {features.first ? 'The first account owns it. Then sign-up closes.' : ''}
        </Say>
        <form
          className="mt-9 grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () =>
              inside({
                ...(await send<CameIn>('POST', '/api/auth/signup', {
                  email,
                  password,
                  name: '',
                  invite: invite ?? undefined,
                })),
                passkeys: undefined,
              }),
            );
          }}
        >
          <Input
            type="email"
            autoComplete="username"
            placeholder="you@company.com"
            aria-label="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus={!email && byMouse()}
            readOnly={Boolean(asked)}
            className="door-field !h-[58px] !px-5 !text-[17px]"
          />
          <Input
            type="password"
            autoComplete="new-password"
            minLength={10}
            placeholder="A new password"
            aria-label="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus={Boolean(email)}
            className="door-field !h-[58px] !px-5 !text-[17px]"
          />
          <Button type="submit" variant="primary" loading={busy} className={BIG}>
            {features.first ? 'Start' : 'Create account'}
          </Button>
        </form>
        <Wrong>{msg}</Wrong>
        {elsewhere}
        {!features.first && !asked && (
          <div className="mt-2 flex justify-center">
            <Quiet onClick={() => turn(false)}>I have an account</Quiet>
          </div>
        )}
      </Shell>
    );
  if (step === 'password')
    return (
      <Shell kind={kind}>
        <Say title={features.email ? 'Your password' : 'Welcome back'} />
        <form
          className="mt-9 grid gap-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void run(async () =>
              inside({
                ...(await send<CameIn>('POST', '/api/auth/login', { email, password, invite: invite ?? undefined })),
                passkeys: undefined,
              }),
            );
          }}
        >
          <Input
            type="email"
            autoComplete="username"
            placeholder="you@company.com"
            aria-label="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus={!email && byMouse()}
            readOnly={Boolean(asked)}
            className="door-field !h-[58px] !px-5 !text-[17px]"
          />
          <Input
            type="password"
            autoComplete="current-password"
            placeholder="Password"
            aria-label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus={Boolean(email)}
            className="door-field !h-[58px] !px-5 !text-[17px]"
          />
          <Button type="submit" variant="primary" loading={busy} className={BIG}>
            Sign in
          </Button>
        </form>
        <Wrong>{msg}</Wrong>
        {elsewhere}
        {features.email && (
          <div className="mt-2 flex flex-wrap justify-center gap-x-3">
            <Quiet onClick={() => (email ? void sendCode('forgot') : setMsg('Type your email first.'))} disabled={busy}>
              Forgot it?
            </Quiet>
            <Quiet onClick={() => (setMsg(''), setStep('email'))}>Get a code instead</Quiet>
          </div>
        )}
      </Shell>
    );

  const others = usedPasskey() || features.google || (features.demo && !invite);
  return (
    <Shell kind={kind}>
      <Say title={asked ? `Join ${asked.team}` : up ? 'Create your account' : 'Welcome back'}>
        {asked
          ? `You're invited as ${asked.role === 'admin' ? 'an' : 'a'} ${asked.role}.`
          : up
            ? NEW_SAYS
            : 'We email you a code. No password to remember.'}
      </Say>
      <Ask
        email={email}
        onEmail={setEmail}
        onSend={() => void sendCode('magic')}
        busy={busy}
        locked={Boolean(asked)}
        label="Send me a code"
        passkeys
      />
      <Wrong>{msg}</Wrong>
      {elsewhere}
      {others && (
        <div className="mt-4 grid gap-2">
          {usedPasskey() && (
            <Button variant="secondary" onClick={() => void face()} disabled={busy} className={BIG}>
              Use your face or finger
            </Button>
          )}
          {features.google && (
            <ToGoogle
              checking={features.googleChecking}
              asks="who"
              wide
              href={`/api/auth/google?next=${encodeURIComponent(next)}${invite ? `&invite=${encodeURIComponent(invite)}` : ''}`}
              className="press inline-flex h-[58px] w-full items-center justify-center gap-2.5 door-pane text-[17px] font-semibold"
            >
              <GoogleMark />
              Continue with Google
            </ToGoogle>
          )}
          {features.demo && !invite && (
            <Button
              variant="ghost"
              disabled={busy}
              className={`${BIG} !text-muted`}
              onClick={() => void run(async () => (await send('POST', '/api/auth/demo', {}), leave()))}
            >
              Try the live demo
            </Button>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3">
        {!up && <Quiet onClick={() => (setMsg(''), setStep('password'))}>Use a password</Quiet>}
        {!asked &&
          !features.first &&
          features.signup &&
          (up ? (
            <Quiet onClick={() => turn(false)}>I have an account</Quiet>
          ) : (
            <Quiet onClick={() => turn(true)}>Create an account</Quiet>
          ))}
      </div>
    </Shell>
  );
}

/** The one big field: an address, and the arrow that sends it. */
function Ask({
  email,
  onEmail,
  onSend,
  busy,
  locked,
  label,
  passkeys,
}: {
  email: string;
  onEmail: (v: string) => void;
  onSend: () => void;
  busy: boolean;
  locked?: boolean;
  label: string;
  passkeys?: boolean;
}) {
  return (
    <form
      className="mt-8"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <label className="door-pane flex h-[68px] items-center gap-3 pl-5 pr-[7px]">
        <input
          autoFocus={byMouse()}
          type="email"
          // "webauthn": this device's passkeys are offered in the field's own list.
          autoComplete={passkeys ? 'username webauthn' : 'email'}
          placeholder="you@company.com"
          aria-label="Your email"
          value={email}
          onChange={(e) => onEmail(e.target.value.trim())}
          readOnly={locked}
          required
          maxLength={254}
          enterKeyHint="next"
          className="big-input min-w-0 flex-1 text-left text-[18px]"
        />
        <button
          type="submit"
          disabled={busy || !email}
          aria-label={label}
          className="press grid h-[54px] w-[54px] shrink-0 place-items-center rounded-[6px] bg-s1 text-on-s1 transition-opacity disabled:opacity-25"
        >
          {busy ? <Spinner size={20} /> : <Icon name="arrowRight" size={24} strokeWidth={2.25} />}
        </button>
      </label>
    </form>
  );
}

function Choose({
  email,
  token,
  onDone,
  onGone,
}: {
  email: string;
  token: string;
  onDone: (r: CameIn) => void;
  onGone: (why: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  return (
    <>
      <Say title="Choose a new password">{email ? `For ${email}. ` : ''}Every other browser is signed out.</Say>
      <form
        className="mt-9"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || password.length < PASSWORD_LEAST) return;
          setBusy(true);
          setMsg('');
          try {
            onDone(await send<CameIn>('POST', '/api/auth/reset', { token, password }));
          } catch (x) {
            if (x instanceof ApiError && x.code === 'gone') return onGone(x.message);
            setMsg(words(x));
          }
          setBusy(false);
        }}
      >
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <div className="relative">
          <Input
            type={shown ? 'text' : 'password'}
            autoComplete="new-password"
            autoCapitalize="off"
            spellCheck={false}
            autoFocus
            aria-label="New password"
            placeholder="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            maxLength={200}
            className="door-field !h-[64px] !pl-5 !pr-16 !text-[18px]"
          />
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={shown ? 'Hide it' : 'Show it'}
            className="press absolute right-2 top-2 grid h-12 w-12 place-items-center rounded-[6px] text-muted hover:text-ink"
          >
            <Icon name={shown ? 'eyeOff' : 'eye'} size={22} />
          </button>
        </div>
        <PasswordSquares length={password.length} least={PASSWORD_LEAST} />
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={password.length < PASSWORD_LEAST}
          className={`${BIG} mt-5`}
        >
          Save and go in
        </Button>
      </form>
      <Wrong>{msg}</Wrong>
    </>
  );
}

/** Once, to someone who just typed a code: this device could do it by itself. */
function Offer({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  return (
    <>
      <Say title="Skip the code next time">
        Open RankTape with your face, your finger or your screen lock. Nothing to type, and nothing anyone can steal.
      </Say>
      <div className="mt-9 grid gap-2">
        <Button
          variant="primary"
          loading={busy}
          className={BIG}
          onClick={async () => {
            setBusy(true);
            setMsg('');
            try {
              if (await addPasskey()) return onDone();
            } catch (e) {
              setMsg(words(e));
            }
            setBusy(false);
          }}
        >
          Turn it on
        </Button>
        <Button
          variant="ghost"
          className={BIG}
          onClick={() => {
            notNow();
            onDone();
          }}
        >
          Not now
        </Button>
      </div>
      <Wrong>{msg}</Wrong>
    </>
  );
}

/**
 * The button in a mail, opened. The browser that asked goes straight in. Any other is asked first: that is
 * what keeps a virus scanner, or a link somebody else sent you, from signing you in as someone.
 */
export function FromMail({ link, features, onDone }: { link: string; features: Me['features']; onDone: () => void }) {
  const [seen, setSeen] = useState<{ email: string; purpose: 'sign_in' | 'reset'; here: boolean } | null>(null);
  const [choose, setChoose] = useState<{ choose: string; email: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState('');
  const used = useRef(false);
  const go = useCallback(async () => {
    if (used.current) return;
    used.current = true;
    setBusy(true);
    try {
      const r = await send<CodeAnswer>('POST', '/api/auth/link', { in: link });
      if (mustChoose(r)) setChoose(r);
      else window.location.replace(r.next ?? '/');
    } catch (e) {
      setOver(words(e));
    }
  }, [link]);
  useEffect(() => {
    getJSON<{ email: string; purpose: 'sign_in' | 'reset'; here: boolean }>(
      `/api/auth/link?in=${encodeURIComponent(link)}`,
    )
      .then((d) => {
        setSeen(d);
        if (d.here || d.purpose === 'reset') void go();
      })
      .catch((e: Error) => setOver(e.message));
  }, [link, go]);
  const again = () => {
    window.history.replaceState(null, '', '/');
    onDone();
  };
  if (choose)
    return (
      <Shell>
        <Choose email={choose.email} token={choose.choose} onDone={() => window.location.replace('/')} onGone={again} />
      </Shell>
    );
  if (over)
    return (
      <Shell>
        <Say title="This link is used up">{over}</Say>
        <div className="mt-9">
          <Button variant="primary" className={BIG} onClick={again}>
            {features.email ? 'Send me a new one' : 'Sign in'}
          </Button>
        </div>
      </Shell>
    );
  if (!seen || seen.here || seen.purpose === 'reset')
    return (
      <Shell>
        <Say title="Opening RankTape" />
        <div className="mt-8">
          <Spinner size={26} />
        </div>
      </Shell>
    );
  return (
    <Shell>
      <Say title="Sign in on this device?">
        As <b className="font-medium text-ink">{seen.email}</b>
      </Say>
      <div className="mt-9">
        <Button variant="primary" loading={busy} className={BIG} onClick={() => void go()}>
          Yes, sign me in
        </Button>
      </div>
      <p className="mt-4 text-[15px] text-muted">
        Not your address? Close this page. Somebody sent you the wrong link.
      </p>
    </Shell>
  );
}

/** "It wasn't me", from a letter. */
export function NotMe({ token, onDone }: { token: string; onDone: () => void }) {
  const [state, setState] = useState<'ask' | 'busy' | 'done'>('ask');
  const [msg, setMsg] = useState('');
  const home = () => {
    window.history.replaceState(null, '', '/');
    onDone();
  };
  if (state === 'done')
    return (
      <Shell>
        <Say title="It's only you now">
          Everyone is signed out and the old password is gone. Sign in with a code from your inbox.
        </Say>
        <div className="mt-9">
          <Button variant="primary" className={BIG} onClick={home}>
            Get my code
          </Button>
        </div>
      </Shell>
    );
  return (
    <Shell>
      <Say title="Sign everyone out?">
        Every browser leaves, the password goes, and only your inbox gets in. Your numbers stay as they are.
      </Say>
      <div className="mt-9 grid gap-2">
        <Button
          variant="primary"
          loading={state === 'busy'}
          className={BIG}
          onClick={async () => {
            setState('busy');
            setMsg('');
            try {
              await send('POST', '/api/auth/not-me', { token });
              setState('done');
            } catch (e) {
              setMsg(words(e));
              setState('ask');
            }
          }}
        >
          Sign everyone out
        </Button>
        <Button variant="ghost" className={BIG} onClick={home}>
          It was me
        </Button>
      </div>
      <Wrong>{msg}</Wrong>
    </Shell>
  );
}

/** The address people can write to, as the server knows it (main.tsx puts it here for every screen). */
export const WriteTo = createContext<string | null>(null);

/** Prices, terms, privacy and refunds: pages of their own, open to anyone. And how to reach us. */
function AboutLinks({ className = 'mt-10 justify-center' }: { className?: string }) {
  const contact = useContext(WriteTo);
  return (
    <nav aria-label="About RankTape" className={`flex flex-wrap gap-x-4 gap-y-1 text-[15px] text-muted ${className}`}>
      {([['/privacy', 'Privacy']] as const).map(([href, label]) => (
        <a
          key={href}
          href={href}
          className="inline-flex min-h-8 items-center underline-offset-2 hover:text-ink hover:underline"
        >
          {label}
        </a>
      ))}
      {contact && (
        <a
          href={`mailto:${contact}`}
          className="inline-flex min-h-8 items-center underline-offset-2 hover:text-ink hover:underline"
        >
          Contact
        </a>
      )}
    </nav>
  );
}

/** Signed in with an invite link: one click to join the workspace. */
export function AcceptInvite({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ email: string; team: string; role: string } | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const leave = () => {
    const q = new URLSearchParams(window.location.search);
    q.delete('invite');
    window.history.replaceState(null, '', window.location.pathname + (q.toString() ? `?${q}` : ''));
    onDone();
  };
  useEffect(() => {
    fetch(`/api/auth/invite?token=${encodeURIComponent(token)}`)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json()).error))))
      .then(setInfo)
      .catch((e: Error) => setMsg(e.message));
  }, [token]);
  return (
    <Shell>
      <Say title={info ? `Join ${info.team}` : 'An invite'}>
        {info ? `You'll see its numbers as ${info.role === 'admin' ? 'an' : 'a'} ${info.role}.` : msg}
      </Say>
      {info && <Wrong>{msg}</Wrong>}
      <div className="mt-8 grid gap-2">
        {info && (
          <Button
            variant="primary"
            className={BIG}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await send('POST', '/api/auth/invite/accept', { token });
                leave();
              } catch (e) {
                setMsg((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Join workspace
          </Button>
        )}
        <Button variant="ghost" onClick={leave} className={BIG}>
          {info ? 'Not now' : 'Go to dashboard'}
        </Button>
      </div>
    </Shell>
  );
}
