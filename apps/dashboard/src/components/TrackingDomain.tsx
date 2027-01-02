import { useEffect, useState, type ReactNode } from 'react';
import { send, toast, useData } from '../api';
import { useApp } from '../context';
import { compact, timeAgo } from '../format';
import { Icon } from './icons';
import { BrandIcon, LogoTile, SiteIcon, hasBrand, knownDomainFor } from './logos';
import { Button, CodeBlock, Confirm, LiveDot, Spinner, useCopy } from './ui';

/**
 * A site's own tracking domain: add one record at the domain provider and ad blockers that block analytics
 * services stop hiding visitors. Everything else happens by itself, and this card watches it.
 */

interface OwnDomain {
  hostname: string;
  status: 'dns' | 'ssl' | 'active' | 'error';
  detail: string;
  since: number;
  checked_at: number | null;
  active_at: number | null;
  last_hit_at: number | null;
  hits_today: number;
  record: { type: string; name: string; value: string };
  snippet: string;
  snippet_attribution: string;
  script_src: string;
  api: string;
}

export interface ProxyView {
  available: boolean;
  blocked_reason: string | null;
  root: string;
  target: string;
  suggestion: string;
  domain: OwnDomain | null;
}

/** Where to add the record, for the providers most people use. */
const PROVIDERS: Array<[string, string]> = [
  [
    'Cloudflare',
    'DNS → Records → Add record. Then click the orange cloud so it turns grey (DNS only). This part matters.',
  ],
  ['GoDaddy', 'My Products → your domain → DNS → Add New Record.'],
  ['Namecheap', 'Domain List → Manage → Advanced DNS → Add New Record. "Host" is the Name.'],
  ['Hostinger', 'Domains → your domain → DNS / Nameservers → Add Record. "Points to" is the Value.'],
  [
    'Squarespace',
    'Domains → your domain → DNS → Custom records → Add record. "Host" is the Name, "Data" is the Value.',
  ],
  ['Vercel', "Domains → your domain → Add DNS record. Only if your domain uses Vercel's nameservers."],
  ['Netlify', 'Domains → your domain → Add new record. Only if your domain uses Netlify DNS.'],
  ['Route 53', 'Hosted zones → your domain → Create record. "Record name" is the Name.'],
];

function ProviderLogo({ name, size = 17 }: { name: string; size?: number }) {
  if (hasBrand(name)) return <BrandIcon name={name} size={size} />;
  return <SiteIcon domain={knownDomainFor(name) ?? ''} size={size} />;
}

export function TrackingDomainCard({ attribution = false }: { attribution?: boolean }) {
  const { base, isAdmin } = useApp();
  const [fast, setFast] = useState(false);
  const q = useData<ProxyView>(`${base}/proxy`, fast ? 6000 : 60_000);
  const d = q.data?.domain;
  const waiting = Boolean(d && d.status !== 'active');

  useEffect(() => setFast(waiting), [waiting]);

  // While someone is setting this up, keep looking so the status flips as soon as the record is seen.
  useEffect(() => {
    if (!waiting || !isAdmin) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void send('POST', `${base}/proxy/check`).then(q.reload, () => {});
    }, 15_000);
    return () => clearInterval(t);
  }, [waiting, isAdmin, base, q.reload]);

  if (!q.data)
    return q.error ? null : (
      <section className="card grid h-40 place-items-center text-muted">
        <Spinner />
      </section>
    );
  if (!q.data.available) return null;

  return (
    <section className="card relative overflow-hidden p-4 sm:p-5">
      <div className="relative">
        {d ? (
          <Connected view={q.data} d={d} attribution={attribution} onChange={q.reload} canChange={isAdmin} />
        ) : (
          <Start view={q.data} onChange={q.reload} canChange={isAdmin} />
        )}
      </div>
    </section>
  );
}

// before: pick a name

function Start({ view, onChange, canChange }: { view: ProxyView; onChange: () => void; canChange: boolean }) {
  const { base } = useApp();
  const [name, setName] = useState(view.suggestion);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await send('PUT', `${base}/proxy`, { hostname: name });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <>
      <h3 className="text-[20px] font-semibold tracking-[-0.02em]">Stop ad blockers hiding your visitors</h3>
      <Blocked host={view.blocked_reason ? 'your own domain' : `${name.trim() || view.suggestion}.${view.root}`} />
      {view.blocked_reason ? (
        <p className="mt-4 text-sm text-muted">{view.blocked_reason}</p>
      ) : canChange ? (
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="flex min-w-0 flex-1 items-center overflow-hidden rounded-lg bg-hover focus-within:border-line-strong">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Name for your tracking domain"
                spellCheck={false}
                autoCapitalize="off"
                style={{ width: `calc(${Math.max(name.length, 1)}ch + 14px)` }}
                className="h-10 max-w-[60%] shrink-0 bg-transparent pl-3 font-mono text-sm font-medium outline-none"
              />
              <span className="min-w-0 truncate pr-3 font-mono text-sm text-muted">.{view.root}</span>
            </div>
            <Button type="submit" variant="primary" loading={busy} className="h-10 shrink-0">
              Continue
            </Button>
          </div>
          {error && <p className="mt-2 text-[15px] text-down-bad">{error}</p>}
        </form>
      ) : (
        <p className="mt-4 text-sm text-muted">Ask an admin of this workspace to set this up.</p>
      )}
    </>
  );
}

/** The whole idea, as a picture: block lists know our address, but not one on your own domain. */
function Blocked({ host }: { host: string }) {
  return (
    <div className="mt-3 space-y-1.5 text-[15px]">
      <div className="flex items-center gap-2 text-muted">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-hover">
          <Icon name="x" size={11} />
        </span>
        <span className="line-through decoration-faint">analytics service</span>
        <span className="text-xs">blocked</span>
      </div>
      <div className="flex items-center gap-2">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-s1 text-on-s1">
          <Icon name="check" size={11} />
        </span>
        <span className="min-w-0 truncate font-medium">{host}</span>
        <span className="shrink-0 text-xs text-muted">part of your site</span>
      </div>
    </div>
  );
}

// after: the record, the steps, the result

const STEPS = ['Add record', 'Secure', 'Working'];

function stepOf(d: OwnDomain): number {
  if (d.status === 'active') return 2;
  if (d.status === 'dns') return 0;
  return 1;
}

function Stepper({ step, stuck }: { step: number; stuck: boolean }) {
  return (
    <ol className="flex items-start">
      {STEPS.map((label, i) => {
        const done = i < step || (i === step && step === 2);
        const now = i === step && !done;
        return (
          <li
            key={label}
            className="flex min-w-0 flex-1 flex-col items-center last:flex-none"
            style={i === STEPS.length - 1 ? { width: 72 } : undefined}
          >
            <div className="flex w-full items-center">
              <span
                className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-[15px] font-semibold ${done ? 'bg-s1 text-on-s1' : now ? (stuck ? 'bg-down-bad text-white' : 'bg-s1/10') : 'bg-hover text-faint'} ${i === STEPS.length - 1 ? 'mx-auto' : ''}`}
              >
                {done ? <Icon name="check" size={14} /> : i + 1}
              </span>
              {i < STEPS.length - 1 && (
                <span className={`mx-1.5 h-[2px] flex-1 rounded-full ${i < step ? 'bg-s1' : 'bg-line'}`} />
              )}
            </div>
            <span
              className={`mt-1.5 w-full truncate text-[15px] ${i === STEPS.length - 1 ? 'text-center' : ''} ${done || now ? 'font-medium' : 'text-muted'}`}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function RecordCell({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  const [copied, copy] = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(value)}
      className={`press group flex min-w-0 flex-col rounded-xl bg-[var(--sunken)] px-3 py-2 text-left ${wide ? 'sm:flex-1' : ''}`}
      title="Copy"
    >
      <span className="flex items-center justify-between gap-2 text-[15px] text-muted">
        {label}
        <span className={copied ? 'text-up-good' : 'opacity-50 group-hover:opacity-100'}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
        </span>
      </span>
      <span className="mt-0.5 break-all font-mono text-[16px] font-medium">{value}</span>
    </button>
  );
}

function Connected({
  view,
  d,
  attribution,
  onChange,
  canChange,
}: {
  view: ProxyView;
  d: OwnDomain;
  attribution: boolean;
  onChange: () => void;
  canChange: boolean;
}) {
  const { base } = useApp();
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const check = async () => {
    setChecking(true);
    try {
      await send('POST', `${base}/proxy/check`);
      onChange();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setChecking(false);
  };
  const stuck = d.status === 'error' || (d.status === 'dns' && Boolean(d.detail));
  const tipText = PROVIDERS.find(([n]) => n === tip)?.[1];

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-muted">Your own tracking domain</div>
          <div className="truncate text-[17px] font-semibold tracking-[-0.01em]">{d.hostname}</div>
        </div>
        {canChange && (
          <button
            type="button"
            onClick={() => setRemoving(true)}
            className="press rounded-full px-2 py-1 text-xs text-muted hover:bg-hover hover:text-ink"
          >
            Remove
          </button>
        )}
      </header>

      <div className="mt-4">
        <Stepper step={stepOf(d)} stuck={stuck} />
      </div>

      {d.status === 'active' ? (
        <Working d={d} attribution={attribution} />
      ) : (
        <>
          {d.status === 'dns' && (
            <div className="mt-4">
              <div className="flex flex-col gap-2 sm:flex-row">
                <RecordCell label="Type" value={d.record.type} />
                <RecordCell label="Name" value={d.record.name} />
                <RecordCell label="Value" value={d.record.value} wide />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {PROVIDERS.map(([name]) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setTip(tip === name ? null : name)}
                    aria-pressed={tip === name}
                    title={name}
                    aria-label={name}
                    className={`press rounded-xl p-1 ${tip === name ? 'bg-hover-strong' : ''}`}
                  >
                    <LogoTile size={32}>
                      <ProviderLogo name={name} size={16} />
                    </LogoTile>
                  </button>
                ))}
                <span className="pl-1 text-xs text-muted">{tip ? tip : 'Where is my domain?'}</span>
              </div>
              {tipText && <p className="mt-2 rounded-lg bg-hover px-3 py-2 text-[15px] text-ink-2">{tipText}</p>}
            </div>
          )}

          <div
            className={`mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl p-3 text-[15px] ${stuck ? 'bg-down-bad/10' : 'bg-[var(--sunken)]'}`}
          >
            <span className="shrink-0">
              <LiveDot on={!stuck} />
            </span>
            <div className="min-w-[180px] flex-1">
              <div className="font-medium">
                {d.detail ||
                  (d.status === 'dns'
                    ? `Looking for your record. Usually 1 to 10 minutes.`
                    : d.status === 'ssl'
                      ? 'Record found. Getting your certificate. Usually a few minutes.'
                      : 'Something needs a look.')}
              </div>
              {d.checked_at && (
                <div className="mt-0.5 text-xs text-muted">
                  Checked {timeAgo(d.checked_at)}. Keeps checking by itself, you can close this.
                </div>
              )}
            </div>
            {canChange && (
              <Button size="sm" variant="ghost" icon="refresh" loading={checking} onClick={() => void check()}>
                Check now
              </Button>
            )}
          </div>
        </>
      )}

      <Confirm
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Stop using ${d.hostname}?`}
        confirmLabel="Remove"
        onConfirm={async () => {
          try {
            await send('DELETE', `${base}/proxy`);
            onChange();
          } catch (e) {
            toast((e as Error).message, 'bad');
          }
        }}
      >
        {d.active_at ? (
          <p>
            Put your old tag back on your site first. A tag still using {d.hostname} stops counting visitors the moment
            you remove this.
          </p>
        ) : (
          <p>You can set it up again at any time.</p>
        )}
        <p>You can delete the record at {view.root}'s domain provider afterwards.</p>
      </Confirm>
    </>
  );
}

function Working({ d, attribution }: { d: OwnDomain; attribution: boolean }) {
  const inUse = Boolean(d.last_hit_at);
  const line = (a: ReactNode, b: ReactNode) => (
    <div>
      <div className="num text-[34px]">{a}</div>
      <div className="mt-0.5 text-xs text-muted">{b}</div>
    </div>
  );
  return (
    <div className="mt-4">
      {inUse ? (
        <div className="flex flex-wrap items-end gap-8">
          {line(compact(d.hits_today), 'hits through your domain today')}
          {line(timeAgo(d.last_hit_at), 'last one')}
        </div>
      ) : (
        <>
          <p className="rounded-xl bg-s1 px-3 py-2.5 text-[16px] font-medium text-on-s1">
            Last step: replace the tag on your site with this one.
          </p>
          <div className="mt-3">
            <CodeBlock code={attribution ? d.snippet_attribution : d.snippet} wrap />
          </div>
        </>
      )}
      <p className="mt-3 text-xs text-muted">
        A few blockers look deeper (Brave, uBlock Origin on Firefox) and may still block it. Most can't.
      </p>
    </div>
  );
}
