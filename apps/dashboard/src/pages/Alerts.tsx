import { useState } from 'react';
import { attempt, send, toast, useData } from '../api';
import { useApp } from '../context';
import { dateTime, money, timeAgo } from '../format';
import { sendTest, usePush } from '../push';
import { navigate } from '../router';
import { Icon } from '../components/icons';
import {
  Button,
  Card,
  Confirm,
  CopyField,
  Empty,
  ErrorNote,
  Field,
  Fold,
  IconButton,
  Input,
  Modal,
  Select,
  Spinner,
  Status,
  Toggle,
} from '../components/ui';

/** `pending`: an AI added this place, and nothing is sent there until the owner allows it. */
type Channel =
  | { type: 'email'; to: string[] }
  | { type: 'slack' | 'discord' | 'webhook'; url: string; pending?: boolean };
interface AlertView {
  id: string;
  kind: string;
  name: string;
  config: Record<string, unknown>;
  channels: Channel[];
  enabled: boolean;
  created_at: number;
  last_run_at: number | null;
  last_fired_at: number | null;
}
interface AlertsData {
  alerts: AlertView[];
  recent: Array<{ id: string; alert_id: string; at: number; title: string; body: string; delivered: string[] }>;
  kinds: Array<{ id: string; label: string; about: string }>;
}
interface Draft {
  id?: string;
  kind: string;
  name: string;
  config: Record<string, unknown>;
  channels: Channel[];
}

const KIND_ICON: Record<string, string> = {
  goal: 'goals',
  revenue: 'money',
  traffic_spike: 'bolt',
  tracking_down: 'info',
  link_clicks: 'links',
  ai_referral: 'ai',
  new_source: 'links',
  frustration: 'behaviour',
  report: 'note',
  pdf_report: 'download',
  private_page: 'lock',
  site_copy: 'copy',
};
const DEFAULTS: Record<string, Record<string, unknown>> = {
  goal: {},
  revenue: { minAmount: 0, refunds: true },
  traffic_spike: { own: false },
  tracking_down: { hours: 6 },
  link_clicks: { milestones: [1, 10, 100, 1000] },
  ai_referral: {},
  new_source: {},
  frustration: { minSessions: 5 },
  report: { cadence: 'weekly', hour: 9, weekday: 1 },
  pdf_report: { hour: 8 },
  private_page: {},
  site_copy: {},
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;
const CHANNEL_LABEL = { email: 'Email', slack: 'Slack', discord: 'Discord', webhook: 'Webhook' } as const;
/** How something sent is named under "Recently sent". `device`: a notification on someone's phone or computer. */
const SENT_BY: Record<string, string> = {
  email: 'email',
  slack: 'Slack',
  discord: 'Discord',
  webhook: 'webhook',
  device: 'notification',
};
const sentBy = (c: string): string => SENT_BY[c] ?? c;
const waiting = (a: Pick<AlertView, 'channels'>): boolean => a.channels.some((c) => c.type !== 'email' && c.pending);

function describe(
  a: Pick<AlertView, 'kind' | 'config'>,
  currency: string,
  goalName: (id: string) => string | undefined,
  linkName: (id: string) => string | undefined,
): string {
  const c = a.config;
  switch (a.kind) {
    case 'goal':
      const goal = goalName(String(c.goalId));
      return goal ? `Each time “${goal}” happens` : 'Each time a goal happens';
    case 'revenue':
      return `${Number(c.minAmount) ? `Payments of ${money(Number(c.minAmount), currency)} or more` : 'Every payment'}${c.refunds === false ? '' : ' and refund'}`;
    case 'traffic_spike':
      return c.own
        ? `Visitors ${c.factor}× above normal (at least ${c.minVisitors})`
        : 'More visitors at once than you almost ever get';
    case 'tracking_down':
      return `No visits for ${c.hours} hours`;
    case 'link_clicks':
      const link = linkName(String(c.linkId));
      return `${!c.linkId ? 'Any tracked link' : link ? `“${link}”` : 'A link'} reaches ${((c.milestones as number[]) ?? []).join(', ')} clicks`;
    case 'ai_referral':
      return 'First visitor from an AI assistant';
    case 'new_source':
      return 'First visitor from a new place';
    case 'frustration':
      return `A page frustrates at least ${c.minSessions} visits more than usual`;
    case 'private_page':
      return 'Someone new at a private page';
    case 'site_copy':
      return 'A copy of your pages shows up';
    case 'report':
      return c.cadence === 'daily'
        ? `Every day at ${hourLabel(Number(c.hour))}`
        : `Every ${WEEKDAYS[Number(c.weekday)]} at ${hourLabel(Number(c.hour))}`;
    case 'pdf_report':
      return `Every morning at ${hourLabel(Number(c.hour ?? 8))}`;
    default:
      return '';
  }
}

/** An owner's own spike numbers, as they typed them. */
function SpikeOwn({
  c,
  num,
}: {
  c: Record<string, unknown>;
  num: (k: string) => (e: { target: { value: string } }) => void;
}) {
  return (
    <>
      <Field label="How big a jump">
        <Select value={String(c.factor ?? 3)} onChange={num('factor')} className="w-40">
          {[1.5, 2, 3, 5, 10].map((f) => (
            <option key={f} value={f}>
              {f}× normal
            </option>
          ))}
        </Select>
      </Field>
      <Field label="At least this many visitors" hint="Stops alerts for tiny bumps">
        <Input
          type="number"
          min={3}
          value={String(c.minVisitors ?? 20)}
          onChange={num('minVisitors')}
          className="w-36"
        />
      </Field>
    </>
  );
}

function ConfigFields({
  d,
  set,
  goals,
  links,
}: {
  d: Draft;
  set: (c: Record<string, unknown>) => void;
  goals: Array<{ id: string; name: string }>;
  links: Array<{ id: string; label: string }>;
}) {
  const { site } = useApp();
  const c = d.config;
  const num = (k: string) => (e: { target: { value: string } }) =>
    set({ ...c, [k]: e.target.value === '' ? '' : Number(e.target.value) });
  switch (d.kind) {
    case 'goal':
      return goals.length ? (
        <Field label="Goal">
          <Select value={String(c.goalId ?? '')} onChange={(e) => set({ ...c, goalId: e.target.value })}>
            <option value="">Choose a goal…</option>
            {goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <Status tone="warning">
          Create a goal first.{' '}
          <button type="button" className="text-s1 underline" onClick={() => navigate({ view: 'goals' })}>
            Open goals
          </button>
        </Status>
      );
    case 'revenue':
      return (
        <div className="flex flex-wrap items-end gap-4">
          <Field label={`Only payments of at least (${site.currency})`}>
            <Input
              type="number"
              min={0}
              value={String(c.minAmount ?? 0)}
              onChange={num('minAmount')}
              className="w-36"
            />
          </Field>
          <Toggle checked={c.refunds !== false} onChange={(v) => set({ ...c, refunds: v })} label="Also refunds" />
        </div>
      );
    case 'traffic_spike':
      return (
        <div className="flex flex-wrap gap-4">
          <Field label="When to alert">
            <Select
              value={c.own ? 'own' : 'learned'}
              onChange={(e) =>
                set(
                  e.target.value === 'own'
                    ? { own: true, factor: Number(c.factor) || 3, minVisitors: Number(c.minVisitors) || 20 }
                    : { own: false },
                )
              }
              className="w-72"
            >
              <option value="learned">Learned from your site</option>
              <option value="own">My own numbers</option>
            </Select>
          </Field>
          {c.own ? (
            <SpikeOwn c={c} num={num} />
          ) : (
            <p className="basis-full text-[15px] text-muted">
              Set from your last 90 days, so a normal busy hour never sets it off: at most one false alarm a month.
            </p>
          )}
        </div>
      );
    case 'tracking_down':
      return (
        <Field label="Alert after no visits for">
          <Select value={String(c.hours ?? 6)} onChange={num('hours')} className="w-40">
            {[1, 3, 6, 12, 24, 48].map((h) => (
              <option key={h} value={h}>
                {h} hours
              </option>
            ))}
          </Select>
        </Field>
      );
    case 'link_clicks':
      return (
        <div className="flex flex-wrap gap-4">
          <Field label="Link">
            <Select
              value={String(c.linkId ?? '')}
              onChange={(e) => set({ ...c, linkId: e.target.value || undefined })}
              className="w-64"
            >
              <option value="">Any tracked link</option>
              {links.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="At these click counts" hint="Comma separated">
            <Input
              defaultValue={((c.milestones as number[]) ?? []).join(', ')}
              onBlur={(e) =>
                set({
                  ...c,
                  milestones: e.target.value
                    .split(/[\s,]+/)
                    .map(Number)
                    .filter((n) => n >= 1),
                })
              }
              className="w-48"
            />
          </Field>
        </div>
      );
    case 'frustration':
      return (
        <Field label="Only when at least this many visits are affected">
          <Input
            type="number"
            min={2}
            value={String(c.minSessions ?? 5)}
            onChange={num('minSessions')}
            className="w-36"
          />
        </Field>
      );
    case 'report':
      return (
        <div className="flex flex-wrap gap-4">
          <Field label="How often">
            <Select
              value={String(c.cadence ?? 'weekly')}
              onChange={(e) => set({ ...c, cadence: e.target.value })}
              className="w-36"
            >
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
            </Select>
          </Field>
          {c.cadence !== 'daily' && (
            <Field label="Day">
              <Select value={String(c.weekday ?? 1)} onChange={num('weekday')} className="w-36">
                {WEEKDAYS.map((w, i) => (
                  <option key={w} value={i}>
                    {w}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={`Time (${site.timezone})`}>
            <Select value={String(c.hour ?? 9)} onChange={num('hour')} className="w-28">
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      );
    case 'pdf_report':
      return (
        <div className="flex flex-wrap items-end gap-4">
          <Field label={`Time (${site.timezone})`}>
            <Select value={String(c.hour ?? 8)} onChange={num('hour')} className="w-28">
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </Field>
          <p className="pb-2 text-[15px] text-muted">A one-page PDF by email.</p>
        </div>
      );
    default:
      return <p className="text-sm text-ink-2">Nothing to set up. You will hear about it right away.</p>;
  }
}

function ChannelsEditor({
  channels,
  set,
  members,
}: {
  channels: Channel[];
  set: (c: Channel[]) => void;
  members: string[];
}) {
  const { me } = useApp();
  const email = channels.find((c): c is Extract<Channel, { type: 'email' }> => c.type === 'email');
  const others = channels.map((c, i) => [c, i] as const).filter(([c]) => c.type !== 'email') as Array<
    [Extract<Channel, { url: string }>, number]
  >;
  const toggleEmail = (addr: string, on: boolean) => {
    const to = new Set(email?.to ?? []);
    if (on) to.add(addr);
    else to.delete(addr);
    const rest = channels.filter((c) => c.type !== 'email');
    set(to.size ? [{ type: 'email', to: [...to] }, ...rest] : rest);
  };
  const HINT = {
    slack: ['https://hooks.slack.com/services/…', 'Slack: Apps → Incoming Webhooks → Add to a channel'],
    discord: ['https://discord.com/api/webhooks/…', 'Discord: Server settings → Integrations → Webhooks'],
    webhook: [
      'https://your-app.com/hooks/ranktape',
      'We POST JSON signed with X-RankTape-Signature: v1=HMAC-SHA256(secret, timestamp.body)',
    ],
  } as const;
  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1.5 text-xs font-medium text-ink-2">People in this workspace</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {members.map((m) => (
            <label key={m} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={!!email?.to.includes(m)}
                onChange={(e) => toggleEmail(m, e.target.checked)}
                className="accent-[var(--s1)]"
              />
              {m}
            </label>
          ))}
        </div>
        <p className="mt-2 text-[16px] text-muted">
          {me?.features.email
            ? 'They hear by email, and on every phone or computer where they switched notifications on.'
            : 'They hear on every phone or computer where they switched notifications on. Email starts soon.'}
        </p>
      </div>
      {others.map(([c, i]) => (
        <Field key={i} label={CHANNEL_LABEL[c.type]} hint={HINT[c.type][1]}>
          <div className="flex gap-2">
            <Input
              value={c.url}
              onChange={(e) => set(channels.map((x, j) => (j === i ? { ...c, url: e.target.value } : x)))}
              placeholder={HINT[c.type][0]}
              className="font-mono text-xs"
            />
            <IconButton icon="trash" label="Remove" onClick={() => set(channels.filter((_, j) => j !== i))} />
          </div>
        </Field>
      ))}
      {channels.length < 5 && (
        <div className="flex flex-wrap gap-2">
          {(['slack', 'discord', 'webhook'] as const).map((t) => (
            <Button
              key={t}
              size="sm"
              variant="ghost"
              icon="plus"
              onClick={() => set([...channels, { type: t, url: '' }])}
            >
              {CHANNEL_LABEL[t]}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function AlertEditor({
  draft,
  kinds,
  onClose,
  onSaved,
  onDelete,
  onTest,
}: {
  draft: Draft | null;
  kinds: AlertsData['kinds'];
  onClose: () => void;
  onSaved: (secrets: Record<string, string>) => void;
  onDelete: (id: string) => void;
  onTest: (id: string) => void;
}) {
  const { base, site } = useApp();
  const [d, setD] = useState<Draft | null>(draft);
  const [prev, setPrev] = useState(draft);
  const [busy, setBusy] = useState(false);
  if (draft !== prev) {
    setPrev(draft);
    setD(draft);
  }
  const goals = useData<{ goals: Array<{ id: string; name: string }> }>(draft ? `${base}/goals?period=30d` : null);
  const links = useData<Array<{ id: string; label: string }>>(draft ? `${base}/links?period=30d` : null);
  const members = useData<{ members: Array<{ email: string }> }>(
    draft && site.team_id ? `/api/teams/${site.team_id}/members` : null,
  );
  if (!d) return null;
  const kind = kinds.find((k) => k.id === d.kind);
  const save = async () => {
    setBusy(true);
    const channels = d.channels.filter((c) => c.type === 'email' || c.url.trim());
    const body = { kind: d.kind, name: d.name.trim() || undefined, config: d.config, channels };
    try {
      const r = d.id
        ? await send<{ webhookSecrets: Record<string, string> }>('PATCH', `${base}/alerts/${d.id}`, body)
        : await send<{ webhookSecrets: Record<string, string> }>('POST', `${base}/alerts`, body);
      toast(d.id ? 'Alert saved' : 'Alert created');
      onSaved(r.webhookSecrets ?? {});
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy(false);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={d.id ? `Edit: ${d.name || kind?.label}` : 'New alert'}
      width={620}
      footer={
        <>
          {d.id && (
            <span className="mr-auto flex gap-1">
              <IconButton
                icon="trash"
                label="Delete this alert"
                onClick={() => onDelete(d.id!)}
                className="!h-11 !w-11"
              />
              <IconButton icon="bolt" label="Send a test" onClick={() => onTest(d.id!)} className="!h-11 !w-11" />
            </span>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!d.channels.length} onClick={() => void save()}>
            {d.id ? 'Save' : 'Create alert'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {!d.id ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {kinds.map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => setD({ ...d, kind: k.id, config: { ...DEFAULTS[k.id] } })}
                className={`press flex gap-2.5 rounded-xl p-3 text-left transition-colors ${d.kind === k.id ? 'bg-hover-strong' : 'hover:bg-hover'}`}
              >
                <span className="mt-0.5 text-s1">
                  <Icon name={KIND_ICON[k.id] ?? 'alerts'} size={16} />
                </span>
                <span>
                  <span className="block text-sm font-medium">{k.label}</span>
                  <span className="block text-xs text-ink-2">{k.about}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-ink-2">{kind?.about}</p>
        )}
        <ConfigFields
          d={d}
          set={(config) => setD({ ...d, config })}
          goals={goals.data?.goals ?? []}
          links={links.data ?? []}
        />
        <Field label="Name (optional)">
          <Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder={kind?.label} />
        </Field>
        <div>
          <div className="mb-2 text-sm font-semibold">Send to</div>
          <ChannelsEditor
            channels={d.channels}
            set={(channels) => setD({ ...d, channels })}
            members={(members.data?.members ?? []).map((m) => m.email)}
          />
        </div>
      </div>
    </Modal>
  );
}

/** One switch: alerts sent to this person also arrive on the phone or computer they are holding. */
function ThisDevice() {
  const { me } = useApp();
  const p = usePush(me?.user?.id);
  const [sending, setSending] = useState(false);
  // Nothing to offer in a browser that can't show notifications.
  if (p.state === 'checking' || p.state === 'unsupported') return null;
  const here = /Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent) ? 'phone' : 'computer';
  const line =
    p.state === 'needs-install'
      ? 'Press Share, then “Add to Home Screen”. Open RankTape from there and switch this on.'
      : p.state === 'blocked'
        ? 'Your browser is blocking them. Allow notifications for this site in the browser’s settings, then come back.'
        : p.state === 'on'
          ? 'Your alerts arrive here too.'
          : 'Your alerts, even with RankTape closed.';
  const test = async () => {
    setSending(true);
    try {
      toast(
        (await sendTest())
          ? 'Sent. It should appear in a moment.'
          : 'Could not reach this ' + here + '. Switch it off and on again.',
        'info',
      );
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setSending(false);
  };
  return (
    <section className="card flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
      <div className="min-w-[220px] flex-1">
        <h3 className="text-[16px] font-semibold leading-tight tracking-[-0.01em]">Notifications on this {here}</h3>
        <p className="mt-1 text-sm text-ink-2">{line}</p>
        {p.error && <p className="mt-1 text-sm text-down-bad">{p.error}</p>}
      </div>
      {p.state === 'on' && (
        <Button size="sm" variant="ghost" loading={sending} onClick={() => void test()}>
          Send a test
        </Button>
      )}
      {(p.state === 'on' || p.state === 'off') && (
        <Toggle checked={p.state === 'on'} disabled={p.busy} onChange={(v) => (v ? p.on() : p.off())} />
      )}
    </section>
  );
}

export default function Alerts() {
  const { base, site, isAdmin, me } = useApp();
  const a = useData<AlertsData>(`${base}/alerts`);
  const goals = useData<{ goals: Array<{ id: string; name: string }> }>(`${base}/goals?period=30d`);
  const links = useData<Array<{ id: string; label: string }>>(`${base}/links?period=30d`);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [del, setDel] = useState<AlertView | null>(null);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState('');
  const goalName = (id: string) => goals.data?.goals.find((g) => g.id === id)?.name;
  const linkName = (id: string) => links.data?.find((l) => l.id === id)?.label;

  if (a.status === 403)
    return (
      <div className="card">
        <Empty icon="alerts" title="Alerts are for workspace members">
          Ask an admin to change your role if you need to see or set up alerts.
        </Empty>
      </div>
    );
  if (a.error) return <ErrorNote error={a.error} onRetry={a.reload} />;
  if (!a.data)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );
  const d = a.data;
  const newDraft = (): Draft => ({
    kind: 'revenue',
    name: '',
    config: { ...DEFAULTS.revenue },
    channels: me?.user ? [{ type: 'email', to: [me.user.email] }] : [],
  });

  const test = async (x: AlertView) => {
    setTesting(x.id);
    try {
      const r = await send<{ ok: boolean; delivered: string[] }>('POST', `${base}/alerts/${x.id}/test`);
      toast(
        r.delivered.length
          ? `Test sent by ${r.delivered.map(sentBy).join(', ')}${r.ok ? '' : '. Some places could not be reached.'}`
          : 'Nothing could be reached. Switch notifications on above, or add Slack or Discord.',
        r.ok ? 'good' : 'bad',
      );
      a.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setTesting('');
  };

  return (
    <div className="space-y-3">
      <ThisDevice />
      <Card
        title="Alerts"
        right={
          // With none yet, the one button is in the middle of the card.
          isAdmin &&
          d.alerts.length > 0 && (
            <IconButton
              icon="plus"
              label="New alert"
              onClick={() => setEdit(newDraft())}
              className="!h-10 !w-10 bg-s1 !text-on-s1 hover:!bg-s1 hover:!text-on-s1"
            />
          )
        }
        pad={false}
      >
        {d.alerts.length ? (
          <ul>
            {d.alerts.map((x) => (
              <li key={x.id} className="flex min-h-[56px] flex-wrap items-center gap-x-3 px-4 sm:px-5">
                <Toggle
                  checked={x.enabled}
                  disabled={!isAdmin}
                  onChange={(v) =>
                    void attempt(
                      () => send('PATCH', `${base}/alerts/${x.id}`, { enabled: v }),
                      v ? 'Alert on' : 'Alert paused',
                    ).then(a.reload)
                  }
                />
                <Icon
                  name={KIND_ICON[x.kind] ?? 'alerts'}
                  size={17}
                  className={x.enabled ? 'text-ink-2' : 'text-faint'}
                />
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 py-2 text-[16px] leading-snug">
                  <span className={`truncate font-medium ${x.enabled ? '' : 'text-muted'}`}>{x.name}</span>
                  <span className="min-w-0 truncate text-[15px] text-muted">
                    {(x.kind === 'goal' && !goals.data && !goals.error) ||
                    (x.kind === 'link_clicks' && !links.data && !links.error)
                      ? ''
                      : describe(x, site.currency, goalName, linkName)}
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-3 text-[15px] text-muted max-sm:hidden">
                  {x.last_fired_at && <span title="The last time it was sent">{timeAgo(x.last_fired_at)}</span>}
                  {x.channels.map((c, k) =>
                    c.type === 'email' ? (
                      <span key={k} className="tnum flex items-center gap-1.5" title={`By email to ${c.to.join(', ')}`}>
                        <Icon name="mail" size={16} /> {c.to.length}
                      </span>
                    ) : (
                      <span key={k} className="text-ink-2">
                        {CHANNEL_LABEL[c.type]}
                      </span>
                    ),
                  )}
                </span>
                {isAdmin && (
                  <span className="flex shrink-0">
                    <span className="contents max-sm:hidden">
                      <IconButton
                        icon={testing === x.id ? 'refresh' : 'bolt'}
                        label="Send a test"
                        onClick={() => void test(x)}
                        className={testing === x.id ? 'animate-spin' : ''}
                      />
                    </span>
                    <IconButton
                      icon="edit"
                      label="Edit"
                      onClick={() =>
                        setEdit({ id: x.id, kind: x.kind, name: x.name, config: { ...x.config }, channels: x.channels })
                      }
                    />
                  </span>
                )}
                {waiting(x) && (
                  <div className="mb-3 flex w-full items-center gap-3 rounded-[12px] bg-[var(--bad-wash)] px-3.5 py-2.5 text-[15px]">
                    <span className="min-w-0 flex-1">
                      Your AI added a new place to send this. Nothing goes there until you allow it.
                    </span>
                    {isAdmin && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() =>
                          void attempt(() => send('POST', `${base}/alerts/${x.id}/allow`), 'Allowed').then(a.reload)
                        }
                      >
                        Allow
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Empty
            icon="alerts"
            title="No alerts yet"
            action={
              isAdmin && (
                <Button variant="primary" icon="plus" onClick={() => setEdit(newDraft())}>
                  Create your first alert
                </Button>
              )
            }
          >
            Start with every new payment.
          </Empty>
        )}
        {!isAdmin && <p className="px-4 py-2.5 text-xs text-muted">Only admins can change alerts.</p>}
      </Card>

      {d.recent.length > 0 && (
        <Card title="Recently sent" pad={false}>
          <ul>
            {d.recent.slice(0, 20).map((e) => (
              <li key={e.id} className="flex items-baseline gap-3 px-4 py-2.5 sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-medium">{e.title}</div>
                  <Fold lines={1} className="text-[15px] text-muted">
                    <span className="whitespace-pre-line">{e.body}</span>
                  </Fold>
                </div>
                <span
                  className={`flex shrink-0 items-center gap-2 text-[15px] ${e.delivered.length ? 'text-muted' : 'text-down-bad'}`}
                  title={`${dateTime(e.at)}${e.delivered.length ? `. Sent by ${e.delivered.map(sentBy).join(', ')}` : '. It reached nobody'}`}
                >
                  {!e.delivered.length && <span>not sent</span>}
                  <span>{timeAgo(e.at)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <AlertEditor
        draft={edit}
        kinds={d.kinds}
        onClose={() => setEdit(null)}
        onDelete={(id) => {
          setEdit(null);
          setDel(d.alerts.find((x) => x.id === id) ?? null);
        }}
        onTest={(id) => void test(d.alerts.find((x) => x.id === id)!)}
        onSaved={(s) => {
          setEdit(null);
          if (Object.keys(s).length) setSecrets(s);
          a.reload();
        }}
      />
      <Modal
        open={Object.keys(secrets).length > 0}
        onClose={() => setSecrets({})}
        title="Webhook signing secret"
        footer={
          <Button variant="primary" onClick={() => setSecrets({})}>
            I saved it
          </Button>
        }
      >
        <div className="space-y-3 text-sm text-ink-2">
          <p>Copy this now: it is shown only once. Use it to check that requests really come from RankTape.</p>
          {Object.entries(secrets).map(([url, s]) => (
            <CopyField key={url} label={url} value={s} />
          ))}
          <p className="text-xs">
            Each request has headers <code className="font-mono">X-RankTape-Timestamp</code> and{' '}
            <code className="font-mono">X-RankTape-Signature: v1=…</code>, where the signature is HMAC-SHA256 of{' '}
            <code className="font-mono">timestamp.body</code> with this secret.
          </p>
        </div>
      </Modal>
      <Confirm
        open={!!del}
        onClose={() => setDel(null)}
        title={`Delete "${del?.name}"?`}
        onConfirm={async () => {
          if (del && (await attempt(() => send('DELETE', `${base}/alerts/${del.id}`), 'Alert deleted'))) a.reload();
        }}
      />
    </div>
  );
}
