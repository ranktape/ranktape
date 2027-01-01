import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { attempt, getJSON, send, toast, useData, type Me } from '../api';
import { setParam, setParams } from '../router';
import { compact, money, shortDate, timeAgo } from '../format';
import { useLiveEvent } from '../live';
import { useAgent, type Agent } from './agent';
import { Mark } from './brand';
import { Icon } from './icons';
import { BrandIcon, hasBrand, SiteIcon } from './logos';
import { Button, CodeBlock, Confirm, CopyField, Input, LiveDot, Modal, Spinner, Tabs, Toggle, useCopy } from './ui';
import { AppPicker, HowToConnect } from './connectAi';
import { startWay, type AiApp } from '../connectLinks';
import {
  askFor,
  helperInfo,
  HELPERS,
  localAddress,
  TEST_WAIT_MS,
  whyNoVisit,
  type AskContext,
  type Helper,
  type TestState,
  type TestVisitResult,
} from '../setupHelp';
import {
  builderAsk,
  GUIDES,
  tagFor,
  type GuideStep,
  type InstallGuide,
  type InstallPlatform,
} from '@ranktape/shared/src/install-guides';
import { REF_CODE } from '@ranktape/shared/src/payment-code';

export interface Integration {
  id: string;
  provider: string;
  name: string;
  status: string;
  connected: boolean;
  receiving?: boolean;
  has_secret: boolean;
  waiting_since?: number | null;
  webhook_url: string;
  last_attempt_at?: number | null;
  last_event_at: number | null;
  events_received: number;
  test_events: number;
  last_error: string | null;
  last_error_at: number | null;
  created_at: number;
  has_test_secret?: boolean;
  test_only?: boolean;
  last_test?: { at: number; event: string | null; amount: number | null; currency: string | null } | null;
  ignored?: { event: string; at: number; fix: string } | null;
  secret_we_made?: boolean;
  store?: StoreLink | null;
}

interface StoreLink {
  url: string;
  linked_at: number;
  webhooks: boolean;
  reached_at: number | null;
  problem: { text: string; fix: 'again' | 'connect' } | null;
}

export interface Provider {
  id: string;
  name: string;
  events: string[];
  secretLabel: string;
  refHow: string;
  weCanGenerateSecret: boolean;
  testWebhook?: boolean;
}

interface SetupStep {
  at: number;
  step: string;
  status: string;
  text: string;
  who: string;
}

export interface SetupStatus {
  site: { id: string; domain: string; timezone: string; currency: string };
  tag: string;
  tracker_origin: string;
  tracking: {
    receiving: boolean;
    ever?: boolean;
    online: number;
    events_24h: number;
    last_event_at: string | null;
    broken?: boolean;
  };
  page: {
    online: boolean;
    has_tag: boolean;
    platform: string | null;
    platform_name: string | null;
    payments_seen: string[];
    blocked_by_security_header: { script: boolean; connect: boolean } | null;
  } | null;
  payments: Integration[];
  server_is_public: boolean;
  next: 'install' | 'payments' | 'done';
  test_visit?: { url: string; last: TestVisitResult | null };
  todo?: SetupTodo[];
  options?: SetupOptions;
  agents?: Agent[];
  steps: SetupStep[];
}

export interface SetupOptions {
  tag: boolean;
  csp: boolean;
  payments: boolean;
  skipPay: string[];
  sale: boolean;
  deploy: boolean;
  reads?: boolean;
  deployCommand?: string;
  by?: string;
  at?: number;
}

export interface SetupPlan {
  framework?: string;
  pages?: number;
  already?: number;
  sealed?: number;
  csp?: string[];
  payments?: Array<{ id: string; name: string; key?: boolean; checkout?: string }>;
  deploy?: string;
  manual?: boolean;
  reads?: string;
}

interface SetupTodo {
  key: string;
  who: 'owner' | 'ai';
  text: string;
  action?: string;
  ai?: string;
  at: number;
}

export function useSetup(base: string | null) {
  const q = useData<SetupStatus>(base ? `${base}/setup` : null, 20_000);
  const [checking, setChecking] = useState(false);
  const [steps, setSteps] = useState<SetupStep[]>([]);
  const waiting = q.data ? !q.data.tracking.receiving : true;
  useLiveEvent<{ type: string } & SetupStep>(base, 'setup', (e) => {
    if (e.type === 'step') setSteps((s) => [...s, e].slice(-12));
    q.reload();
  });
  useLiveEvent(base, 'open', () => q.reload());
  useLiveEvent(base, 'feed', () => waiting && q.reload());
  useLiveEvent(base, 'visitors', () => waiting && q.reload());
  const check = async (): Promise<SetupStatus | null> => {
    if (!base) return null;
    setChecking(true);
    const got = await getJSON<SetupStatus>(`${base}/setup?fresh=1`).catch((e: Error) => {
      console.error('[setup] check', e.message);
      return null;
    });
    q.reload();
    setChecking(false);
    return got;
  };
  const seen = q.data?.steps ?? [];
  const merged = [...seen, ...steps.filter((s) => !seen.some((x) => x.at === s.at && x.text === s.text))].slice(-6);
  return { status: q.data, error: q.error, reload: q.reload, check, checking, steps: merged };
}

export function agentLine(features: Me['features'] | undefined, args: string): string {
  const cli = features?.cli || `npx --yes ${window.location.origin}/cli/ranktape.tgz`;
  return `${cli} ${args}${cli.includes('.tgz') && features?.appUrl && !features.appUrl.startsWith('https://') ? ` --app ${features.appUrl}` : ''}`;
}

export function Wire({
  left,
  state,
  size = 72,
}: {
  left: ReactNode;
  state: 'idle' | 'waiting' | 'live' | 'bad';
  size?: number;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="conn-tile" style={{ width: size, height: size }}>
        {left}
      </span>
      <span
        className={`conn ${state === 'live' ? 'is-live' : state === 'bad' ? 'is-bad' : state === 'waiting' ? 'is-waiting' : ''}`}
        aria-hidden
      />
      <span className="conn-tile" style={{ width: size, height: size }}>
        <Mark size={Math.round(size * 0.5)} />
      </span>
    </div>
  );
}

const AI_APPS = ['Claude', 'Cursor', 'VS Code', 'Windsurf'];

export function AskYourAi({ line, hint, wrap = false }: { line: string; hint?: string; wrap?: boolean }) {
  const [copied, copy] = useCopy();
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[17px] font-semibold tracking-[-0.01em]">Ask your AI</h3>
        <span className="flex items-center gap-2.5" aria-hidden>
          {AI_APPS.map((n) => (
            <BrandIcon key={n} name={n} size={18} />
          ))}
        </span>
      </div>
      <button
        type="button"
        onClick={() => copy(line)}
        className="copy-line press mt-3 w-full cursor-copy text-left"
        title="Copy"
      >
        <code
          className={`min-w-0 flex-1 py-2 font-mono text-[15px] ${wrap ? 'break-all leading-relaxed' : 'no-scrollbar overflow-x-auto whitespace-nowrap'}`}
        >
          {line}
        </code>
        <span className="flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[16px] font-medium">
          <Icon name={copied ? 'check' : 'copy'} size={15} />
          {copied ? 'Copied' : 'Copy'}
        </span>
      </button>
      {hint && <p className="mt-2.5 text-sm text-muted">{hint}</p>}
    </div>
  );
}

export function AskAiButton({
  request,
  quiet = false,
  short = false,
  icon = false,
}: {
  request: string;
  quiet?: boolean;
  short?: boolean;
  icon?: boolean;
}) {
  const [copied, copy] = useCopy();
  const { name, handOver } = useAgent();
  const [sent, setSent] = useState(false);
  if (icon) {
    const done = name ? sent : copied;
    const says = name ? (sent ? `On ${name}'s list` : `Ask ${name}`) : 'Fix with AI';
    return (
      <button
        type="button"
        data-tour="to-ai"
        aria-label={says}
        title={says}
        disabled={Boolean(name && sent)}
        className="btn-ink press grid h-12 w-12 shrink-0 place-items-center rounded-2xl"
        onClick={() => {
          if (name) return void handOver(request).then(() => setSent(true));
          copy(request);
          toast('Copied. Paste it to your AI.');
        }}
      >
        <Icon name={done ? 'check' : 'ai'} size={21} />
      </button>
    );
  }
  if (name)
    return (
      <Button
        variant={quiet ? 'secondary' : 'primary'}
        icon={sent ? 'check' : 'ai'}
        disabled={sent}
        title={`${name} does it the next time you talk to it`}
        onClick={() => void handOver(request).then(() => setSent(true))}
      >
        {sent ? `On ${name}'s list` : `Ask ${name}`}
      </Button>
    );
  return (
    <Button
      variant={quiet ? 'secondary' : 'primary'}
      icon={copied ? 'check' : short ? 'ai' : 'copy'}
      onClick={() => {
        copy(request);
        if (short) toast('Copied. Paste it to your AI.');
      }}
    >
      {copied ? (short ? 'Copied' : 'Copied. Paste it to your AI') : short ? 'Fix with AI' : 'Copy for your AI'}
    </Button>
  );
}

function WhatsLeft({ todo }: { todo: SetupTodo[] }) {
  const [copied, copy] = useCopy();
  if (!todo.length) return null;
  return (
    <div className="mt-6">
      <h3 className="text-[16px] font-semibold">What's left</h3>
      <ul className="mt-3 space-y-4">
        {todo.map((t) => (
          <li key={t.key} className="step-in">
            <div className="flex items-baseline gap-3 text-[16px]">
              <span
                className={`w-14 shrink-0 text-[15px] font-medium ${t.who === 'owner' ? 'text-ink' : 'text-faint'}`}
              >
                {t.who === 'owner' ? 'You' : 'Your AI'}
              </span>
              <span className="min-w-0 flex-1">{t.text}</span>
            </div>
            {t.action &&
              (t.action.startsWith(`${window.location.origin}/`) ? (
                <a
                  href={t.action}
                  className="press ml-[68px] mt-2 inline-flex h-9 items-center rounded-[10px] bg-s1 px-3.5 text-[16px] font-medium text-on-s1"
                >
                  Finish here
                </a>
              ) : t.action.startsWith('https://') ? (
                <a
                  href={t.action}
                  target="_blank"
                  rel="noreferrer"
                  className="press ml-[68px] mt-2 inline-flex h-9 max-w-[calc(100%-68px)] items-center gap-1.5 truncate rounded-[10px] px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink"
                >
                  <span className="truncate">{t.action.replace(/^https:\/\//, '')}</span>
                  <Icon name="external" size={14} />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => copy(t.action!, t.key)}
                  className="copy-line press ml-[68px] mt-2 w-[calc(100%-68px)] cursor-copy text-left"
                  title="Copy"
                >
                  <code className="no-scrollbar min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2 font-mono text-[15px]">
                    {t.action}
                  </code>
                  <span className="flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[16px] font-medium">
                    <Icon name={copied === t.key ? 'check' : 'copy'} size={15} />
                    {copied === t.key ? 'Copied' : 'Copy'}
                  </span>
                </button>
              ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StepList({ steps }: { steps: SetupStep[] }) {
  const shown = steps.filter(
    (s, i) => s.status !== 'start' || !steps.slice(i + 1).some((x) => x.step === s.step && x.status !== 'start'),
  );
  if (!shown.length) return null;
  return (
    <ul className="mt-5 space-y-2">
      {shown.map((s, i) => (
        <li key={`${s.at}${s.text}`} className="step-in flex items-start gap-2.5 text-[16px]">
          <span
            className={`mt-[3px] ${s.status === 'fail' ? 'text-down-bad' : s.status === 'warn' ? 'text-warning' : ''}`}
          >
            {s.status === 'start' ? (
              <Spinner size={14} />
            ) : (
              <Icon
                name={s.status === 'fail' ? 'x' : s.status === 'warn' ? 'info' : 'check'}
                size={15}
                strokeWidth={2.25}
              />
            )}
          </span>
          <span className="min-w-0 flex-1">{s.text}</span>
          <span className="shrink-0 text-[15px] text-faint">{shown[i - 1]?.who === s.who ? '' : s.who}</span>
        </li>
      ))}
    </ul>
  );
}

type ChoiceProps = {
  title: ReactNode;
  short?: ReactNode;
  icon?: string;
  detail?: ReactNode;
  logo?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  tight?: boolean;
};

function QuietChoice({ title, short, icon, detail, logo, checked, onChange, disabled }: ChoiceProps) {
  const showsCommand = checked && typeof detail === 'object' && detail !== null;
  return (
    <FullChoice
      tight
      title={short ?? title}
      logo={logo ?? (icon ? <Icon name={icon} size={18} className="text-muted" /> : undefined)}
      detail={showsCommand ? detail : undefined}
      checked={checked}
      onChange={onChange}
      disabled={disabled}
    />
  );
}

function FullChoice({ title, detail, logo, checked, onChange, disabled, tight }: ChoiceProps) {
  return (
    <li className={`flex items-center gap-3.5 ${tight ? 'py-2' : 'py-3.5'} ${disabled ? 'opacity-50' : ''}`}>
      {logo && <span className={`grid shrink-0 place-items-center ${tight ? 'h-6 w-6' : 'h-8 w-8'}`}>{logo}</span>}
      <div className="min-w-0 flex-1">
        <div className="text-[16px] font-medium leading-snug">{title}</div>
        {detail && <div className="mt-0.5 text-[15px] leading-snug text-muted">{detail}</div>}
      </div>
      <Toggle checked={checked && !disabled} onChange={onChange} disabled={disabled} />
    </li>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function AiChoices({
  value,
  onChange,
  plan,
  domain,
  disabled,
  quiet,
}: {
  value: SetupOptions;
  onChange: (v: SetupOptions) => void;
  plan?: SetupPlan | null;
  domain: string;
  disabled?: boolean;
  quiet?: boolean;
}) {
  const set = (patch: Partial<SetupOptions>) => onChange({ ...value, ...patch });
  const payments = plan?.payments ?? [];
  const pages = plan?.pages ?? 0;
  const sealedNote = plan?.sealed ? ` · ${plural(plan.sealed, 'sealed page')} left alone` : '';
  const tagDetail = plan
    ? plan.manual
      ? 'Your AI adds it by hand in one place'
      : pages
        ? `${plural(pages, 'page')}${plan.framework ? ` · ${plan.framework}` : ''}${plan.already ? ` · already on ${plan.already}` : ''}${sealedNote}`
        : plan.already
          ? `Already on ${plural(plan.already, 'page')}${sealedNote}`
          : plan.framework
    : 'In the layout every page shares';
  const Choice = quiet ? QuietChoice : FullChoice;
  return (
    <ul>
      <Choice
        title="Add the tracking tag"
        short="Add the tag"
        icon="code"
        detail={tagDetail}
        checked={value.tag}
        onChange={(v) => set({ tag: v })}
        disabled={disabled}
      />
      {(!plan || (plan.csp?.length ?? 0) > 0) && (
        <Choice
          title="Let RankTape through your security header"
          short="Allow it in your security header"
          icon="key"
          detail={plan?.csp?.length ? plan.csp.join(', ') : 'Only when your site has one'}
          checked={value.csp}
          onChange={(v) => set({ csp: v })}
          disabled={disabled || !value.tag}
        />
      )}
      {(!plan || plan.reads) && (
        <Choice
          title="Show when AI reads your pages"
          short="Show AI reads"
          icon="eye"
          detail={
            plan?.reads === 'already'
              ? 'Already on'
              : plan?.reads
                ? `One small file · ${plan.reads}`
                : 'One small file on your server, where your host allows it'
          }
          checked={value.reads ?? true}
          onChange={(v) => set({ reads: v })}
          disabled={disabled || !value.tag}
        />
      )}
      {plan ? (
        payments.map((p) => (
          <Choice
            key={p.id}
            logo={<BrandIcon name={p.name} size={quiet ? 20 : 24} />}
            title={`Connect ${p.name}`}
            detail={
              p.key
                ? 'Key found on this computer. It never leaves it.'
                : "If its key isn't on this computer, you finish it in the dashboard with one paste."
            }
            checked={value.payments && !value.skipPay.includes(p.id)}
            onChange={(v) =>
              set(
                v
                  ? { payments: true, skipPay: value.skipPay.filter((x) => x !== p.id) }
                  : { skipPay: [...value.skipPay, p.id] },
              )
            }
            disabled={disabled}
          />
        ))
      ) : (
        <Choice
          title="Connect your payment companies"
          detail="Keys stay on your computer."
          checked={value.payments}
          onChange={(v) => set({ payments: v })}
          disabled={disabled}
        />
      )}
      <Choice
        title={`Deploy ${domain || 'your website'} when it's done`}
        short="Deploy when it's done"
        icon="bolt"
        detail={
          plan?.deploy ? (
            <span className="font-mono text-[15px]">{plan.deploy}</span>
          ) : value.deployCommand ? (
            <span className="font-mono text-[15px]">{value.deployCommand}</span>
          ) : (
            'Off: it asks you first.'
          )
        }
        checked={value.deploy}
        onChange={(v) => set({ deploy: v })}
        disabled={disabled}
      />
    </ul>
  );
}

export function AiChoicesCard({
  base,
  status,
  domain,
  canEdit,
  onSaved,
}: {
  base: string;
  status: SetupStatus | null | undefined;
  domain: string;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [value, setValue] = useState<SetupOptions | null>(null);
  const shown = value ?? status?.options ?? null;
  if (!shown) return null;
  const save = (next: SetupOptions) => {
    setValue(next);
    void attempt(
      () =>
        send('PUT', `${base}/setup/options`, {
          tag: next.tag,
          csp: next.csp,
          payments: next.payments,
          skipPay: next.skipPay,
          sale: next.sale,
          deploy: next.deploy,
          reads: next.reads ?? true,
        }),
      'Saved',
    ).then(() => {
      setValue(null);
      onSaved();
    });
  };
  return (
    <section className="card p-6 sm:p-7">
      <h3 className="text-[17px] font-semibold tracking-[-0.01em]">What your AI may do</h3>
      <p className="mt-1 text-[16px] text-muted">
        It can do less, never more.{shown.by ? ` Last set by ${shown.by}.` : ''}
      </p>
      <div className="mt-2">
        <AiChoices value={shown} onChange={save} domain={domain} disabled={!canEdit} />
      </div>
    </section>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-[15px]">{children}</span>;

export function StepText({ text }: { text: string }) {
  return <>{text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <Mono key={i}>{part}</Mono> : part))}</>;
}

export function PlatformMark({ logo, name, size = 24 }: { logo: string; name: string; size?: number }) {
  if (logo === 'HTML') return <Icon name="code" size={size - 2} />;
  if (hasBrand(logo)) return <BrandIcon name={logo} size={size} />;
  return (
    <span
      className="grid place-items-center rounded-[7px] bg-[var(--ink)] font-semibold text-[var(--surface)]"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function useTestVisit(setup: ReturnType<typeof useSetup>) {
  const s = setup.status;
  const [pressed, setPressed] = useState<{ at: number; before: number } | null>(null);
  const [late, setLate] = useState<{ look: SetupStatus | null | undefined } | null>(null);
  const view = late?.look ?? s;
  const seen = [late?.look?.test_visit?.last, s?.test_visit?.last].filter((x): x is TestVisitResult => Boolean(x));
  const last = seen.sort((a, b) => b.at - a.at)[0] ?? null;
  const fresh = pressed && last && last.at !== pressed.before ? last : null;
  const arrived = fresh?.outcome === 'counted';
  const receiving = arrived || Boolean(s?.tracking.receiving || (s?.tracking.ever && !s.tracking.broken));
  const latest = useRef(s);
  latest.current = s;
  useEffect(() => {
    if (!pressed) return;
    setLate(null);
    let live = true;
    const t = setTimeout(
      () => void setup.check().then((got) => live && setLate({ look: got ?? latest.current })),
      TEST_WAIT_MS,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pressed]);
  const state: TestState =
    !pressed || receiving ? 'idle' : (fresh && fresh.outcome !== 'counted') || late ? 'failed' : 'waiting';
  const send = () => {
    const url = s?.test_visit?.url ?? (s ? `https://${s.site.domain}` : null);
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
    setPressed({ at: Date.now(), before: last?.at ?? 0 });
  };
  const reasons =
    state === 'failed' && view
      ? whyNoVisit({
          domain: view.site.domain,
          page: view.page
            ? {
                online: view.page.online,
                has_tag: view.page.has_tag,
                platform: view.page.platform,
                blocked: Boolean(view.page.blocked_by_security_header),
              }
            : null,
          origin: view.tracker_origin,
          local: !view.server_is_public && !localAddress(view.site.domain),
          last: fresh,
        })
      : [];
  return { state, send, reasons, arrived, pressed: Boolean(pressed) };
}

export function InstallStatus({
  setup,
  domain,
  test: given,
}: {
  setup: ReturnType<typeof useSetup>;
  domain: string;
  test?: ReturnType<typeof useTestVisit>;
}) {
  const s = setup.status;
  const own = useTestVisit(setup);
  const test = given ?? own;
  const broken = Boolean(s?.tracking.broken);
  const receiving = test.arrived || Boolean(s?.tracking.receiving || (s?.tracking.ever && !broken));
  const blocked = s?.server_is_public ? s.page?.blocked_by_security_header : null;
  const onSite = Boolean(s?.page?.has_tag) && !blocked;
  const known = Boolean(s) || test.arrived;
  const state = receiving ? 'live' : blocked || broken || test.state === 'failed' ? 'bad' : 'waiting';
  const farSite = Boolean(s && !s.server_is_public && !localAddress(domain));
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if ((onSite || test.state === 'waiting') && !receiving) setWatching(true);
  }, [onSite, receiving, test.state]);
  const todo = (s?.todo ?? []).filter((t) => t.key !== 'visit' && !(t.key === 'test' && test.pressed));
  return (
    <section className="card p-6 sm:p-7" aria-label="Is it working">
      <Wire left={<SiteIcon domain={domain} size={36} />} state={state} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {receiving ? (
            <span className="arrive grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--neon-2)] text-black">
              <Icon name="check" size={16} strokeWidth={2.5} />
            </span>
          ) : onSite ? (
            <span className="arrive grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[var(--surface)]">
              <Icon name="check" size={16} strokeWidth={2.5} />
            </span>
          ) : (
            <span className="shrink-0 pl-1">
              <LiveDot on={false} />
            </span>
          )}
          <div className="min-w-0 truncate text-[20px] font-semibold tracking-[-0.015em]">
            {receiving
              ? "It's working"
              : blocked
                ? 'Your website is blocking RankTape'
                : broken
                  ? `The tag is gone from ${domain}`
                  : onSite
                    ? `On ${domain}`
                    : known
                      ? 'Not on your website yet'
                      : `Looking at ${domain}`}
          </div>
        </div>
        {!known ? (
          <span className="h-9" />
        ) : receiving ? (
          <span className="tnum text-sm text-muted">
            {s?.tracking.online
              ? `${compact(s.tracking.online)} online now`
              : s?.tracking.events_24h
                ? `${compact(s.tracking.events_24h)} ${s.tracking.events_24h === 1 ? 'event' : 'events'} today`
                : 'No visits in the last day'}
          </span>
        ) : (
          <span className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void setup.check()}
              disabled={setup.checking}
              className="press inline-flex h-9 items-center rounded-[10px] px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink disabled:opacity-50"
            >
              {setup.checking ? 'Checking…' : 'Check now'}
            </button>
            <Button
              variant={onSite ? 'primary' : 'secondary'}
              size="sm"
              icon={test.state === 'waiting' ? undefined : 'external'}
              loading={test.state === 'waiting'}
              onClick={test.send}
              disabled={!s}
            >
              Send a test visit
            </Button>
          </span>
        )}
      </div>
      {test.state === 'failed' && test.reasons.length > 0 && (
        <ul className="step-in mt-4 space-y-2" aria-label="Why it didn't arrive">
          {test.reasons.map((r) => (
            <li key={r} className="flex items-start gap-2.5 text-[16px]">
              <Icon name="info" size={16} className="mt-[3px] shrink-0 text-warning" />
              <span className="min-w-0 flex-1">{r}</span>
            </li>
          ))}
        </ul>
      )}
      {blocked && s && !receiving && test.state !== 'failed' && (
        <p className="mt-3 text-[16px] text-muted">
          Its security header needs to allow <span className="font-mono text-[15px] text-ink">{s.tracker_origin}</span>.
          Your AI fixes this too.
        </p>
      )}
      {farSite && !receiving && test.state !== 'failed' && (
        <p className="mt-3 text-[16px] text-muted">
          This copy of RankTape runs only on this computer, so a live website can't reach it yet. Run{' '}
          <span className="font-mono text-[15px] text-ink">bun run public</span> to give it a public address.
        </p>
      )}
      <WhatsLeft todo={todo} />
      <StepList steps={setup.steps} />
      {watching && <WaitNote domain={domain} arrived={receiving} onOpen={test.send} />}
    </section>
  );
}

function WaitNote({ domain, arrived, onOpen }: { domain: string; arrived: boolean; onOpen: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!arrived) return;
    const a = setTimeout(() => setLeaving(true), 4200);
    const b = setTimeout(() => setGone(true), 4650);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [arrived]);
  if (gone) return null;
  return createPortal(
    <div
      className={`wait-note pop flex items-center gap-3 py-2 pl-4 ${arrived ? 'pr-5' : 'pr-2'} ${leaving ? 'is-leaving' : ''}`}
      role="status"
      aria-live="polite"
    >
      {arrived ? (
        <span
          key="in"
          className="arrive grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[var(--neon-2)] text-black"
        >
          <Icon name="check" size={12} strokeWidth={3} />
        </span>
      ) : (
        <span className="rec-dot shrink-0" aria-hidden />
      )}
      <span key={arrived ? 'here' : 'wait'} className="step-in min-w-0 truncate text-[16px] font-medium">
        {arrived ? 'Your first visitor is here' : `Waiting for the first visit to ${domain}`}
      </span>
      {!arrived && (
        <button
          type="button"
          onClick={onOpen}
          className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[16px] font-medium text-muted hover:bg-hover hover:text-ink"
        >
          Open
          <Icon name="external" size={14} />
        </button>
      )}
    </div>,
    document.body,
  );
}

function DoneCover({ done, label, children }: { done: boolean; label: ReactNode; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const covered = done && !shown;
  return (
    <div className="relative">
      <div
        className={`transition-[filter] duration-300 ${covered ? 'pointer-events-none select-none blur-[5px]' : ''}`}
        aria-hidden={covered || undefined}
      >
        {children}
      </div>
      {covered && (
        <button
          type="button"
          onClick={() => setShown(true)}
          className="press absolute inset-0 grid place-items-center rounded-xl"
          title="Show it"
        >
          <span className="arrive flex items-center gap-2 rounded-full bg-surface py-2 pl-2.5 pr-4 text-[16px] font-medium shadow-[var(--shadow)]">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-[var(--ink)] text-[var(--surface)]">
              <Icon name="check" size={12} strokeWidth={3} />
            </span>
            {label}
          </span>
        </button>
      )}
    </div>
  );
}

export function GuideStepRows({ steps }: { steps: GuideStep[] }) {
  return steps.map((st, i) => (
    <li key={i} className="flex items-baseline gap-3 text-[16px]">
      <span className="tnum w-4 shrink-0 font-medium text-faint">{i + 1}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
        <span>
          <StepText text={st.text} />
        </span>
        {st.open && (
          <a
            href={st.open.href}
            target="_blank"
            rel="noreferrer"
            className="press inline-flex items-center gap-1 text-[16px] font-medium text-ink underline underline-offset-2"
          >
            {st.open.label}
            <Icon name="external" size={13} />
          </a>
        )}
      </div>
    </li>
  ));
}

function GuideBody({
  guide,
  tag,
  attribution,
  installed,
  site,
  open,
}: {
  guide: InstallGuide;
  tag?: string;
  attribution: boolean;
  installed: boolean;
  site: string;
  open: boolean;
}) {
  const [how, setHow] = useState(false);
  const steps = guide.steps(site);
  const showSteps = open || how || Boolean(guide.plugin || guide.builder);
  return (
    <div>
      {guide.plugin ? (
        <DoneCover done={installed} label={`Already on ${site}`}>
          <a
            href="/downloads/ranktape-wordpress.zip"
            download="ranktape.zip"
            className="press inline-flex h-12 items-center gap-2 rounded-[12px] bg-[var(--field)] px-4 text-[16px] font-medium hover:bg-hover-strong"
          >
            <Icon name="download" size={17} />
            Download the plugin
          </a>
        </DoneCover>
      ) : tag ? (
        <DoneCover done={installed} label={`Already on ${site}`}>
          <CodeBlock
            code={guide.builder ? builderAsk(tagFor('html', tag, attribution)) : tagFor(guide.id, tag, attribution)}
            wrap
          />
        </DoneCover>
      ) : (
        <div className="grid h-16 place-items-center text-muted">
          <Spinner />
        </div>
      )}
      {!guide.plugin && !guide.builder && !open && (
        <button
          type="button"
          onClick={() => setHow((x) => !x)}
          aria-expanded={how}
          className="press mt-3 flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
        >
          Step by step
          <Icon name="chevronDown" size={14} className={`transition-transform ${how ? 'rotate-180' : ''}`} />
        </button>
      )}
      {showSteps && (
        <ol className={`step-in space-y-3 ${guide.plugin || guide.builder || open ? 'mt-5' : 'mt-3'}`}>
          <GuideStepRows steps={steps} />
          <li className="flex items-baseline gap-3 text-[16px]">
            <span className="tnum w-4 shrink-0 font-medium text-faint">{steps.length + 1}</span>
            <span className="min-w-0 flex-1">Press Send a test visit, above</span>
          </li>
        </ol>
      )}
      {showSteps && guide.note && <p className="mt-3 text-[15px] text-muted">{guide.note}</p>}
    </div>
  );
}

export function InstallByHand({
  status,
  attribution = false,
  fallback,
  domain,
  open = false,
  bare = false,
}: {
  status: SetupStatus | null | undefined;
  attribution?: boolean;
  fallback?: string;
  domain?: string;
  open?: boolean;
  bare?: boolean;
}) {
  const site = domain ?? status?.site.domain ?? '';
  const detected = GUIDES.find((g) => g.id === status?.page?.platform);
  const [picked, setPicked] = useState<InstallPlatform | null>(null);
  const active = GUIDES.find((g) => g.id === picked) ?? detected ?? GUIDES[0]!;
  const tag = status?.tag ?? fallback;
  const installed = Boolean(status?.page?.has_tag || status?.tracking.ever || status?.tracking.receiving);
  const body = (
    <>
      <div className="flex flex-wrap gap-1.5" aria-label="Your platform">
        {GUIDES.map((g) => (
          <button
            key={g.id}
            type="button"
            title={g.name}
            aria-label={g.name}
            aria-pressed={active.id === g.id}
            onClick={() => setPicked(g.id)}
            className="press grid h-12 w-12 place-items-center rounded-[12px] text-muted hover:bg-hover hover:text-ink aria-pressed:bg-hover-strong aria-pressed:text-ink"
          >
            <PlatformMark logo={g.logo} name={g.name} />
          </button>
        ))}
      </div>
      <div key={active.id} className="step-in mt-4">
        <div className="mb-2.5 text-[16px] font-medium">
          {active.name}
          {detected && active.id === detected.id && (
            <span className="ml-2 text-[15px] font-normal text-muted">what {site} is built with</span>
          )}
        </div>
        <GuideBody guide={active} tag={tag} attribution={attribution} installed={installed} site={site} open={open} />
        <PinnedTag site={site} />
      </div>
    </>
  );
  if (bare) return body;
  return (
    <section className="card p-6 sm:p-7">
      <h3 className="text-[17px] font-semibold tracking-[-0.01em]">Add it yourself</h3>
      <div className="mt-4">{body}</div>
    </section>
  );
}

function PinnedTag({ site }: { site: string }) {
  const [open, setOpen] = useState(false);
  const [tag, setTag] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || tag) return;
    const origin = window.location.origin.replace(':5173', ':3300');
    fetch(`${origin}/js/omh-versions.json`)
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{ newest: { url: string; integrity: string } | null }>)
          : Promise.reject(new Error(`status ${r.status}`)),
      )
      .then((j) => {
        if (!j.newest) throw new Error('no version yet');
        setTag(
          `<script defer src="${j.newest.url}" integrity="${j.newest.integrity}" crossorigin="anonymous" data-site="${site}"></script>`,
        );
        setFailed(false);
      })
      .catch((e: Error) => {
        console.error('[setup] the pinned tag could not be read:', e.message);
        setFailed(true);
      });
  }, [open, tag, site]);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="press mt-4 text-[15px] font-medium text-muted hover:text-ink"
      >
        Pin this exact version
      </button>
    );
  }
  return (
    <div className="step-in mt-4">
      <p className="text-[15px] text-muted">
        For strict security rules. The browser runs only this exact file; you change the tag to get a newer one.
      </p>
      <div className="mt-2.5">
        {tag ? (
          <CodeBlock code={tag} wrap />
        ) : failed ? (
          <p className="text-[15px] text-muted">Couldn't load it just now. Try again in a minute.</p>
        ) : (
          <Spinner />
        )}
      </div>
    </div>
  );
}

export function HelperPicker({ value, onChange }: { value: Helper | null; onChange: (h: Helper) => void }) {
  return (
    <div className="grid grid-cols-4 gap-1" role="group" aria-label="Who helps you">
      {HELPERS.map((h) => (
        <button
          key={h.id}
          type="button"
          onClick={() => onChange(h.id)}
          aria-pressed={value === h.id}
          className="press flex flex-col items-center gap-2.5 rounded-2xl px-1 py-4 text-[15px] font-medium text-muted hover:bg-hover hover:text-ink aria-pressed:bg-hover-strong aria-pressed:text-ink"
        >
          <span className="grid h-7 w-7 place-items-center">
            {h.logo ? (
              <BrandIcon name={h.logo} size={28} />
            ) : h.id === 'self' ? (
              <Icon name="code" size={24} />
            ) : h.id === 'other' ? (
              <Icon name="ai" size={24} />
            ) : (
              <PlatformMark logo={h.name} name={h.name} size={28} />
            )}
          </span>
          <span className="text-center leading-tight">{h.name}</span>
        </button>
      ))}
    </div>
  );
}

const helperKey = (siteId: string) => `omh_helper:${siteId}`;

export function useHelper(siteId: string, guess: Helper | null): [Helper | null, (h: Helper) => void] {
  const [picked, setPicked] = useState<Helper | null>(() => {
    try {
      const saved = localStorage.getItem(helperKey(siteId));
      return HELPERS.some((h) => h.id === saved) ? (saved as Helper) : null;
    } catch {
      return null;
    }
  });
  const choose = (h: Helper) => {
    setPicked(h);
    try {
      localStorage.setItem(helperKey(siteId), h);
    } catch {}
  };
  return [picked ?? guess, choose];
}

function OpenWith({ app, ask, label }: { app: AiApp; ask: string; label?: string }) {
  const w = startWay(app, ask);
  const press = () => {
    if (w.copy)
      void navigator.clipboard?.writeText(w.copy).then(
        () => toast('Request copied'),
        () => undefined,
      );
    if (w.page) window.open(w.page, '_blank', 'noopener,noreferrer');
  };
  const cls =
    'btn-ink inline-flex h-11 max-w-full items-center justify-center gap-2 rounded-xl px-5 text-[16px] font-medium';
  return (
    <div>
      {w.href ? (
        <a
          href={w.href}
          onClick={() => w.copy && void navigator.clipboard?.writeText(w.copy).catch(() => undefined)}
          className={cls}
        >
          <Icon name="external" size={16} />
          <span className="truncate">{label ?? w.button}</span>
        </a>
      ) : (
        <button type="button" onClick={press} className={cls}>
          <Icon name={w.page ? 'external' : 'copy'} size={16} />
          <span className="truncate">{label ?? w.button}</span>
        </button>
      )}
      <p className="mt-3 text-[16px] text-ink-2">{w.then}</p>
    </div>
  );
}

function TheRequest({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  const [copied, copy] = useCopy();
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button
          type="button"
          onClick={() => copy(text)}
          className="press inline-flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
        >
          <Icon name={copied ? 'check' : 'copy'} size={15} />
          {copied ? 'Copied' : 'Copy the request'}
        </button>
        <button
          type="button"
          onClick={() => setShown((x) => !x)}
          aria-expanded={shown}
          className="press inline-flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
        >
          {shown ? 'Hide it' : 'Read it'}
          <Icon name="chevronDown" size={14} className={`transition-transform ${shown ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {shown && (
        <pre className="step-in scroll-thin mt-3 max-h-[360px] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--field)] p-4 font-sans text-[16px] leading-relaxed">
          {text}
        </pre>
      )}
    </div>
  );
}

function ConnectFold({ app, url, label, note }: { app: AiApp; url: string; label: string; note?: string }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<AiApp>(app);
  return (
    <div className="mt-5 border-t border-line pt-4">
      <button
        type="button"
        onClick={() => setOpen((x) => !x)}
        aria-expanded={open}
        className="press flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
      >
        {label}
        <Icon name="chevronDown" size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="step-in mt-3">
          {app === 'other' && (
            <div className="mb-3">
              <AppPicker value={chosen} onChange={setChosen} />
            </div>
          )}
          <HowToConnect app={app === 'other' ? chosen : app} url={url} />
          {note && <p className="mt-2 text-[15px] text-muted">{note}</p>}
        </div>
      )}
    </div>
  );
}

const APP_OF: Record<Helper, AiApp> = {
  chatgpt: 'chatgpt',
  claude: 'claude',
  cursor: 'cursor',
  code: 'code',
  other: 'other',
  lovable: 'other',
  bolt: 'other',
  self: 'other',
};

export function HelpPanel({
  helper,
  status,
  ctx,
  mcpUrl,
  fallback,
}: {
  helper: Helper;
  status: SetupStatus | null | undefined;
  ctx: AskContext;
  mcpUrl: string;
  fallback: string;
}) {
  const info = helperInfo(helper);
  const ask = askFor(helper, ctx);
  if (info.kind === 'self') return <InstallByHand status={status} fallback={fallback} domain={ctx.domain} open bare />;
  if (info.kind === 'builder') {
    const guide = GUIDES.find((g) => g.id === helper)!;
    const installed = Boolean(status?.page?.has_tag || status?.tracking.ever || status?.tracking.receiving);
    return (
      <GuideBody
        guide={guide}
        tag={status?.tag ?? fallback}
        attribution={false}
        installed={installed}
        site={ctx.domain}
        open
      />
    );
  }
  const app = APP_OF[helper];
  return (
    <div>
      {info.kind === 'chat' ? (
        <OpenWith app={app} ask={ask} label={`Ask ${info.name} to guide you`} />
      ) : info.kind === 'terminal' ? (
        <OpenWith app={app} ask={ask} />
      ) : (
        <OpenWith app="other" ask={ask} label="Copy the request for your AI" />
      )}
      <TheRequest text={ask} />
      <ConnectFold
        app={app}
        url={mcpUrl}
        label={info.kind === 'any' ? 'Connect RankTape to your AI app' : `Let ${info.name} check your site itself`}
        note={
          helper === 'chatgpt'
            ? 'Not every ChatGPT plan can add one yet. Everything above works without it.'
            : helper === 'claude'
              ? 'Works on every Claude plan. Free plans can add one.'
              : undefined
        }
      />
    </div>
  );
}

const WHERE: Record<string, string> = {
  stripe: 'Stripe → Developers → Webhooks → Add endpoint',
  razorpay: 'Razorpay → Accounts & Settings → Webhooks → + Add New Webhook',
  lemonsqueezy: 'Lemon Squeezy → Settings → Webhooks → +',
  paddle: 'Paddle → Developer tools → Notifications → New destination',
  polar: 'Polar → Settings → Webhooks → Add endpoint',
  dodo: 'Dodo Payments → Developer → Webhooks → Add endpoint',
  cashfree: 'Cashfree → Developers → Webhooks → Add webhook endpoint',
  shopify: 'Shopify admin → Settings → Notifications → Webhooks → Create webhook (JSON)',
  woocommerce: 'WordPress → Settings → RankTape (the plugin creates the webhooks for you)',
};

const OPEN: Record<string, string> = {
  stripe: 'https://dashboard.stripe.com/webhooks',
  razorpay: 'https://dashboard.razorpay.com/app/webhooks',
  lemonsqueezy: 'https://app.lemonsqueezy.com/settings/webhooks',
  paddle: 'https://vendors.paddle.com/notifications',
  polar: 'https://polar.sh/dashboard',
  dodo: 'https://app.dodopayments.com',
  cashfree: 'https://merchant.cashfree.com',
  shopify: 'https://admin.shopify.com',
};

const OWN = 'own-backend';

function dotFor(i?: Integration): string {
  if (!i) return '';
  if (i.status === 'ok') return 'bg-[var(--neon-2)]';
  if (i.status === 'error') return 'bg-down-bad';
  return 'bg-warning';
}

interface PaymentData {
  integrations: Integration[];
  providers: Provider[];
  revenueSource: string;
}

export function PaymentGrid({
  base,
  me,
  currency,
  seen = [],
  readOnly = false,
}: {
  base: string;
  me: Me | null;
  currency: string;
  seen?: string[];
  readOnly?: boolean;
}) {
  const q = useData<PaymentData>(`${base}/integrations`);
  const [open, setOpen] = useState<string | null>(() =>
    readOnly ? null : new URLSearchParams(window.location.search).get('pay'),
  );
  useLiveEvent<{ type: string }>(base, 'setup', (e) => e.type === 'integration' && q.reload());
  useLiveEvent(base, 'open', () => q.reload());
  const d = q.data;
  if (!d) return <div className="grid h-60 place-items-center text-muted">{q.error ?? <Spinner />}</div>;
  const byProvider = new Map(d.integrations.map((i) => [i.provider, i]));
  const providers = [...d.providers].sort((a, b) => Number(seen.includes(b.id)) - Number(seen.includes(a.id)));
  const provider = open ? d.providers.find((p) => p.id === open) : undefined;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {providers.map((p) => {
          const i = byProvider.get(p.id);
          const face = (
            <>
              <span className="grid h-11 place-items-center">
                <BrandIcon name={p.name} size={p.name === 'WooCommerce' ? 84 : 44} />
              </span>
              <span className="flex max-w-full items-center gap-2 text-[16px] font-medium">
                <span className="truncate">{p.name}</span>
                {i && (
                  <i
                    className={`h-[7px] w-[7px] shrink-0 rounded-full ${dotFor(i)}`}
                    aria-label={
                      i.status === 'ok' ? 'Receiving' : i.status === 'error' ? 'Not working' : 'Nothing received yet'
                    }
                    title={
                      i.status === 'ok'
                        ? `Last event ${timeAgo(i.last_event_at)}`
                        : i.status === 'error'
                          ? 'Not working'
                          : 'Nothing received yet'
                    }
                  />
                )}
              </span>
            </>
          );
          return readOnly ? (
            <div
              key={p.id}
              className="relative flex flex-col items-center gap-3.5 rounded-[16px] bg-surface px-3 pb-6 pt-7"
            >
              {face}
            </div>
          ) : (
            <button
              key={p.id}
              type="button"
              onClick={() => setOpen(p.id)}
              className="tile press relative flex flex-col items-center gap-3.5 rounded-[16px] px-3 pb-6 pt-7"
            >
              {face}
            </button>
          );
        })}
        {!readOnly && (
          <button
            type="button"
            onClick={() => setOpen(OWN)}
            className="tile press col-span-2 flex items-center justify-center gap-3 rounded-[16px] px-3 py-5 sm:col-span-3"
          >
            <Icon name="code" size={22} className="text-muted" />
            <span className="text-[16px] font-medium">Your own backend</span>
          </button>
        )}
      </div>
      {provider && (
        <PaymentSheet
          base={base}
          me={me}
          provider={provider}
          integration={byProvider.get(provider.id)}
          onClose={() => {
            setOpen(null);
            setParam('pay', null);
          }}
          onChange={q.reload}
        />
      )}
      {open === OWN && <OwnBackendSheet base={base} me={me} currency={currency} onClose={() => setOpen(null)} />}
    </>
  );
}

function Silent({
  provider,
  since,
  tried,
  testButton = true,
}: {
  provider: string;
  since: number;
  tried?: number | null;
  testButton?: boolean;
}) {
  const days = Math.floor((Date.now() - since) / 86_400_000);
  const retrying = tried && Date.now() - tried < 3 * 86_400_000 ? tried : null;
  return (
    <div>
      <div className="flex items-center gap-2.5 text-[17px] font-medium">
        <i className="ml-1 h-[8px] w-[8px] shrink-0 rounded-full bg-warning" aria-hidden />
        Nothing from {provider} yet
      </div>
      <p className="tnum mt-2 text-[16px] text-ink-2">
        Waiting since {shortDate(since)}
        {days >= 1 ? ` (${days} ${days === 1 ? 'day' : 'days'})` : ''}. No sale and no test event has arrived.
      </p>
      {retrying && (
        <p className="mt-2 text-[16px] text-ink-2">
          {provider} tried to send a payment {timeAgo(retrying)}. It sends it again by itself, and it shows here on the
          next try.
        </p>
      )}
      <p className="mt-2 text-sm text-muted">
        {days >= 2
          ? `If you sold anything since then, ${provider} isn't sending to us. In ${provider}, open Webhooks, check our address is there (Webhook details, below), and ${testButton ? 'send a test event' : 'pay once on your site in Test mode'}. This turns green the moment it arrives.`
          : testButton
            ? `Send a test event from ${provider} to see it work now. This turns green the moment it arrives, and test events never count as sales.`
            : `${provider} has no test button: pay once on your site in Test mode to see it work now. Test payments never count as sales.`}
      </p>
    </div>
  );
}

function PaymentSheet({
  base,
  me,
  provider,
  integration: i,
  onClose,
  onChange,
}: {
  base: string;
  me: Me | null;
  provider: Provider;
  integration?: Integration;
  onClose: () => void;
  onChange: () => void;
}) {
  const [details, setDetails] = useState(false);
  const [ai, setAi] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const [generatedTest, setGeneratedTest] = useState<string | null>(null);
  const woo = provider.id === 'woocommerce';
  const linked = Boolean(i?.store);
  const [back] = useState<'1' | '0' | null>(() => {
    const q = new URLSearchParams(window.location.search);
    return woo && q.get('wc') === 'back' ? (q.get('success') === '1' ? '1' : '0') : null;
  });
  const [finishing, setFinishing] = useState(back === '1');
  const [plugin, setPlugin] = useState(false);
  const finish = async () => {
    setFinishing(true);
    await attempt(() => send('POST', `${base}/integrations/woocommerce/finish`));
    onChange();
    setFinishing(false);
  };
  useEffect(() => {
    if (back === null) return;
    setParams({ wc: null, success: null, user_id: null });
    if (back === '1') void finish();
  }, []);
  const connected = i?.status === 'ok';
  const failing = i?.status === 'error';
  const needsSecret = Boolean(i && !i.has_secret);
  const state = connected
    ? 'live'
    : failing || i?.store?.problem
      ? 'bad'
      : finishing || i?.has_secret
        ? 'waiting'
        : 'idle';

  const start = async () => {
    setStarting(true);
    await attempt(async () => {
      const r = await send<{ secret?: string; testSecret?: string }>(
        'POST',
        `${base}/integrations`,
        provider.weCanGenerateSecret ? { provider: provider.id, generate: true } : { provider: provider.id },
      );
      if (r.secret) setGenerated(r.secret);
      if (r.testSecret) setGeneratedTest(r.testSecret);
      onChange();
    });
    setStarting(false);
  };

  return (
    <Modal open onClose={onClose} title={provider.name} width={560}>
      <div className="py-2">
        <Wire left={<BrandIcon name={provider.name} size={38} />} state={state} />
      </div>

      {back === '0' && !connected && (
        <p className="mt-4 text-[16px] text-ink-2">You pressed Deny on your store, so nothing was connected.</p>
      )}

      {!i ? (
        <div className="mt-5">
          <p className="text-[16px] text-muted">
            Sales from {provider.name} show up here, each one matched to the visit that brought it. Nothing changes in
            your checkout.
          </p>
          {woo ? (
            <>
              <div className="mt-4">
                <WooConnect base={base} />
              </div>
              <button
                type="button"
                onClick={() => void start()}
                disabled={starting}
                className="press mt-5 text-[16px] font-medium text-muted hover:text-ink"
              >
                Use the RankTape plugin instead
              </button>
            </>
          ) : (
            <Button className="mt-4" variant="primary" loading={starting} onClick={() => void start()}>
              Connect {provider.name}
            </Button>
          )}
        </div>
      ) : woo && (linked || finishing) && !connected ? (
        <div className="mt-4">
          <StoreSteps base={base} link={i.store ?? null} finishing={finishing} onRetry={() => void finish()} />
        </div>
      ) : (
        <div className="mt-4">
          {connected ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 text-[20px] font-semibold tracking-[-0.015em]">
                <span className="arrive grid h-7 w-7 place-items-center rounded-full bg-[var(--neon-2)] text-black">
                  <Icon name="check" size={16} strokeWidth={2.5} />
                </span>
                {i.test_only || (i.events_received === 0 && i.last_test) ? 'Test mode works' : 'Connected'}
              </div>
              <span className="tnum text-sm text-muted">{arrivedLine(i)}</span>
            </div>
          ) : failing ? (
            <p className="text-[16px] text-down-bad">{i.last_error ?? 'The last event could not be read.'}</p>
          ) : i.has_secret ? (
            <Silent
              provider={provider.name}
              since={i.waiting_since ?? i.created_at}
              tried={i.last_attempt_at}
              testButton={!provider.testWebhook}
            />
          ) : (
            <div>
              <div className="text-[17px] font-medium">One thing left</div>
              {i.last_attempt_at && (
                <p className="mt-1 text-sm text-muted">
                  {provider.name} already tried to send a payment {timeAgo(i.last_attempt_at)}. It keeps retrying for a
                  while, so finish this and it counts.
                </p>
              )}
            </div>
          )}

          {connected && i.ignored && (
            <p className="mt-3 flex gap-2.5 text-[16px] text-ink-2">
              <i className="mt-[9px] h-[7px] w-[7px] shrink-0 rounded-full bg-warning" aria-hidden />
              {i.ignored.fix}
            </p>
          )}

          {provider.testWebhook ? (
            !connected || failing || generated || i.test_only ? (
              <div className="mt-5">
                <ModeSteps
                  base={base}
                  provider={provider}
                  integration={i}
                  made={{ live: generated, test: generatedTest }}
                />
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setDetails((d) => !d)}
                  aria-expanded={details}
                  className="press mt-5 flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
                >
                  Webhook details
                  <Icon
                    name="chevronDown"
                    size={14}
                    className={`transition-transform ${details ? 'rotate-180' : ''}`}
                  />
                </button>
                {details && (
                  <div className="mt-4">
                    <ModeSteps
                      base={base}
                      provider={provider}
                      integration={i}
                      made={{ live: generated, test: generatedTest }}
                    />
                  </div>
                )}
              </>
            )
          ) : linked ? (
            i.store && (
              <p className="mt-4 text-sm text-muted">
                RankTape made its webhooks in {new URL(i.store.url).host}: WooCommerce → Settings → Advanced → Webhooks.
              </p>
            )
          ) : woo && !connected ? (
            <>
              <div className="mt-5">
                <WooConnect base={base} />
              </div>
              <button
                type="button"
                onClick={() => setPlugin((x) => !x)}
                aria-expanded={plugin}
                className="press mt-5 flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
              >
                Or use the RankTape plugin
                <Icon name="chevronDown" size={14} className={`transition-transform ${plugin ? 'rotate-180' : ''}`} />
              </button>
              {plugin && (
                <div className="mt-4">
                  <ConnectSteps
                    base={base}
                    provider={provider}
                    integration={i}
                    generated={generated}
                    onGenerated={setGenerated}
                    onChange={onChange}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              {(needsSecret || failing || generated) && (
                <div className="mt-5">
                  <ConnectSteps
                    base={base}
                    provider={provider}
                    integration={i}
                    generated={generated}
                    onGenerated={setGenerated}
                    onChange={onChange}
                  />
                </div>
              )}

              {!needsSecret && !failing && !generated && (
                <>
                  <button
                    type="button"
                    onClick={() => setDetails((d) => !d)}
                    aria-expanded={details}
                    className="press mt-5 flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
                  >
                    Webhook details
                    <Icon
                      name="chevronDown"
                      size={14}
                      className={`transition-transform ${details ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {details && (
                    <div className="mt-4">
                      <ConnectSteps
                        base={base}
                        provider={provider}
                        integration={i}
                        generated={null}
                        onGenerated={setGenerated}
                        onChange={onChange}
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}

      {!connected && (
        <>
          <button
            type="button"
            onClick={() => setAi((x) => !x)}
            aria-expanded={ai}
            className="press mt-5 flex items-center gap-1.5 text-[16px] font-medium text-muted hover:text-ink"
          >
            Or let your AI do it
            <Icon name="chevronDown" size={14} className={`transition-transform ${ai ? 'rotate-180' : ''}`} />
          </button>
          {ai && (
            <div className="step-in mt-3">
              <AskYourAi
                line={agentLine(me?.features, `pay ${provider.id}`)}
                hint="For an AI that works on your website's code. This updates the second it's done."
              />
            </div>
          )}
        </>
      )}

      {i && (
        <button
          type="button"
          onClick={() => setConfirm(true)}
          className="press mt-6 block text-[16px] font-medium text-down-bad"
        >
          Disconnect
        </button>
      )}
      <Confirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Disconnect ${provider.name}?`}
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (!i) return;
          if (await attempt(() => send('DELETE', `${base}/integrations/${i.id}`), 'Disconnected')) {
            onChange();
            onClose();
          }
        }}
      >
        {linked
          ? "New payments stop arriving, and we take our webhooks out of your store. Payments already recorded stay in your reports. To remove RankTape's key too: WooCommerce → Settings → Advanced → REST API."
          : `New payments stop arriving. Payments already recorded stay in your reports. Remove the webhook in ${provider.name} too.`}
      </Confirm>
    </Modal>
  );
}

function arrivedLine(i: Integration): string {
  if (i.events_received > 0)
    return `${compact(i.events_received)} ${i.events_received === 1 ? 'payment' : 'payments'} · last ${timeAgo(i.last_event_at)}`;
  const t = i.last_test;
  if (t)
    return `Test${t.amount !== null && t.currency ? ` ${money(t.amount, t.currency)}` : ''} arrived ${timeAgo(t.at)} · never counts`;
  if (i.store?.reached_at) return `Your store reached RankTape ${timeAgo(i.store.reached_at)} · no sale yet`;
  return `Reaching RankTape · no sale yet`;
}

function WooConnect({ base, store: typed = '' }: { base: string; store?: string }) {
  const [store, setStore] = useState(typed);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const go = async () => {
    setBusy(true);
    setProblem('');
    try {
      const r = await send<{ approve_url: string }>('POST', `${base}/integrations/woocommerce/start`, { store });
      window.location.assign(r.approve_url);
      return;
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <label htmlFor="woo-store" className="text-[16px] font-medium">
        Your store's address
      </label>
      <div className="mt-2 flex gap-2">
        <Input
          id="woo-store"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="shop.example.com"
          value={store}
          onChange={(e) => setStore(e.target.value)}
        />
        <Button type="submit" variant="primary" loading={busy} disabled={store.trim().length < 4}>
          Connect
        </Button>
      </div>
      {problem ? (
        <p className="mt-2 text-sm text-down-bad">{problem}</p>
      ) : (
        <p className="mt-2 text-sm text-muted">
          Your store asks you to approve RankTape. Press Approve, and you come back here connected.
        </p>
      )}
    </form>
  );
}

function StoreSteps({
  base,
  link,
  finishing,
  onRetry,
}: {
  base: string;
  link: StoreLink | null;
  finishing: boolean;
  onRetry: () => void;
}) {
  if (link?.problem && !finishing) {
    return (
      <div className="step-in">
        <p className="flex gap-2.5 text-[16px] text-ink-2">
          <i className="mt-[9px] h-[7px] w-[7px] shrink-0 rounded-full bg-down-bad" aria-hidden />
          {link.problem.text}
        </p>
        {link.problem.fix === 'again' ? (
          <Button className="mt-4" variant="primary" onClick={onRetry}>
            Try again
          </Button>
        ) : (
          <div className="mt-4">
            <WooConnect base={base} store={new URL(link.url).host} />
          </div>
        )}
      </div>
    );
  }
  const steps: Array<[string, boolean]> = [
    ['Your store gave RankTape a key', Boolean(link)],
    ['Webhooks made in your store', Boolean(link?.webhooks)],
    ['Your store reached RankTape', Boolean(link?.reached_at)],
  ];
  const at = steps.findIndex(([, done]) => !done);
  return (
    <ol className="space-y-3" aria-live="polite">
      {steps.map(([words, done], n) => (
        <li
          key={words}
          className={`flex items-center gap-3 text-[16px] ${done || n === at ? 'text-ink' : 'text-faint'}`}
        >
          <span className="grid h-6 w-6 shrink-0 place-items-center">
            {done ? (
              <span className="arrive grid h-6 w-6 place-items-center rounded-full bg-[var(--neon-2)] text-black">
                <Icon name="check" size={14} strokeWidth={2.5} />
              </span>
            ) : n === at && finishing ? (
              <Spinner />
            ) : (
              <i className="h-[7px] w-[7px] rounded-full bg-current opacity-40" aria-hidden />
            )}
          </span>
          {words}
        </li>
      ))}
      {!finishing && link?.webhooks && !link.reached_at && (
        <li className="pl-9 text-sm text-muted">
          Your store hasn't reached us yet. It shows here with your next paid order.
        </li>
      )}
    </ol>
  );
}

const TEST_PAY: Record<string, string> = {
  razorpay: 'Card 4100 2800 0000 1007, any future date, any CVV.',
};
const TEST_OTP: Record<string, string> = { razorpay: '754081' };

function ModeSteps({
  base,
  provider,
  integration: i,
  made,
}: {
  base: string;
  provider: Provider;
  integration: Integration;
  made: { live: string | null; test: string | null };
}) {
  const [mode, setMode] = useState<'test' | 'live'>(() =>
    i.test_events > 0 || i.events_received > 0 ? 'live' : 'test',
  );
  const [kept, setKept] = useState<{ secret: string | null; testSecret: string | null } | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (made.live || made.test || !i.secret_we_made) return;
    let gone = false;
    getJSON<{ secret: string | null; testSecret: string | null }>(`${base}/integrations/${i.id}/secret`)
      .then((r) => !gone && setKept(r))
      .catch((e: Error) => !gone && setProblem(e.message));
    return () => {
      gone = true;
    };
  }, [base, i.id, i.secret_we_made, made.live, made.test]);
  const secret = mode === 'test' ? (made.test ?? kept?.testSecret ?? null) : (made.live ?? kept?.secret ?? null);
  const box = (label: string, body: ReactNode) => (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[132px_1fr] sm:items-center sm:gap-3">
      <span className="text-[15px] text-muted">{label}</span>
      <div className="min-w-0">{body}</div>
    </div>
  );
  const step = (n: number, title: ReactNode, body?: ReactNode) => (
    <li className="flex gap-3">
      <span className="tnum mt-px w-4 shrink-0 text-[16px] font-medium text-faint">{n}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[16px] font-medium">{title}</div>
        {body && <div className="mt-2.5">{body}</div>}
      </div>
    </li>
  );
  const name = provider.name;
  const modeWord = mode === 'test' ? 'Test mode' : 'Live mode';
  return (
    <div className="step-in">
      <Tabs
        value={mode}
        options={[
          ['test', 'Test mode'],
          ['live', 'Live mode'],
        ]}
        onChange={setMode}
      />
      <ol className="mt-5 space-y-5">
        {step(
          1,
          <>
            In {name}, switch to {modeWord}, then open Webhooks
          </>,
          <>
            <p className="text-[15px] text-muted">{WHERE[provider.id]}</p>
            {OPEN[provider.id] && (
              <a
                href={OPEN[provider.id]}
                target="_blank"
                rel="noreferrer"
                className="press mt-1.5 inline-flex items-center gap-1.5 text-[16px] font-medium text-ink underline underline-offset-2"
              >
                Open {name}
                <Icon name="external" size={14} />
              </a>
            )}
          </>,
        )}
        {step(
          2,
          'Fill in its form',
          <div className="space-y-3">
            {box('Webhook URL', <CopyField value={i.webhook_url} />)}
            {box(
              'Secret',
              secret ? (
                <CopyField value={secret} />
              ) : i.secret_we_made && !kept && !problem ? (
                <span className="text-[15px] text-muted">Loading…</span>
              ) : kept && (mode === 'live' ? i.has_secret : i.has_test_secret) ? (
                <span className="text-[15px] text-ink-2">Saved. It's the one you chose, so only you have it.</span>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void attempt(async () => {
                        const r = await send<{ secret?: string; testSecret?: string }>('POST', `${base}/integrations`, {
                          provider: provider.id,
                          generate: true,
                        });
                        setKept({ secret: r.secret ?? null, testSecret: r.testSecret ?? null });
                      })
                    }
                  >
                    Show the secret
                  </Button>
                  {problem && <p className="mt-2 text-[15px] text-down-bad">{problem}</p>}
                </>
              ),
            )}
            {box('Alert Email', <span className="text-[15px] text-ink-2">Yours, so {name} can warn you</span>)}
            {box(
              'Active Events',
              <div className="flex flex-wrap gap-1.5">
                {provider.events.map((e) => (
                  <span key={e} className="rounded-[8px] bg-surface px-2 py-0.5 font-mono text-[15px]">
                    {e}
                  </span>
                ))}
              </div>,
            )}
          </div>,
        )}
        {step(
          3,
          'Create Webhook',
          mode === 'test' && TEST_OTP[provider.id] ? (
            <p className="text-[15px] text-muted">Asked for a code? In Test mode it's {TEST_OTP[provider.id]}.</p>
          ) : (
            <p className="text-[15px] text-muted">{name} sends you a code to confirm.</p>
          ),
        )}
        {step(
          4,
          mode === 'test' ? 'Pay once on your site' : 'Your next sale shows here',
          mode === 'test' ? (
            <p className="text-[15px] text-muted">
              {TEST_PAY[provider.id] ?? ''} It shows here the second it arrives, and never counts as a sale.
            </p>
          ) : (
            <p className="text-[15px] text-muted">Each one matched to the visit that brought it.</p>
          ),
        )}
      </ol>
    </div>
  );
}

const NOTHING_TO_ADD = new Set(['stripe', 'dodo', 'polar', 'lemonsqueezy']);

function ConnectSteps({
  base,
  provider,
  integration: i,
  generated,
  onGenerated,
  onChange,
}: {
  base: string;
  provider: Provider;
  integration: Integration;
  generated: string | null;
  onGenerated: (secret: string) => void;
  onChange: () => void;
}) {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [exact, setExact] = useState(false);
  const save = async () => {
    setBusy(true);
    setProblem('');
    try {
      const r = await send<{ working?: boolean; problem?: string }>('POST', `${base}/integrations`, {
        provider: provider.id,
        secret,
      });
      setSecret('');
      if (r.working === false) setProblem(r.problem ?? 'That could not be checked. Try again in a minute.');
      else toast(`${provider.name} is connected and checked.`);
      onChange();
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  const step = (n: number, title: ReactNode, body: ReactNode) => (
    <li className="flex gap-3">
      <span className="tnum mt-px w-4 shrink-0 text-[16px] font-medium text-faint">{n}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[16px] font-medium">{title}</div>
        {body && <div className="mt-2">{body}</div>}
      </div>
    </li>
  );
  return (
    <>
      <ol className="step-in space-y-5">
        {step(
          1,
          `Add this address in ${provider.name}`,
          <>
            <CopyField value={i.webhook_url} />
            <p className="mt-2 text-sm text-muted">{WHERE[provider.id] ?? `Add a webhook in ${provider.name}`}</p>
            <p className="mt-1 break-words font-mono text-[15px] leading-relaxed text-muted">
              {provider.events.join(', ')}
            </p>
            {OPEN[provider.id] && (
              <a
                href={OPEN[provider.id]}
                target="_blank"
                rel="noreferrer"
                className="press mt-2 inline-flex items-center gap-1.5 text-[16px] font-medium text-ink underline underline-offset-2"
              >
                Open {provider.name}
                <Icon name="external" size={14} />
              </a>
            )}
            {!i.has_secret && (
              <p className="mt-2 text-sm text-muted">Already added, by you or your AI? Go to step 2.</p>
            )}
          </>,
        )}
        {step(
          2,
          provider.weCanGenerateSecret
            ? `Use this ${provider.secretLabel.toLowerCase()} there`
            : `Copy its ${provider.secretLabel.toLowerCase()} and paste it here`,
          generated ? (
            <>
              <CopyField value={generated} />
              <p className="mt-2 text-sm text-muted">Already saved here. You can see it again here any time.</p>
            </>
          ) : provider.weCanGenerateSecret && i.secret_we_made ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void attempt(async () => {
                  const r = await getJSON<{ secret: string | null }>(`${base}/integrations/${i.id}/secret`);
                  if (r.secret) onGenerated(r.secret);
                })
              }
            >
              Show the secret
            </Button>
          ) : provider.weCanGenerateSecret && !i.has_secret ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void attempt(async () => {
                  const r = await send<{ secret?: string }>('POST', `${base}/integrations`, {
                    provider: provider.id,
                    generate: true,
                  });
                  if (r.secret) onGenerated(r.secret);
                  onChange();
                })
              }
            >
              Create a secret
            </Button>
          ) : (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <Input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={i.has_secret ? 'Saved. Paste to replace it' : provider.secretLabel}
                autoComplete="off"
              />
              <Button type="submit" variant="primary" loading={busy} disabled={secret.trim().length < 8}>
                {i.has_secret ? 'Replace' : 'Connect'}
              </Button>
            </form>
          ),
        )}
      </ol>
      {problem && <p className="mt-3 text-sm text-down-bad">{problem}</p>}
      {NOTHING_TO_ADD.has(provider.id) && (
        <p className="mt-5 text-[16px]">That's the whole setup. Each sale finds its visit by itself.</p>
      )}
      <button
        type="button"
        onClick={() => setExact((x) => !x)}
        aria-expanded={exact}
        className={`press flex items-center gap-1.5 text-[15px] text-muted hover:text-ink ${NOTHING_TO_ADD.has(provider.id) ? 'mt-1.5' : 'mt-5'}`}
      >
        {NOTHING_TO_ADD.has(provider.id)
          ? 'A payment form of your own?'
          : 'Sales match their visits by themselves. For developers: make it exact'}
        <Icon name="chevronDown" size={13} className={`transition-transform ${exact ? 'rotate-180' : ''}`} />
      </button>
      {exact && (
        <div className="step-in mt-2">
          <p className="text-sm text-muted">{provider.refHow}</p>
          {REF_CODE[provider.id] && (
            <div className="mt-2">
              <CodeBlock code={REF_CODE[provider.id]!} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

function OwnBackendSheet({
  base,
  me,
  currency,
  onClose,
}: {
  base: string;
  me: Me | null;
  currency: string;
  onClose: () => void;
}) {
  const app = me?.features?.appUrl ?? window.location.origin;
  return (
    <Modal open onClose={onClose} title="Your own backend" width={620}>
      <CodeBlock
        code={`curl -X POST ${app}${base}/payments \\
  -H "Authorization: Bearer omh_YOUR_WRITE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"txId":"order_1001","amount":29,"currency":"${currency}","ref":"<ranktape.ref() from the browser>"}'`}
      />
      <p className="mt-3 text-sm text-muted">Make a key in Settings → Connect AI.</p>
    </Modal>
  );
}
