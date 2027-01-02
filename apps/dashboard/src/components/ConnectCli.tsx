import { useEffect, useState } from 'react';
import { ApiError, getJSON, send, type Site } from '../api';
import { timeAgo } from '../format';
import { guessCurrency } from '../pages/AddSite';
import { Mark } from './brand';
import { Icon } from './icons';
import { BrandIcon, hasBrand, SiteIcon } from './logos';
import { useLiveEvent } from '../live';
import { tellOtherTabs } from '../aiSignal';
import { AiChoices, useSetup, Wire, type SetupOptions, type SetupPlan } from './setup';
import { PullTape } from './pull';
import { Input, LiveDot, Select, Spinner } from './ui';

interface DeviceInfo {
  code: string;
  name: string;
  /** the computer's name */
  computer: string;
  /** the AI on it, when we can tell */
  agent: string | null;
  /** the website it asked for ('' when the folder didn't say) */
  domain: string;
  /** the city and country the request came from */
  place: string | null;
  createdAt: number;
  expiresAt: number;
  /** the site they asked for isn't in any account yet, and this person can add it */
  canAdd: boolean;
  /** this person can add websites at all */
  canAddOther: boolean;
  /** the site they asked for belongs to someone else */
  takenElsewhere: boolean;
  /** what setup would do, as the computer found it. Missing for a plain sign-in */
  plan: SetupPlan | null;
  options: SetupOptions;
}

const AGENT_LOGO: Record<string, string> = {
  'Claude Code': 'Claude',
  Codex: 'ChatGPT',
  'Gemini CLI': 'Gemini',
  'GitHub Copilot': 'Copilot',
};

const leave = () => {
  const q = new URLSearchParams(window.location.search);
  q.delete('connect-cli');
  window.location.href = `/${q.toString() ? `?${q}` : ''}`;
};

const NEW = '__new__';

/**
 * The one time a person has to step in: letting their computer or their AI into their account, and choosing
 * what it may do there. The code on screen must match the one in the terminal, which is what stops someone
 * from tricking you into approving their computer. Once approved, this page shows the setup happening, live.
 */
export function ConnectCli({ code }: { code: string }) {
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [site, setSite] = useState('');
  const [typed, setTyped] = useState('');
  const [options, setOptions] = useState<SetupOptions | null>(null);
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState<{ state: 'approved' | 'denied'; site?: { id: string; domain: string } } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([getJSON<DeviceInfo>(`/api/cli/device/${encodeURIComponent(code)}`), getJSON<Site[]>('/api/sites')])
      .then(([i, s]) => {
        setInfo(i);
        setOptions(i.options);
        // The setup screen in the other tab shows who is connecting, right now.
        tellOtherTabs({ type: 'asking', agent: i.agent, computer: i.computer, domain: i.domain });
        const usable = s.filter((x) => x.role !== 'viewer');
        setSites(usable);
        const host = i.domain.replace(/^www\./, '');
        const match = usable.find((x) => x.domain === host);
        // Asked for a site of theirs: that one. A new one they can add: add it. Didn't say: their first, or a
        // new one.
        setSite(match?.id ?? (i.canAdd ? '' : !i.domain && !usable.length ? NEW : (usable[0]?.id ?? '')));
      })
      .catch((e: Error) => setError(e instanceof ApiError ? e.message : 'Could not load this request.'));
  }, [code]);

  const adding = Boolean(info?.canAdd && !site);
  const typing = site === NEW;
  const typedDomain = typed
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');

  /** false: it didn't go through, and the reason is on the screen */
  const act = async (approve: boolean): Promise<boolean> => {
    if (!info) return false;
    let ok = false;
    setBusy(true);
    setProblem('');
    const url = `/api/cli/device/${encodeURIComponent(code)}`;
    const extra = {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      currency: guessCurrency(),
      options:
        info.plan && options
          ? {
              tag: options.tag,
              csp: options.csp,
              payments: options.payments,
              skipPay: options.skipPay,
              sale: options.sale,
              deploy: options.deploy,
              reads: options.reads ?? true,
            }
          : undefined,
    };
    try {
      if (!approve) {
        await send('POST', `${url}/deny`);
        setDone({ state: 'denied' });
        tellOtherTabs({ type: 'denied' });
      } else {
        const body = adding
          ? { add: true, ...extra }
          : typing
            ? { add: true, domain: typedDomain, ...extra }
            : { site, ...extra };
        const r = await send<{ site: { id: string; domain: string } }>('POST', `${url}/approve`, body);
        setDone({ state: 'approved', site: r.site });
        tellOtherTabs({ type: 'approved', agent: info.agent, site: r.site });
      }
      ok = true;
    } catch (e) {
      // A problem with what was typed (a taken or made-up address) keeps the screen; an expired code doesn't.
      if (e instanceof ApiError && e.status === 404 && /expired|already been used/.test(e.message)) setError(e.message);
      else setProblem((e as Error).message);
    }
    setBusy(false);
    return ok;
  };

  const domain = info?.domain.replace(/^www\./, '') ?? '';
  const chosen = sites.find((s) => s.id === site);
  const shown = adding ? domain : typing ? typedDomain : (chosen?.domain ?? domain);
  const agentLogo = info?.agent ? (AGENT_LOGO[info.agent] ?? info.agent) : null;
  const left =
    agentLogo && hasBrand(agentLogo) ? <BrandIcon name={agentLogo} size={30} /> : <Icon name="code" size={26} />;
  const ready =
    Boolean(site && !typing) || adding || (typing && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(typedDomain));

  if (error) {
    return (
      <Screen>
        <div className="rise text-center">
          <div className="mb-6 flex justify-center">
            <Mark size={40} />
          </div>
          <h1 className="text-[26px] font-semibold tracking-[-0.03em]">This code can't be used</h1>
          <p className="mt-2 text-[16px] text-muted">{error}</p>
          <button
            type="button"
            onClick={leave}
            className="press mt-6 h-11 rounded-xl px-4 text-[16px] font-medium hover:bg-hover"
          >
            Go to my dashboard
          </button>
        </div>
      </Screen>
    );
  }

  if (done?.state === 'approved' && done.site)
    return (
      <Approved
        site={done.site}
        setup={Boolean(info?.plan)}
        payments={Boolean(options?.payments && info?.plan?.payments?.some((p) => !options.skipPay.includes(p.id)))}
        left={left}
      />
    );

  if (done) {
    return (
      <Screen>
        <div className="rise text-center">
          <div className="mb-7 flex justify-center">
            <Wire left={left} state="idle" />
          </div>
          <h1 className="text-[30px] font-semibold tracking-[-0.03em]">Declined</h1>
          <p className="mt-2 text-[16px] text-muted">Nothing was connected. You can close this tab.</p>
        </div>
      </Screen>
    );
  }

  if (!info || !options) {
    return (
      <Screen>
        <div className="grid h-40 place-items-center text-muted">
          <Spinner size={22} />
        </div>
      </Screen>
    );
  }

  const who = info.agent ?? 'A computer';
  const named = Boolean(domain) && (adding || chosen?.domain === domain);
  const needsChoice = !named || info.takenElsewhere;
  return (
    <Screen>
      <div className="rise">
        <div className="flex justify-center">
          <Wire left={left} state="waiting" size={56} />
        </div>
        <div className="mt-5 text-center">
          <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.03em] sm:text-[26px]">
            {info.plan
              ? `${who} wants to set up ${shown || 'your website'}`
              : `Let ${info.agent ?? 'this computer'} in?`}
          </h1>
          {info.place && (
            <p className="mt-2 text-[16px] text-muted">
              {info.place} · {timeAgo(info.createdAt)}
            </p>
          )}
        </div>

        <div className="mt-5 rounded-[16px] bg-surface px-6 py-4 text-center">
          <div className="text-[15px] text-muted">Same code in your terminal?</div>
          <div className="num mt-1 font-mono text-[34px] tracking-[0.06em]">{info.code}</div>
        </div>

        {needsChoice && (
          <div className="mt-3 rounded-[16px] bg-surface px-5 py-4">
            {sites.length > 0 && !(sites.length === 1 && chosen && !info.canAddOther) ? (
              <div className="flex items-center gap-3">
                {chosen ? (
                  <SiteIcon domain={chosen.domain} size={28} />
                ) : (
                  <Icon name="globe" size={24} className="text-faint" />
                )}
                <Select
                  aria-label="Website"
                  value={site}
                  onChange={(e) => setSite(e.target.value)}
                  className="!h-10 min-w-0 flex-1 !bg-[var(--sunken)]"
                >
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.domain}
                    </option>
                  ))}
                  {info.canAddOther && <option value={NEW}>Another website…</option>}
                </Select>
              </div>
            ) : chosen ? (
              <div className="flex items-center gap-3">
                <SiteIcon domain={chosen.domain} size={28} />
                <div className="truncate text-[17px] font-semibold">{chosen.domain}</div>
              </div>
            ) : !info.canAddOther ? (
              <p className="text-center text-[16px] text-muted">
                Ask an admin of your workspace to add the website first.
              </p>
            ) : null}
            {typing && (
              <label className="mt-3 flex items-center gap-3 first:mt-0">
                {typedDomain.includes('.') ? (
                  <SiteIcon domain={typedDomain} size={28} />
                ) : (
                  <Icon name="globe" size={24} className="text-faint" />
                )}
                <Input
                  autoFocus
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  placeholder="yourwebsite.com"
                  aria-label="Website address"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="url"
                  className="!h-10 flex-1"
                />
              </label>
            )}
            {info.takenElsewhere && (
              <p className="mt-3 text-sm text-muted">
                {domain} is in someone else's account, so this connects to a website of yours instead.
              </p>
            )}
          </div>
        )}

        {info.plan && (
          <div className="mt-3 rounded-[16px] bg-surface px-5 pb-2 pt-3.5">
            <div className="text-[15px] text-muted">It may</div>
            <AiChoices value={options} onChange={setOptions} plan={info.plan} domain={shown} quiet />
          </div>
        )}

        {problem && <p className="step-in mt-4 text-center text-[16px] text-down-bad">{problem}</p>}

        <div className="mt-4">
          <PullTape
            onPage
            say={info.plan ? 'Pull to approve' : 'Pull to connect'}
            word={info.plan ? 'Approved' : 'Connected'}
            disabled={!ready}
            onPull={() => act(true)}
          />
        </div>
        <div className="mt-2 text-center">
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(false)}
            className="press h-11 px-5 text-[16px] font-medium text-muted hover:text-ink disabled:opacity-40"
          >
            No, don't connect
          </button>
        </div>
        <p className="mt-1 text-center text-[15px] leading-relaxed text-faint">
          {info.plan ? 'Payment keys never leave your computer.' : 'It only gets access to the website you choose.'}
        </p>
      </div>
    </Screen>
  );
}

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-page p-5">
      <div className="w-full max-w-[500px]">{children}</div>
    </div>
  );
}

/**
 * After saying yes: the setup as one picture, live. The website, a line to RankTape, and a bead for each
 * thing that has to work. No names, files or commands on this screen; anyone glancing at it learns only
 * whether it's working. The details stay in Settings and with the AI doing the work.
 */
function Approved({
  site,
  setup,
  payments,
  left,
}: {
  site: { id: string; domain: string };
  setup: boolean;
  payments: boolean;
  left: React.ReactNode;
}) {
  const base = `/api/sites/${site.id}`;
  const live = useSetup(base);
  const s = live.status;
  const todo = s?.todo ?? [];
  // A site that had visits once but has lost its tag isn't live, however many visits it had before.
  const broken = Boolean(s?.tracking.broken);
  const receiving = Boolean(s?.tracking.receiving || (s?.tracking.ever && !broken));
  const tagLive = !broken && (receiving || Boolean(s?.page?.has_tag));
  const blocked = Boolean(s?.server_is_public && s.page?.blocked_by_security_header);
  // Set up on our side (the secret is saved) is not the same as working: only a sale or a test that arrived
  // proves it.
  const setUp = (s?.payments ?? []).filter((p) => p.has_secret || p.status === 'ok');
  const proven = setUp.filter((p) => p.receiving ?? p.status === 'ok');
  const payOwed = todo.some((t) => t.key.startsWith('pay:')) || (s?.payments ?? []).some((p) => p.status === 'error');
  const showPay = payments || setUp.length > 0 || payOwed;
  // Once the AI says it has finished, nothing keeps spinning: what isn't done by then is waiting on someone.
  const finished = live.steps.some((x) => x.step === 'done');

  const tag: BeadState = tagLive
    ? 'done'
    : broken || blocked || finished || todo.some((t) => t.key === 'deploy' || t.key === 'install' || t.key === 'csp')
      ? 'attention'
      : 'busy';
  const visits: BeadState = receiving ? 'done' : broken ? 'attention' : tagLive ? 'busy' : 'idle';
  const pay: BeadState = proven.length > 0 && !payOwed ? 'done' : payOwed ? 'attention' : 'busy';
  const allDone = tag === 'done' && visits === 'done' && (!showPay || pay === 'done');
  const waitingForSale =
    tag === 'done' && visits === 'done' && showPay && setUp.length > 0 && !payOwed && pay !== 'done';

  // Each real visit runs along the line as it happens.
  const [packets, setPackets] = useState<number[]>([]);
  useLiveEvent(setup ? base : null, 'feed', () => setPackets((p) => [...p.slice(-5), Date.now() + Math.random()]));

  const word = !setup
    ? 'Connected'
    : !s
      ? ''
      : allDone
        ? 'All set'
        : broken
          ? 'The tag is gone'
          : waitingForSale
            ? 'Waiting for the first sale'
            : receiving
              ? 'Live'
              : tagLive
                ? 'Waiting for a visit'
                : 'Setting up';

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-page p-5">
      <div className="rise flex w-full max-w-[460px] flex-col items-center" role="status" aria-live="polite">
        <div className="flex w-full items-center gap-4">
          <span className="conn-tile" style={{ width: 84, height: 84, borderRadius: 26 }}>
            {setup ? <SiteIcon domain={site.domain} size={40} /> : left}
          </span>
          <span className={`flow ${!setup || receiving ? 'is-live' : ''}`} aria-hidden>
            <span className="flow-fill" />
            {setup && !receiving && (
              <>
                <span className="flow-dot" />
                <span className="flow-dot" style={{ animationDelay: '0.55s' }} />
                <span className="flow-dot" style={{ animationDelay: '1.1s' }} />
              </>
            )}
            {packets.map((k) => (
              <span
                key={k}
                className="flow-packet"
                onAnimationEnd={() => setPackets((p) => p.filter((x) => x !== k))}
              />
            ))}
          </span>
          <span className="conn-tile" style={{ width: 84, height: 84, borderRadius: 26 }}>
            <Mark size={40} />
          </span>
        </div>

        <div
          key={word}
          className="step-in mt-9 flex h-8 items-center gap-2.5 text-[20px] font-semibold tracking-[-0.02em]"
        >
          {receiving && <LiveDot />}
          {word}
        </div>

        {setup && (
          <div className="mt-8 flex items-start justify-center gap-9">
            <Bead icon="code" label="Tag" state={tag} />
            <Bead icon="visitors" label="Visits" state={visits} />
            {showPay && <Bead icon="card" label="Payments" state={pay} />}
          </div>
        )}

        <a
          href={`/?site=${encodeURIComponent(site.domain)}`}
          className="press mt-10 inline-flex h-11 items-center gap-1.5 rounded-xl px-4 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink"
        >
          Open dashboard
          <Icon name="arrowRight" size={15} />
        </a>
      </div>
    </div>
  );
}

type BeadState = 'done' | 'busy' | 'idle' | 'attention';

const BEAD_WORD: Record<BeadState, string> = {
  done: 'working',
  busy: 'in progress',
  idle: 'not yet',
  attention: 'waiting on a step',
};

function Bead({ icon, label, state }: { icon: string; label: string; state: BeadState }) {
  return (
    <div
      className="flex w-[64px] flex-col items-center gap-2.5"
      aria-label={`${label}: ${BEAD_WORD[state]}`}
      title={`${label}: ${BEAD_WORD[state]}`}
    >
      <span key={state} className={`bead is-${state}`}>
        <Icon name={state === 'done' ? 'check' : icon} size={19} strokeWidth={state === 'done' ? 2.5 : 1.8} />
      </span>
      <span className={`text-[15px] ${state === 'idle' ? 'text-faint' : 'text-muted'}`}>{label}</span>
    </div>
  );
}
