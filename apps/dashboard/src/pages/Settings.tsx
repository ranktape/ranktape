import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { mountCard, mountGlobe } from '@ranktape/earth/card';
import { attempt, send, toast, useData, type Role, type Row as DataRow } from '../api';
import { useApp } from '../context';
import { shortDate, timeAgo } from '../format';
import { navigate } from '../router';
import { setTheme, useThemeChoice, type ThemeChoice } from '../theme';
import { Icon } from '../components/icons';
import { SiteIcon } from '../components/logos';
import {
  agentLine,
  AiChoicesCard,
  AskYourAi,
  InstallByHand,
  InstallStatus,
  PaymentGrid,
  useSetup,
  type SetupStatus,
} from '../components/setup';
import { AppPicker, HowToConnect } from '../components/connectAi';
import { ALL_APPS, type AiApp } from '../connectLinks';
import { WaysIn } from '../components/WaysIn';
import { Panes } from '../components/Panes';
import {
  Button,
  CodeBlock,
  Confirm,
  CopyField,
  ErrorNote,
  Field,
  IconButton,
  InfoTip,
  Input,
  LiveDot,
  Modal,
  Seg,
  Select,
  Spinner,
  Tabs,
  Textarea,
  Toggle,
  useCopy,
} from '../components/ui';
import { TrackingDomainCard } from '../components/TrackingDomain';
import { WhoSees } from '../components/privacy';
import { snippetFor } from './AddSite';
import { settingsTabs, type SettingsTab } from './settingsTabs';
import { NoticeTab } from '../components/notice';
import { PosthogCard } from '../components/posthog';
import { SemrushCard } from '../components/semrush';

const Alerts = lazy(() => import('./Alerts'));
const Private = lazy(() => import('./Private'));
const Recordings = lazy(() => import('./Recordings'));
const Areas = lazy(() => import('./Areas'));
const Along = lazy(() => import('../components/Along'));

type Tab = SettingsTab;

// the parts every settings page is made of

/**
 * One setting: its name on the left, its control on the right. A row you can press opens something. What
 * needs a few words says them behind the (i).
 */
function Row({
  title,
  hint,
  more,
  children,
  onClick,
}: {
  title: ReactNode;
  hint?: ReactNode;
  more?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
}) {
  const text = (
    <div className="min-w-0 flex-1">
      <div className="flex items-center text-[16px] font-medium leading-snug sm:text-[17px]">
        {title}
        {more && <InfoTip>{more}</InfoTip>}
      </div>
      {hint && <div className="mt-0.5 text-[15px] leading-snug text-muted">{hint}</div>}
    </div>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="card set-row press relative !bg-surface hover:!bg-hover">
        {text}
        {children}
        <Icon name="chevronRight" size={18} className="shrink-0 text-faint" />
      </button>
    );
  }
  return (
    <section className="card set-row relative">
      {text}
      {children && <div className="flex max-w-full shrink-0 items-center gap-2">{children}</div>}
    </section>
  );
}

/** Words you press at the bottom of a page, like Log out and Delete. */
function TextAction({
  icon,
  children,
  onClick,
  danger,
}: {
  icon: string;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`press inline-flex h-10 items-center gap-2 rounded-[10px] px-2.5 text-[16px] font-medium hover:bg-hover ${danger ? 'text-down-bad' : 'text-muted hover:text-ink'}`}
    >
      <Icon name={icon} size={17} />
      {children}
    </button>
  );
}

function Stack({ children }: { children: ReactNode }) {
  return <div className="space-y-3">{children}</div>;
}

function Bottom({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-2">{children}</div>;
}

function Group({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-4 sm:p-6">
      <div className="mb-3 flex min-h-9 items-center justify-between gap-3">
        <h2 className="card-h">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function More({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="press flex items-center gap-1.5 px-1 py-1 text-[16px] font-medium text-muted hover:text-ink"
      >
        {label}
        <Icon name="chevronDown" size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="step-in mt-3 space-y-3">{children}</div>}
    </div>
  );
}

const lines = (a?: string[]) => (a ?? []).join('\n');
const list = (s: string) =>
  s
    .split(/[\n,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
function supported(kind: 'timeZone' | 'currency', current: string): string[] {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  const all = f ? f(kind) : [];
  return all.includes(current) ? all : [current, ...all];
}

// website

function SiteTab() {
  const { site, base, isAdmin, isOwner, reloadSites } = useApp();
  const [along, setAlong] = useState(false);
  const zones = useMemo(() => supported('timeZone', site.timezone), [site.timezone]);
  const currencies = useMemo(() => supported('currency', site.currency), [site.currency]);
  const [name, setName] = useState(site.name);
  const s = site.settings ?? {};
  const [r, setR] = useState({
    excludePaths: lines(s.excludePaths),
    excludeIps: lines(s.excludeIps),
    allowedHosts: lines(s.allowedHosts),
    trackLocalhost: !!s.trackLocalhost,
    keyPages: s.keyPages ?? '',
  });
  const [busy, setBusy] = useState('');
  const [del, setDel] = useState(false);
  const [rules, setRules] = useState(false);

  // A choice saves itself. Only typed text waits for you to press Save.
  const save = async (what: string, body: unknown, ok = 'Saved') => {
    setBusy(what);
    const done = await attempt(() => send('PATCH', base, body), ok);
    if (done) reloadSites();
    setBusy('');
    return done;
  };

  return (
    <Stack>
      <section className="card flex items-center gap-5 p-4 sm:p-6">
        <span className="conn-tile h-[72px] w-[72px] max-sm:!hidden">
          <SiteIcon domain={site.domain} size={36} />
        </span>
        <form
          className="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            void save('name', { name });
          }}
        >
          <div className="flex gap-2">
            <Input aria-label="Name" value={name} disabled={!isAdmin} onChange={(e) => setName(e.target.value)} />
            {isAdmin && (
              <Button
                type="submit"
                variant={name !== site.name ? 'primary' : 'secondary'}
                disabled={name === site.name || !name.trim()}
                loading={busy === 'name'}
                className={name === site.name ? 'max-sm:hidden' : ''}
              >
                Save
              </Button>
            )}
          </div>
          {site.name !== site.domain && (
            <div className="mt-2 truncate pl-0.5 text-[16px] text-muted">{site.domain}</div>
          )}
        </form>
      </section>

      <Row title="Time zone">
        <Select
          aria-label="Time zone"
          value={site.timezone}
          disabled={!isAdmin}
          onChange={(e) => void save('tz', { timezone: e.target.value })}
          className="!w-[240px] max-sm:!w-[178px]"
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, ' ')}
            </option>
          ))}
        </Select>
      </Row>
      <Row title="Currency">
        <Select
          aria-label="Currency"
          value={site.currency}
          disabled={!isAdmin}
          onChange={(e) => void save('cur', { currency: e.target.value })}
          className="!w-[120px]"
        >
          {currencies.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </Row>

      {isAdmin && (
        <>
          <Row title="What to count" onClick={() => setRules(true)} />
          <Group title="Who can see it">
            <WhoSees />
          </Group>
          {isOwner && <Row title="Move" hint="To your own server, or from one" onClick={() => setAlong(true)} />}
          <Bottom>
            <TextAction icon="trash" danger onClick={() => setDel(true)}>
              Delete website
            </TextAction>
          </Bottom>
        </>
      )}

      {along && (
        <Suspense fallback={null}>
          <Along onClose={() => setAlong(false)} />
        </Suspense>
      )}
      <Modal
        open={rules}
        onClose={() => setRules(false)}
        title="What to count"
        width={560}
        footer={
          <Button
            variant="primary"
            loading={busy === 'rules'}
            onClick={() =>
              void save('rules', {
                settings: {
                  excludePaths: list(r.excludePaths),
                  excludeIps: list(r.excludeIps),
                  allowedHosts: list(r.allowedHosts),
                  trackLocalhost: r.trackLocalhost,
                  keyPages: r.keyPages.trim(),
                },
              }).then((ok) => ok && setRules(false))
            }
          >
            Save
          </Button>
        }
      >
        <div className="space-y-4">
          <Field label="Ignore these pages">
            <Textarea
              rows={3}
              value={r.excludePaths}
              onChange={(e) => setR({ ...r, excludePaths: e.target.value })}
              placeholder="/admin/*"
              className="font-mono !text-[15px]"
            />
          </Field>
          <Field label="Ignore these IP addresses">
            <Textarea
              rows={3}
              value={r.excludeIps}
              onChange={(e) => setR({ ...r, excludeIps: e.target.value })}
              placeholder="203.0.113.7"
              className="font-mono !text-[15px]"
            />
          </Field>
          <Field label="Also accept data from">
            <Textarea
              rows={2}
              value={r.allowedHosts}
              onChange={(e) => setR({ ...r, allowedHosts: e.target.value })}
              placeholder="myapp.vercel.app"
              className="font-mono !text-[15px]"
            />
          </Field>
          <Field label="Pages that show someone wants to buy">
            <Input
              value={r.keyPages}
              onChange={(e) => setR({ ...r, keyPages: e.target.value })}
              placeholder="pricing|checkout|signup|demo"
              className="font-mono !text-[15px]"
            />
          </Field>
          <div className="flex items-center justify-between gap-4 pt-1">
            <span className="text-sm font-medium">Count visits from localhost</span>
            <Toggle checked={r.trackLocalhost} onChange={(v) => setR({ ...r, trackLocalhost: v })} />
          </div>
        </div>
      </Modal>
      <Confirm
        open={del}
        onClose={() => setDel(false)}
        title={`Delete ${site.domain}?`}
        typeToConfirm={site.domain}
        confirmLabel="Delete forever"
        onConfirm={async () => {
          if (await attempt(() => send('DELETE', base, { confirm: site.domain }), 'Website deleted')) {
            navigate({ site: undefined, view: 'overview', params: {}, filters: {} });
            reloadSites();
          }
        }}
      >
        Every visit, payment, link, goal and report of {site.domain} is erased, and every computer and AI connected to
        it is disconnected.
      </Confirm>
    </Stack>
  );
}

// install

function InstallTab() {
  const { site, base, me, isAdmin } = useApp();
  const setup = useSetup(base);
  const [attr, setAttr] = useState(false);
  const [own, setOwn] = useState(false);
  const ask = (
    <Stack>
      <InstallStatus setup={setup} domain={site.domain} />
      <section className="card p-4 sm:p-6">
        <AskYourAi line={agentLine(me?.features, `setup ${site.domain}`)} />
      </section>
    </Stack>
  );
  const may = (
    <AiChoicesCard base={base} status={setup.status} domain={site.domain} canEdit={isAdmin} onSaved={setup.reload} />
  );
  const hand = <InstallByHand status={setup.status} attribution={attr} fallback={snippetFor(site.domain, false)} />;
  const more = (
    <Stack>
      <Row
        title="Remember visitors for a year"
        more="Ties a sale to a visit days before. Say so in your privacy notice."
      >
        <Toggle checked={attr} onChange={setAttr} />
      </Row>
      <Row
        title="Stop ad blockers hiding visitors"
        hint={own ? undefined : 'Your own domain'}
        onClick={() => setOwn((o) => !o)}
      />
      {own && <TrackingDomainCard attribution={attr} />}
    </Stack>
  );
  return (
    <Stack>
      <Panes
        id="install"
        className="space-y-3"
        panes={[
          { key: 'ai', label: 'With your AI', icon: 'ai', body: ask },
          { key: 'hand', label: 'By hand', icon: 'code', body: hand },
          { key: 'may', label: 'It may', icon: 'lock', body: may },
          { key: 'more', label: 'More', icon: 'settings', body: more },
        ]}
      />
    </Stack>
  );
}

// payments

function PaymentsTab() {
  const { base, site, me, isAdmin } = useApp();
  const s = useData<SetupStatus>(`${base}/setup`);
  return (
    <PaymentGrid
      base={base}
      me={me}
      currency={site.currency}
      seen={s.data?.page?.payments_seen ?? []}
      readOnly={!isAdmin}
    />
  );
}

// live widget

interface WidgetSettings {
  enabled: boolean;
  scope: 'site' | 'page';
  minOnline: number;
  position: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  theme: 'auto' | 'light' | 'dark';
  accent: string;
  showRecent: boolean;
  recentEvents: Record<string, string>;
  place: 'city' | 'country' | 'none';
  showOnMobile: boolean;
  textSite: string;
  textPage: string;
  hidePaths: string[];
  earth: EarthSettings;
}
type EarthRange = '30m' | '1d' | '2d' | '3d' | '30d' | '60d';
interface EarthSettings {
  enabled: boolean;
  style: 'card' | 'globe';
  spot?: 'tag' | 'corner';
  theme: 'auto' | 'light' | 'dark';
  minVisitors: number;
  range?: EarthRange;
}
const EARTH_RANGES: Array<[EarthRange, string]> = [
  ['30m', '30 minutes'],
  ['1d', '1 day'],
  ['2d', '2 days'],
  ['3d', '3 days'],
  ['30d', '30 days'],
  ['60d', '60 days'],
];
interface Seen {
  at: number;
  host: string;
}
interface SeenNow {
  earth: Seen | null;
  live: Seen | null;
  now: number;
}

/** "On clipfen.com, 12 s ago": a page of the site really showed it. */
function SeenLine({ on, now }: { on: Seen; now: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {now - on.at < 10 * 60_000 ? <LiveDot /> : <Icon name="check" size={14} strokeWidth={2.4} />}
      <span className="font-medium text-ink">On {on.host}</span>
      <span className="tnum">{timeAgo(on.at)}</span>
    </span>
  );
}
interface WidgetData {
  settings: WidgetSettings;
  publicKey: string;
  snippet: string;
  badge: string;
  verified: string;
  earth: { tag: string; card: string; globe: string };
}

function WidgetPreview({ s, online }: { s: WidgetSettings; online: number }) {
  const dark = s.theme === 'dark';
  const hidden = online < s.minOnline;
  // Same wording rules as the real widget: {n} is the number, {people}/{are} follow it.
  const text = (s.scope === 'site' ? s.textSite : s.textPage)
    .replace(/\{n\}/g, online.toLocaleString('en-US'))
    .replace(/\{people\}/g, online === 1 ? 'person' : 'people')
    .replace(/\{are\}/g, online === 1 ? 'is' : 'are');
  return (
    <div className="grid min-h-[96px] place-items-center rounded-[12px] bg-sunken p-6">
      {hidden ? (
        <span className="text-[16px] text-muted">
          Hidden until {s.minOnline === 1 ? 'someone is' : `${s.minOnline} people are`} online
        </span>
      ) : (
        <div
          className="flex items-center gap-2 rounded-full px-3.5 py-2 text-[15px] font-medium shadow-lg"
          style={{ background: dark ? '#111' : '#fff', color: dark ? '#eee' : '#111' }}
        >
          <span className="h-2 w-2 rounded-full" style={{ background: s.accent }} />
          {text}
        </div>
      )}
    </div>
  );
}

/** The real thing, with this site's real numbers: exactly what visitors will see. */
function EarthPreview({
  style,
  theme,
  data,
}: {
  style: EarthSettings['style'];
  theme: EarthSettings['theme'];
  data: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const o = {
      data,
      assets: '/assets/earth/v1/',
      flags: '/assets/flags/v1/',
      theme: theme === 'dark' ? 'dark' : 'light',
      credentials: 'same-origin' as const,
    };
    const m = style === 'card' ? mountCard(el, o) : mountGlobe(el, { ...o, size: 240 });
    return () => m.dispose();
  }, [style, theme, data]);
  return (
    <div className={style === 'card' ? '' : 'rounded-[12px] bg-sunken py-6'}>
      <div key={style} ref={ref} />
    </div>
  );
}

/**
 * RankTape Earth on the customer's own website. The switch is real: the tracker already on their site loads
 * the Earth by itself, and this shows when a page of theirs last did. Each choice applies at once.
 */
function EarthOnSite({
  w,
  base,
  isAdmin,
  domain,
  seen,
}: {
  w: WidgetData;
  base: string;
  isAdmin: boolean;
  domain: string;
  seen: SeenNow | null;
}) {
  const [e, setE] = useState(w.settings.earth);
  const save = (patch: Partial<EarthSettings>) => {
    setE({ ...e, ...patch });
    void attempt(() => send('PUT', `${base}/widget`, { earth: patch }), 'Saved');
  };
  const on = seen?.earth;
  return (
    <Group
      title="Earth on your website"
      action={<Toggle checked={e.enabled} disabled={!isAdmin} onChange={(v) => save({ enabled: v })} />}
    >
      <EarthPreview style={e.style} theme={e.theme} data={`${base}/widget/earth?range=${e.range ?? '30m'}`} />
      <fieldset disabled={!isAdmin} className="mt-4 flex flex-wrap items-center gap-2">
        <Seg role="radiogroup" aria-label="Style">
          {(['globe', 'card'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={e.style === v}
              aria-selected={e.style === v}
              onClick={() => save({ style: v })}
            >
              {v === 'globe' ? 'Globe' : 'Card'}
            </button>
          ))}
        </Seg>
        <Select
          aria-label="Visitors from the last"
          value={e.range ?? '30m'}
          onChange={(x) => save({ range: x.target.value as EarthRange })}
          className="!h-10 !w-auto"
        >
          {EARTH_RANGES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Look"
          value={e.theme === 'dark' ? 'dark' : 'light'}
          onChange={(x) => save({ theme: x.target.value as EarthSettings['theme'] })}
          className="!h-10 !w-auto"
        >
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </Select>
      </fieldset>
      {e.enabled && (
        <div className="mt-6 space-y-3">
          <p className="text-[17px] font-medium">Paste this anywhere on your site</p>
          <CodeBlock code={w.earth.tag} wrap />
          <div className="flex min-h-[28px] flex-wrap items-center gap-x-4 gap-y-1 text-[16px] text-muted">
            {on && seen ? <SeenLine on={on} now={seen.now} /> : <span>It shows there on the next visit</span>}
            <a
              href={`https://${domain}`}
              target="_blank"
              rel="noopener"
              className="press ml-auto inline-flex items-center gap-1 text-[15px] font-medium hover:text-ink"
            >
              Open {domain} <Icon name="external" size={13} />
            </a>
          </div>
          <label className="flex items-center justify-between gap-4 pt-1 text-[16px]">
            <span>Also float it in a corner of every page</span>
            <Toggle
              checked={e.spot === 'corner'}
              disabled={!isAdmin}
              onChange={(v) => save({ spot: v ? 'corner' : 'tag' })}
            />
          </label>
        </div>
      )}
    </Group>
  );
}

function WidgetTab() {
  const { base, site, isAdmin } = useApp();
  const w = useData<WidgetData>(`${base}/widget`);
  const events = useData<DataRow[]>(`${base}/breakdown?dim=event&limit=40&period=30d`);
  const [s, setS] = useState<WidgetSettings | null>(null);
  const [hide, setHide] = useState('');
  const [busy, setBusy] = useState(false);
  const [rotate, setRotate] = useState(false);
  const seen = useData<SeenNow>(`${base}/widget/seen`, 10_000);
  useEffect(() => {
    if (w.data) {
      setS(w.data.settings);
      setHide(lines(w.data.settings.hidePaths));
    }
  }, [w.data]);
  if (w.error) return <ErrorNote error={w.error} onRetry={w.reload} />;
  if (!w.data || !s) return <Spinner />;
  const set = (patch: Partial<WidgetSettings>) => setS({ ...s, ...patch });
  const recent = Object.entries(s.recentEvents ?? {});
  const save = async () => {
    setBusy(true);
    await attempt(async () => {
      // The Earth saves itself as you choose, so this never sends an old copy of it.
      const { earth: _earth, ...rest } = s;
      const r = await send<{ settings: WidgetSettings }>('PUT', `${base}/widget`, { ...rest, hidePaths: list(hide) });
      setS(r.settings);
    }, 'Saved');
    setBusy(false);
  };

  const earth = <EarthOnSite w={w.data} base={base} isAdmin={isAdmin} domain={site.domain} seen={seen.data} />;
  const bubble = (
    <Stack>
      <Row
        title="Live visitors bubble"
        hint={
          s.enabled && seen.data?.live ? (
            <SeenLine on={seen.data.live} now={seen.data.now} />
          ) : (
            'A small bubble with the real number'
          )
        }
      >
        <Toggle
          checked={s.enabled}
          disabled={!isAdmin}
          onChange={(v) => {
            // On and off apply at once, like the Earth: the tracker on the site shows or drops the bubble by
            // itself.
            set({ enabled: v });
            void attempt(
              () => send('PUT', `${base}/widget`, { enabled: v }),
              v ? 'On. It shows with the next visit.' : 'Off',
            );
          }}
        />
      </Row>
      {s.enabled && <WidgetPreview s={s} online={site.online ?? 0} />}
      {s.enabled && (
        <More label="Bubble options">
          <fieldset disabled={!isAdmin} className="space-y-3">
            <Row title="Count">
              <Select
                aria-label="Count"
                value={s.scope}
                onChange={(e) => set({ scope: e.target.value as WidgetSettings['scope'] })}
                className="!w-[240px] max-sm:!w-full"
              >
                <option value="site">Everyone on the site</option>
                <option value="page">People on the same page</option>
              </Select>
            </Row>
            <Row title="Hide when fewer than">
              <Input
                aria-label="Hide when fewer than"
                type="number"
                min={1}
                value={s.minOnline}
                onChange={(e) => set({ minOnline: Number(e.target.value) || 1 })}
                className="!w-[88px] text-center"
              />
            </Row>
            <Row title="Corner">
              <Select
                aria-label="Corner"
                value={s.position}
                onChange={(e) => set({ position: e.target.value as WidgetSettings['position'] })}
                className="!w-[180px]"
              >
                <option value="bottom-left">Bottom left</option>
                <option value="bottom-right">Bottom right</option>
                <option value="top-left">Top left</option>
                <option value="top-right">Top right</option>
              </Select>
            </Row>
            <Row title="Look">
              <Select
                aria-label="Look"
                value={s.theme}
                onChange={(e) => set({ theme: e.target.value as WidgetSettings['theme'] })}
                className="!w-[180px]"
              >
                <option value="auto">Match the visitor</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </Select>
              <input
                aria-label="Dot color"
                type="color"
                value={s.accent}
                onChange={(e) => set({ accent: e.target.value })}
                className="h-11 w-11 cursor-pointer rounded-xl bg-[var(--sunken)] p-2"
              />
            </Row>
            <Row title="Show on phones">
              <Toggle checked={s.showOnMobile} onChange={(v) => set({ showOnMobile: v })} />
            </Row>
            <More label="Wording and pages">
              <section className="card space-y-4 p-6">
                <Field label="Wording for the whole site" hint="{n} is the number. {people} and {are} match it.">
                  <Input value={s.textSite} onChange={(e) => set({ textSite: e.target.value })} />
                </Field>
                <Field label="Wording for one page">
                  <Input value={s.textPage} onChange={(e) => set({ textPage: e.target.value })} />
                </Field>
                <Field label="Hide on these pages">
                  <Textarea
                    rows={2}
                    value={hide}
                    onChange={(e) => setHide(e.target.value)}
                    placeholder="/checkout/*"
                    className="font-mono !text-[15px]"
                  />
                </Field>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-medium">Also show recent actions</span>
                  <Toggle checked={s.showRecent} onChange={(v) => set({ showRecent: v })} />
                </div>
                {s.showRecent && (
                  <div className="space-y-2">
                    {recent.map(([ev, label], i) => (
                      <div key={i} className="flex gap-2">
                        <Input
                          value={ev}
                          list="rt-widget-events"
                          placeholder="Event, like Signup"
                          onChange={(e) =>
                            set({
                              recentEvents: Object.fromEntries(
                                recent.map(([k, v], j) => (j === i ? [e.target.value, v] : [k, v])),
                              ),
                            })
                          }
                          className="font-mono !text-[15px]"
                        />
                        <Input
                          value={label}
                          placeholder="started a free trial"
                          onChange={(e) =>
                            set({
                              recentEvents: Object.fromEntries(
                                recent.map(([k, v], j) => (j === i ? [k, e.target.value] : [k, v])),
                              ),
                            })
                          }
                        />
                        <IconButton
                          icon="trash"
                          label="Remove"
                          onClick={() => set({ recentEvents: Object.fromEntries(recent.filter((_, j) => j !== i)) })}
                        />
                      </div>
                    ))}
                    <datalist id="rt-widget-events">
                      {(events.data ?? []).map((e) => (
                        <option key={e.name} value={e.name} />
                      ))}
                    </datalist>
                    <div className="flex flex-wrap items-center gap-3">
                      {recent.length < 10 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => set({ recentEvents: { ...s.recentEvents, '': '' } })}
                        >
                          Add an action
                        </Button>
                      )}
                      <Select
                        aria-label="Say where"
                        value={s.place}
                        onChange={(e) => set({ place: e.target.value as WidgetSettings['place'] })}
                        className="!h-9 !w-auto !text-[15px]"
                      >
                        <option value="city">Say the city</option>
                        <option value="country">Say only the country</option>
                        <option value="none">Don't say where</option>
                      </Select>
                    </div>
                  </div>
                )}
              </section>
            </More>
          </fieldset>
          {isAdmin && (
            <div className="flex justify-end">
              <Button variant="primary" loading={busy} onClick={() => void save()}>
                Save
              </Button>
            </div>
          )}
        </More>
      )}
    </Stack>
  );
  const paste = (
    <Group title="Not using our tracker? Paste this">
      <CodeBlock code={w.data.snippet} wrap />
      <div className="mt-4">
        <More label="Badge and proof page">
          <img src={w.data.badge} alt="Live visitors badge" className="h-5" />
          <CodeBlock code={`<a href="${w.data.verified}"><img src="${w.data.badge}" alt="Live visitors"></a>`} wrap />
          <a
            href={w.data.verified}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-[16px] font-medium underline underline-offset-4"
          >
            {w.data.verified.replace(/^https?:\/\//, '')} <Icon name="external" size={13} />
          </a>
          {isAdmin && (
            <div>
              <button
                type="button"
                onClick={() => setRotate(true)}
                className="press text-[16px] font-medium text-muted hover:text-ink"
              >
                Change the widget key
              </button>
            </div>
          )}
        </More>
      </div>
    </Group>
  );
  return (
    <Stack>
      <Panes
        id="widget"
        className="space-y-3"
        panes={[
          { key: 'earth', label: 'Earth', icon: 'globe', body: earth },
          { key: 'bubble', label: 'Bubble', icon: 'chat', body: bubble },
          { key: 'paste', label: 'Code', icon: 'code', body: paste },
        ]}
      />
      <Confirm
        open={rotate}
        onClose={() => setRotate(false)}
        title="Change the widget key?"
        confirmLabel="Change key"
        onConfirm={async () => {
          if (
            await attempt(
              () => send('POST', `${base}/widget/rotate-key`),
              'New key ready. Update the snippet on your site.',
            )
          )
            w.reload();
        }}
      >
        The old snippet and badge stop working until you paste the new ones.
      </Confirm>
    </Stack>
  );
}

// team

interface Member {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  joined_at: number;
  last_login_at: number | null;
}
interface Invite {
  id: string;
  email: string;
  role: Role;
  created_at: number;
  expires_at: number;
}
const ROLE_HELP: Record<Role, string> = {
  viewer: 'Sees the dashboards',
  member: 'Also makes links, goals, funnels and notes',
  admin: 'Also settings, connections, alerts and the team',
  owner: 'Also billing and deleting the workspace',
};

function TeamTab() {
  const { site, team, me, isAdmin, isOwner, isDemo, reloadMe } = useApp();
  const teamId = site.team_id ?? '';
  const m = useData<{ members: Member[]; invites: Invite[] }>(teamId ? `/api/teams/${teamId}/members` : null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(team?.name ?? '');
  const [remove, setRemove] = useState<Member | null>(null);
  const [delTeam, setDelTeam] = useState(false);
  // When the server can't email the invite, its link is handed over here instead.
  const [link, setLink] = useState<{ to: string; url: string } | null>(null);
  const myId = me?.user?.id;
  const roles: Role[] = isOwner ? ['viewer', 'member', 'admin', 'owner'] : ['viewer', 'member', 'admin'];

  if (m.error) return <ErrorNote error={m.error} onRetry={m.reload} />;
  if (!m.data) return <Spinner />;

  return (
    <Stack>
      {isAdmin && (
        <Row title="Name">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(() => send('PATCH', `/api/teams/${teamId}`, { name }), 'Saved').then(
                (ok) => ok && reloadMe(),
              );
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="!w-[220px] max-sm:!w-[172px]"
              aria-label="Workspace name"
            />
            {name.trim() && name !== team?.name && (
              <Button type="submit" variant="primary">
                Save
              </Button>
            )}
          </form>
        </Row>
      )}
      <section className="card py-3">
        <ul>
          {m.data.members.map((x) => {
            const canChange = isAdmin && (x.role !== 'owner' || isOwner);
            return (
              <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-hover-strong text-[16px] font-semibold">
                  {(x.name || x.email)[0]?.toUpperCase()}
                </span>
                <div className="min-w-[160px] flex-1">
                  <div className="truncate text-[16px] font-medium">
                    {x.name || x.email.split('@')[0]} {x.id === myId && <span className="text-muted">· you</span>}
                  </div>
                  <div className="truncate text-sm text-muted">
                    {x.email} · {x.last_login_at ? timeAgo(x.last_login_at) : 'never logged in'}
                  </div>
                </div>
                {canChange ? (
                  <Select
                    aria-label="Role"
                    value={x.role}
                    onChange={(e) =>
                      void attempt(
                        () => send('PATCH', `/api/teams/${teamId}/members/${x.id}`, { role: e.target.value }),
                        'Saved',
                      ).then(m.reload)
                    }
                    className="!h-10 !w-[120px]"
                    title={ROLE_HELP[x.role]}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {r[0]!.toUpperCase() + r.slice(1)}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="text-sm capitalize text-muted" title={ROLE_HELP[x.role]}>
                    {x.role}
                  </span>
                )}
                {!isDemo && (canChange || x.id === myId) && (
                  <IconButton
                    icon={x.id === myId ? 'logout' : 'x'}
                    label={x.id === myId ? 'Leave workspace' : 'Remove'}
                    onClick={() => setRemove(x)}
                  />
                )}
              </li>
            );
          })}
          {m.data.invites.map((i) => (
            <li key={i.id} className="flex items-center gap-4 px-6 py-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-hover text-[16px] font-semibold text-muted">
                {i.email[0]?.toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[16px] text-muted">{i.email}</div>
                <div className="truncate text-sm text-faint">Invited · expires {shortDate(i.expires_at)}</div>
              </div>
              <span className="text-sm capitalize text-muted">{i.role}</span>
              {isAdmin && (
                <IconButton
                  icon="x"
                  label="Cancel invite"
                  onClick={() =>
                    void attempt(() => send('DELETE', `/api/teams/${teamId}/invites/${i.id}`), 'Invite cancelled').then(
                      m.reload,
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
      </section>
      {isAdmin && (
        <section className="card p-6">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              const to = email.trim();
              try {
                const r = await send<{ url?: string; emailed?: boolean }>('POST', `/api/teams/${teamId}/invites`, {
                  email: to,
                  role,
                });
                if (r.emailed === false && r.url) setLink({ to, url: r.url });
                else toast(`Invite sent to ${to}`);
                setEmail('');
                m.reload();
              } catch (err) {
                toast((err as Error).message, 'bad');
              }
              setBusy(false);
            }}
          >
            <Input
              aria-label="Email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="!min-w-[200px] !flex-1 !w-auto"
            />
            <Select
              aria-label="Role"
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="!w-[120px]"
              title={ROLE_HELP[role]}
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r[0]!.toUpperCase() + r.slice(1)}
                </option>
              ))}
            </Select>
            <Button type="submit" variant="primary" loading={busy}>
              Invite
            </Button>
          </form>
          {link && (
            <div className="mt-5">
              <CopyField
                mono={false}
                label={<span className="text-[16px]">Send this link to {link.to}</span>}
                value={link.url}
              />
              <p className="mt-2 text-[16px] text-muted">It works for that email only, for 7 days.</p>
            </div>
          )}
        </section>
      )}
      {isOwner && (
        <Bottom>
          <TextAction icon="trash" danger onClick={() => setDelTeam(true)}>
            Delete workspace
          </TextAction>
        </Bottom>
      )}

      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={remove?.id === myId ? 'Leave this workspace?' : `Remove ${remove?.email}?`}
        confirmLabel={remove?.id === myId ? 'Leave' : 'Remove'}
        onConfirm={async () => {
          if (!remove) return;
          if (
            await attempt(
              () => send('DELETE', `/api/teams/${teamId}/members/${remove.id}`),
              remove.id === myId ? 'You left the workspace' : 'Removed',
            )
          ) {
            if (remove.id === myId) window.location.href = '/';
            else m.reload();
          }
        }}
      >
        {remove?.id === myId
          ? 'You will lose access to its websites.'
          : 'They lose access right away. Their past changes stay.'}
      </Confirm>
      <Confirm
        open={delTeam}
        onClose={() => setDelTeam(false)}
        title={`Delete ${team?.name}?`}
        typeToConfirm={team?.name}
        password={Boolean(me?.user?.has_password)}
        confirmLabel="Delete forever"
        onConfirm={async (password) => {
          const done = await attempt(
            () => send('DELETE', `/api/teams/${teamId}`, { confirm: team?.name, ...(password ? { password } : {}) }),
            'Workspace deleted',
          );
          if (done) window.location.href = '/';
          return done;
        }}
      >
        Every website, visit, payment and report in this workspace is deleted.
      </Confirm>
    </Stack>
  );
}

// connect AI

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scope: 'read' | 'write';
  site_id: string | null;
  created_at: number;
  last_used_at: number | null;
  /** the AI the CLI ran inside when it made this key; null for keys made by hand */
  ai?: Client | null;
}
interface Grant {
  family: string;
  name: string;
  scope: string;
  created_at: number;
  /** when the app last came back for a fresh token */
  used_at?: number;
  ai?: Client;
}
/** One AI connection, whether it signed in or uses a key the CLI made. */
interface Link {
  id: string;
  kind: 'app' | 'key';
  ai: Client;
  name: string;
  scope: string;
  at: number | null;
  since: number;
}
type Client = AiApp;

const PROMPTS = [
  'Which sources brought paying customers this month?',
  'Why did signups drop yesterday?',
  'What should I fix first on my site to sell more?',
  'How do I connect my payments?',
];

function PromptLine({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(text)}
      className="press flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-[16px] hover:bg-hover"
      title="Copy"
    >
      <span className="min-w-0">{text}</span>
      <Icon name={copied ? 'check' : 'copy'} size={15} className="shrink-0 text-faint" />
    </button>
  );
}

function AiTab() {
  const { site, isAdmin, me } = useApp();
  const url = `${me?.features?.appUrl ?? window.location.origin}/mcp`;
  const teamId = site.team_id ?? '';
  // Checked every 10 s, so an AI connected in another tab shows up here by itself.
  const k = useData<{ keys: ApiKey[]; apps: Grant[] }>(isAdmin && teamId ? `/api/teams/${teamId}/keys` : null, 10_000);
  const links = useMemo<Link[]>(
    () =>
      k.data
        ? [
            ...k.data.apps.map(
              (a): Link => ({
                id: a.family,
                kind: 'app',
                ai: a.ai ?? 'other',
                name: a.name,
                scope: a.scope,
                at: a.used_at ?? null,
                since: a.created_at,
              }),
            ),
            ...k.data.keys.flatMap((x): Link[] =>
              x.ai
                ? [
                    {
                      id: x.id,
                      kind: 'key',
                      ai: x.ai,
                      name: x.name,
                      scope: x.scope,
                      at: x.last_used_at,
                      since: x.created_at,
                    },
                  ]
                : [],
            ),
          ]
        : [],
    [k.data],
  );
  const linked = (id: Client) => links.filter((l) => l.ai === id);
  // Opens on the first AI that is already connected, so the first thing seen is that it works.
  const [chosen, setClient] = useState<Client | null>(null);
  const client = chosen ?? ALL_APPS.find(([id]) => linked(id).length)?.[0] ?? 'claude';
  const mine = linked(client);
  const [another, setAnother] = useState(false);
  useEffect(() => setAnother(false), [client]);
  const [make, setMake] = useState(false);
  const [draft, setDraft] = useState({ name: '', scope: 'read' as 'read' | 'write', thisSite: true });
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<{ kind: 'key' | 'app'; id: string; name: string } | null>(null);

  const apps = (
    <section className="card p-4 sm:p-6">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 className="card-h">{'Your AI runs RankTape'}</h2>
        {links.length > 0 && <span className="text-sm text-muted">{links.length} connected</span>}
      </div>
      <div className="mt-4">
        <AppPicker value={client} onChange={setClient} linked={(id) => linked(id).length > 0} />
      </div>
      <div key={client} className="step-in mt-4">
        {mine.length > 0 && (
          <div className="rounded-2xl bg-hover px-4 py-3">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Icon name="check" size={16} strokeWidth={2.6} />
              Connected
            </div>
            <ul className="mt-1">
              {mine.map((l) => (
                <li key={l.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[16px] font-medium">{l.name}</div>
                    <div className="text-sm text-muted">
                      {l.scope === 'write' ? 'Can read and change' : 'Read only'} ·{' '}
                      {l.at ? `used ${timeAgo(l.at)}` : `connected ${timeAgo(l.since)}`}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setRevoke({ kind: l.kind, id: l.id, name: l.name })}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {mine.length > 0 && !another ? (
          <Button className="mt-3" size="sm" variant="secondary" icon="plus" onClick={() => setAnother(true)}>
            Connect another
          </Button>
        ) : (
          <div className={mine.length ? 'step-in mt-4' : ''}>
            <HowToConnect app={client} url={url} />
          </div>
        )}
      </div>
    </section>
  );
  const ask = (
    <Group title="Then ask">
      <div className="-mx-3">
        {PROMPTS.map((p) => (
          <PromptLine key={p} text={p} />
        ))}
      </div>
    </Group>
  );
  const keys = isAdmin && k.data && (
    <Group
      title="Keys"
      action={
        <Button size="sm" variant="secondary" onClick={() => setMake(true)}>
          New key
        </Button>
      }
    >
      {k.data.keys.some((x) => !x.ai) ? (
        <ul className="-mx-1">
          {k.data.keys
            .filter((x) => !x.ai)
            .map((x) => (
              <li key={x.id} className="flex items-center gap-3 px-1 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[16px] font-medium">{x.name}</div>
                  <div className="truncate text-sm text-muted">
                    <span className="font-mono text-[15px]">{x.prefix}…</span> ·{' '}
                    {x.scope === 'write' ? 'read and change' : 'read only'} ·{' '}
                    {x.last_used_at ? timeAgo(x.last_used_at) : 'never used'}
                  </div>
                </div>
                <IconButton
                  icon="x"
                  label="Revoke"
                  onClick={() => setRevoke({ kind: 'key', id: x.id, name: x.name })}
                />
              </li>
            ))}
        </ul>
      ) : (
        <p className="text-[16px] text-muted">For tools that can't sign in.</p>
      )}
    </Group>
  );
  return (
    <Stack>
      <Panes
        id="ai-apps"
        className="space-y-3"
        panes={[
          { key: 'apps', label: 'Connect', icon: 'ai', body: apps },
          { key: 'ask', label: 'Ask', icon: 'chat', body: ask },
          keys ? { key: 'keys', label: 'Keys', icon: 'key', body: keys } : null,
        ]}
      />

      <Modal
        open={make}
        onClose={() => setMake(false)}
        title="New key"
        footer={
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await attempt(async () => {
                const r = await send<{ key: string }>('POST', `/api/teams/${teamId}/keys`, {
                  name: draft.name || 'API key',
                  scope: draft.scope,
                  siteId: draft.thisSite ? site.id : undefined,
                });
                setCreated(r.key);
                setMake(false);
                k.reload();
              });
              setBusy(false);
            }}
          >
            Create key
          </Button>
        }
      >
        <div className="space-y-4">
          <Field label="Name">
            <Input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="My laptop"
              autoFocus
            />
          </Field>
          <Tabs
            size="md"
            value={draft.scope}
            onChange={(scope) => setDraft({ ...draft, scope })}
            options={[
              ['read', 'Read only'],
              ['write', 'Read and change'],
            ]}
          />
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Only {site.domain}</span>
            <Toggle checked={draft.thisSite} onChange={(v) => setDraft({ ...draft, thisSite: v })} />
          </div>
        </div>
      </Modal>
      <Modal
        open={!!created}
        onClose={() => setCreated(null)}
        title="Copy your key now"
        footer={
          <Button variant="primary" onClick={() => setCreated(null)}>
            Done
          </Button>
        }
      >
        <div className="space-y-3 text-[16px] text-muted">
          <p>You won't see it again.</p>
          {created && <CopyField value={created} />}
        </div>
      </Modal>
      <Confirm
        open={!!revoke}
        onClose={() => setRevoke(null)}
        title={`Remove ${revoke?.name}?`}
        confirmLabel="Remove access"
        onConfirm={async () => {
          if (!revoke) return;
          const path = revoke.kind === 'key' ? `keys/${revoke.id}` : `apps/${revoke.id}`;
          if (await attempt(() => send('DELETE', `/api/teams/${teamId}/${path}`), 'Access removed')) k.reload();
        }}
      >
        It stops working within a minute.
      </Confirm>
    </Stack>
  );
}

// account

const THEMES: Array<[ThemeChoice, string]> = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'Auto'],
];

function AccountTab() {
  const { me, reloadMe, isDemo } = useApp();
  const theme = useThemeChoice();
  const u = me?.user;
  const [name, setName] = useState(u?.name ?? '');
  const [busy, setBusy] = useState('');
  const [del, setDel] = useState(false);
  if (!u) return null;
  return (
    <Stack>
      <section className="card flex items-center gap-5 p-4 sm:p-6">
        <span className="grid h-[72px] w-[72px] shrink-0 place-items-center rounded-full bg-ink text-[26px] font-semibold text-page max-sm:hidden">
          {(u.name || u.email)[0]?.toUpperCase()}
        </span>
        <form
          className="min-w-0 flex-1"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy('name');
            if (await attempt(() => send('PATCH', '/api/auth/me', { name }), 'Saved')) reloadMe();
            setBusy('');
          }}
        >
          <div className="flex gap-2">
            <Input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
            <Button
              type="submit"
              variant={name !== (u.name ?? '') ? 'primary' : 'secondary'}
              disabled={name === (u.name ?? '')}
              loading={busy === 'name'}
            >
              Save
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 pl-0.5 text-[16px] text-muted">
            <span className="truncate">{u.email}</span>
            {!u.email_verified_at && me?.features.email && (
              <button
                type="button"
                className="press font-medium text-ink underline underline-offset-4"
                onClick={() => void attempt(() => send('POST', '/api/auth/verify/resend'), 'Confirmation email sent')}
              >
                Confirm it
              </button>
            )}
          </div>
        </form>
      </section>

      <Row title="Theme">
        <Tabs size="md" value={theme} onChange={setTheme} options={THEMES} />
      </Row>
      {!isDemo && <WaysIn hasPassword={Boolean(u.has_password)} onChanged={reloadMe} />}

      <Bottom>
        <TextAction
          icon="logout"
          onClick={() => void send('POST', '/api/auth/logout').finally(() => (window.location.href = '/'))}
        >
          Log out
        </TextAction>
        {!isDemo && (
          <TextAction icon="trash" onClick={() => setDel(true)}>
            Delete account
          </TextAction>
        )}
      </Bottom>

      <Confirm
        open={del}
        onClose={() => setDel(false)}
        title="Delete your account?"
        typeToConfirm={u.email}
        password={Boolean(u.has_password)}
        confirmLabel="Delete forever"
        onConfirm={async (password) => {
          const done = await attempt(
            () => send('DELETE', '/api/auth/me', { confirm: u.email, ...(password ? { password } : {}) }),
            'Account deleted',
          );
          if (done) window.location.href = '/';
          return done;
        }}
      >
        Your login is deleted, and so are workspaces where you are the only member, with their websites and data. Every
        computer and AI you connected is disconnected. Workspaces shared with others stay.
      </Confirm>
    </Stack>
  );
}

// page

export default function Settings() {
  const { route, site, me } = useApp();
  const tabs = settingsTabs(me, site);
  const tab: Tab =
    route.view === 'alerts' ? 'alerts' : ((tabs.find(([t]) => t === route.params.tab)?.[0] ?? 'site') as Tab);
  return (
    // Where you are is the row of places at the top; one steady column under it, the width a form reads best
    // at.
    <div key={`${site.id}:${tab}`} className="fade-in mx-auto min-w-0 max-w-[860px] lg:pt-2">
      {tab === 'site' && <SiteTab />}
      {tab === 'install' && <InstallTab />}
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'tools' && (
        <div className="space-y-4">
          <PosthogCard />
          <SemrushCard />
        </div>
      )}
      {tab === 'ai' && <AiTab />}
      {tab === 'alerts' && (
        <Suspense fallback={<Spinner />}>
          <Alerts />
        </Suspense>
      )}
      {tab === 'areas' && (
        <Suspense fallback={<Spinner />}>
          <Areas />
        </Suspense>
      )}
      {tab === 'private' && (
        <Suspense fallback={<Spinner />}>
          <Private />
        </Suspense>
      )}
      {tab === 'recordings' && (
        <Suspense fallback={<Spinner />}>
          <Recordings />
        </Suspense>
      )}
      {tab === 'notice' && <NoticeTab />}
      {tab === 'widget' && <WidgetTab />}
      {tab === 'team' && <TeamTab />}
      {tab === 'account' && <AccountTab />}
    </div>
  );
}
