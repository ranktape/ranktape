import { useState } from 'react';
import { attempt, send, toast, useData } from '../api';
import { useApp } from '../context';
import { compact, shortDate, timeAgo } from '../format';
import { navigate } from '../router';
import { Button, Confirm, ErrorNote, Field, Input, Progress, Seg, Spinner } from './ui';

/** What the server keeps about a PostHog connection (apps/server/src/connect/posthog.ts PosthogLink). */
interface PosthogLink {
  region: 'us' | 'eu';
  project: string;
  events: string[];
  connected_at: number;
  last_at: number | null;
  received: number;
  tied: number;
}

/**
 * Event names, comma between. PostHog names may have spaces ("Signed Up"), so only commas and new lines
 * split.
 */
const names = (s: string) => [
  ...new Set(
    s
      .split(/[,\n]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

/**
 * PostHog: the actions an owner already sends there come here too, each joined to the visit that brought the
 * person. One form to connect, and once connected, how many came and how many found their visit.
 */
export function PosthogCard() {
  const { base, isAdmin } = useApp();
  const q = useData<{ link: PosthogLink | null; onePress: boolean }>(`${base}/posthog`);
  const [byKey, setByKey] = useState(false);
  const [open, setOpen] = useState(false);
  if (!q.data)
    return (
      <section className="card grid h-48 place-items-center p-6 text-muted">
        {q.error ? <ErrorNote error={q.error} onRetry={q.reload} /> : <Spinner />}
      </section>
    );
  const link = q.data.link;
  const onePress = q.data.onePress && !byKey;
  // Not connected: what it is and one button. The form opens when somebody wants it.
  const form = !link && !onePress;
  return (
    <section className="card p-6">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.012em]">PostHog</h2>
          <p className="mt-1 text-[16px] leading-snug text-muted">Your events there, each tied to its visit.</p>
        </div>
        {link ? (
          <span className="shrink-0 text-[15px] text-muted">Connected {shortDate(link.connected_at)}</span>
        ) : form ? (
          <Button className="shrink-0 !bg-hover" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Close' : 'Connect'}
          </Button>
        ) : null}
      </div>
      <div className={form && !open ? 'hidden' : 'mt-5'}>
        {link ? (
          <Connected link={link} canChange={isAdmin} onChange={q.reload} />
        ) : onePress ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={!isAdmin} onClick={() => navigate({ view: 'grow', params: { tab: 'connect' } })}>
              Connect with one press
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setByKey(true);
                setOpen(true);
              }}
            >
              Use a key instead
            </Button>
          </div>
        ) : (
          <ConnectForm readOnly={!isAdmin} onDone={q.reload} />
        )}
      </div>
    </section>
  );
}

function Connected({ link, canChange, onChange }: { link: PosthogLink; canChange: boolean; onChange: () => void }) {
  const { base } = useApp();
  const [ask, setAsk] = useState(false);
  const share = link.received ? Math.round((link.tied / link.received) * 100) : 0;
  return (
    <div className="space-y-5">
      {link.received > 0 ? (
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="tnum text-[32px] font-semibold leading-none tracking-[-0.02em]">
              {compact(link.received)}
            </span>
            <span className="text-[16px] text-ink-2">events in 30 days · {share}% found their visit</span>
          </div>
          <div className="mt-3 max-w-[420px]">
            <Progress value={share} />
          </div>
          {link.last_at && <p className="mt-2 text-[15px] text-muted">Last one {timeAgo(link.last_at)}</p>}
        </div>
      ) : (
        <div className="flex items-center gap-2.5 text-[16px] text-ink-2">
          <i className="ml-1 h-[8px] w-[8px] shrink-0 rounded-full bg-warning" aria-hidden />
          Waiting for the first event. It comes the next time someone does one of these in PostHog.
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {link.events.map((e) => (
          <span key={e} className="rounded-[8px] bg-hover px-2.5 py-1 font-mono text-[15px]">
            {e}
          </span>
        ))}
      </div>
      <p className="text-[15px] text-muted">
        {link.region === 'eu' ? 'EU' : 'US'} cloud · project {link.project}
      </p>
      {canChange && (
        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => setAsk(true)}>
            Disconnect
          </Button>
        </div>
      )}
      <Confirm
        open={ask}
        onClose={() => setAsk(false)}
        title="Disconnect PostHog?"
        confirmLabel="Disconnect"
        onConfirm={async () => {
          let removed = true;
          const ok = await attempt(async () => {
            removed = (await send<{ removedInPosthog: boolean }>('DELETE', `${base}/posthog`)).removedInPosthog;
          });
          if (!ok) return;
          // Our side is gone either way; if PostHog didn't answer, its copy of our destination is still
          // there.
          toast(
            removed ? 'PostHog disconnected' : 'Disconnected here. Delete the "RankTape" destination in PostHog too.',
            removed ? 'good' : 'info',
          );
          setAsk(false);
          onChange();
        }}
      >
        New events stop coming. The ones already here stay.
      </Confirm>
    </div>
  );
}

/** People who can look but not change anything (the demo, some teammates) see the same form, switched off. */
function ConnectForm({ readOnly, onDone }: { readOnly: boolean; onDone: () => void }) {
  const { base } = useApp();
  const [region, setRegion] = useState<'us' | 'eu'>('us');
  const [project, setProject] = useState('');
  const [key, setKey] = useState('');
  const [events, setEvents] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = /^\d+$/.test(project.trim()) && key.trim().length > 10 && names(events).length > 0;
  return (
    <form
      className="space-y-4"
      aria-disabled={readOnly || undefined}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const ok = await attempt(
          () =>
            send('POST', `${base}/posthog`, {
              region,
              project: project.trim(),
              key: key.trim(),
              events: names(events),
            }),
          'PostHog connected',
        );
        setBusy(false);
        if (ok) onDone();
      }}
    >
      <fieldset disabled={readOnly} className="space-y-4">
        <Field label="Where your PostHog is" hint="You sign in at us.posthog.com or at eu.posthog.com.">
          <Seg role="radiogroup" aria-label="PostHog region">
            {(['us', 'eu'] as const).map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={region === r}
                aria-selected={region === r}
                onClick={() => setRegion(r)}
              >
                {r === 'us' ? 'US' : 'EU'}
              </button>
            ))}
          </Seg>
        </Field>
        <Field label="Project ID" hint="In PostHog: Settings → Project. A number.">
          <Input
            inputMode="numeric"
            autoComplete="off"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="12345"
            className="max-w-[200px]"
          />
        </Field>
        <Field
          label="Personal API key"
          hint='In PostHog: Settings → Personal API keys → Create. Give it only "Hog function: Write". We use it once to add our destination, and to remove it later.'
        >
          <Input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="phx_…"
          />
        </Field>
        <Field label="Events to send" hint="As PostHog names them, comma between. Up to 10.">
          <Input
            autoComplete="off"
            value={events}
            onChange={(e) => setEvents(e.target.value)}
            placeholder="signed_up, subscribed"
          />
        </Field>
      </fieldset>
      <div className="flex items-center justify-end gap-3 pt-1">
        {readOnly ? (
          <span className="text-[16px] text-muted">An admin of this website can connect it.</span>
        ) : (
          <Button variant="primary" type="submit" loading={busy} disabled={!ready || busy}>
            Connect PostHog
          </Button>
        )}
      </div>
    </form>
  );
}
