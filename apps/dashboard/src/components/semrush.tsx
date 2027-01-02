import { useState } from 'react';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { compact, money, shortDate } from '../format';
import { navigate } from '../router';
import { Icon } from './icons';
import { Lines } from './Lines';
import { Sign } from './Sign';
import { Button, Confirm, ErrorNote, Field, InfoTip, Input, Seg, Select, Spinner } from './ui';

/** What the server says about a Semrush connection (apps/server/src/connect/semrush.ts). */
interface SemrushLink {
  country: string;
  device: 'DESKTOP' | 'MOBILE';
  size: number;
  connected_at: number;
  read_at: number | null;
  month: string | null;
  total: number | null;
  status: 'waiting' | 'ok' | 'error';
  error: string | null;
}
interface SemrushPage {
  path: string;
  keywords: Array<{
    keyword: string;
    position: number;
    previous: number | null;
    volume: number;
  }>;
  estimate: number;
  visits: number;
  buyers: number;
  revenue: number;
}
interface SemrushData {
  link: SemrushLink | null;
  pages: SemrushPage[];
}

const SIZES = [100, 500, 1000] as const;
/** Each line costs 10 of the owner's Semrush units, and the total 10 more (Semrush's v4 price list). */
const units = (size: number) => size * 10 + 10;
// The Googles most of our owners sell in. Any other two-letter code still works from the server.
const COUNTRIES = [
  'us',
  'gb',
  'in',
  'ca',
  'au',
  'de',
  'fr',
  'es',
  'it',
  'nl',
  'br',
  'mx',
  'jp',
  'sg',
  'ae',
  'za',
  'se',
  'pl',
  'tr',
  'id',
];
const countryName = (c: string) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(c.toUpperCase()) ?? c.toUpperCase();
  } catch {
    return c.toUpperCase();
  }
};
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return y && mo
    ? new Date(Date.UTC(y, mo - 1, 15)).toLocaleString('en', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : m;
};

/** Settings → Other tools: connect Semrush with the owner's own key, see when it was read, disconnect. */
export function SemrushCard() {
  const { base, isAdmin } = useApp();
  const [open, setOpen] = useState(false);
  const q = useData<SemrushData>(`${base}/semrush`);
  if (!q.data)
    return (
      <section className="card grid h-48 place-items-center p-6 text-muted">
        {q.error ? <ErrorNote error={q.error} onRetry={q.reload} /> : <Spinner />}
      </section>
    );
  const link = q.data.link;
  return (
    <section className="card p-6">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.012em]">Semrush</h2>
          <p className="mt-1 text-[16px] leading-snug text-muted">
            Its searches, next to the visits and sales they brought.
          </p>
        </div>
        {link ? (
          <span className="shrink-0 text-[15px] text-muted">Connected {shortDate(link.connected_at)}</span>
        ) : (
          <Button className="shrink-0 !bg-hover" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Close' : 'Connect'}
          </Button>
        )}
      </div>
      <div className={!link && !open ? 'hidden' : 'mt-5'}>
        {link ? (
          <Linked link={link} canChange={isAdmin} onChange={q.reload} />
        ) : (
          <LinkForm readOnly={!isAdmin} onDone={q.reload} />
        )}
      </div>
    </section>
  );
}

function Linked({ link, canChange, onChange }: { link: SemrushLink; canChange: boolean; onChange: () => void }) {
  const { base } = useApp();
  const [ask, setAsk] = useState(false);
  return (
    <div className="space-y-4">
      {link.status === 'error' ? (
        <div className="flex items-start gap-2.5 text-[16px] text-ink-2">
          <i className="ml-1 mt-2 h-[8px] w-[8px] shrink-0 rounded-full bg-critical" aria-hidden />
          <span>{link.error ?? 'Semrush stopped answering.'} Disconnect and connect again with a working key.</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="tnum text-[32px] font-semibold leading-none tracking-[-0.02em]">
            {compact(link.total ?? 0)}
          </span>
          <span className="text-[16px] text-ink-2">
            searches you rank for
            {link.month ? ` in ${monthName(link.month)}` : ''}
          </span>
        </div>
      )}
      <p className="text-[15px] text-muted">
        {countryName(link.country)} · {link.device === 'MOBILE' ? 'phones' : 'computers'} · top {compact(link.size)}{' '}
        read
        {link.read_at ? ` ${shortDate(link.read_at)}, next ${shortDate(link.read_at + 30 * 86_400_000)}` : ''} · about{' '}
        {compact(units(link.size))} of your Semrush units a month
      </p>
      {canChange && (
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => navigate({ view: 'seo', params: {} })}>
            See it on Search
          </Button>
          <Button variant="ghost" onClick={() => setAsk(true)}>
            Disconnect
          </Button>
        </div>
      )}
      <Confirm
        open={ask}
        onClose={() => setAsk(false)}
        title="Disconnect Semrush?"
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (await attempt(() => send('DELETE', `${base}/semrush`), 'Semrush disconnected')) {
            setAsk(false);
            onChange();
          }
        }}
      >
        We stop reading Semrush and forget its key and what it said.
      </Confirm>
    </div>
  );
}

/** People who can look but not change anything (the demo, some teammates) see the same form, switched off. */
function LinkForm({ readOnly, onDone }: { readOnly: boolean; onDone: () => void }) {
  const { base } = useApp();
  const [key, setKey] = useState('');
  const [country, setCountry] = useState('us');
  const [device, setDevice] = useState<'DESKTOP' | 'MOBILE'>('DESKTOP');
  const [size, setSize] = useState<number>(100);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const ok = await attempt(
          () =>
            send('POST', `${base}/semrush`, {
              key: key.trim(),
              country,
              device,
              size,
            }),
          'Semrush connected',
        );
        setBusy(false);
        if (ok) onDone();
      }}
    >
      <fieldset disabled={readOnly} className="space-y-4">
        <Field
          label="Semrush API key"
          hint="In Semrush: profile → API Keys → create a v4 key, read-only. Needs Semrush API units."
        >
          <Input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Paste the key"
          />
        </Field>
        <div className="flex flex-wrap gap-4">
          <Field label="Google of">
            <Select value={country} onChange={(e) => setCountry(e.target.value)} className="min-w-[200px]">
              {COUNTRIES.map((c) => (
                <option key={c} value={c}>
                  {countryName(c)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Searches on">
            <Seg role="radiogroup" aria-label="Device">
              {(['DESKTOP', 'MOBILE'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={device === d}
                  aria-selected={device === d}
                  onClick={() => setDevice(d)}
                >
                  {d === 'DESKTOP' ? 'Computers' : 'Phones'}
                </button>
              ))}
            </Seg>
          </Field>
        </div>
        <Field
          label="Searches to read each month"
          hint={`About ${compact(units(size))} of your Semrush units a month, read once a month.`}
        >
          <Seg role="radiogroup" aria-label="Searches to read">
            {SIZES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={size === s}
                aria-selected={size === s}
                onClick={() => setSize(s)}
              >
                {compact(s)}
              </button>
            ))}
          </Seg>
        </Field>
      </fieldset>
      <div className="flex items-center justify-end gap-3 pt-1">
        {readOnly ? (
          <span className="text-[16px] text-muted">An admin of this website can connect it.</span>
        ) : (
          <Button variant="primary" type="submit" loading={busy} disabled={key.trim().length < 16 || busy}>
            Connect Semrush
          </Button>
        )}
      </div>
    </form>
  );
}

/** A position, and which way it moved since Semrush's month before: "#3 +2". */
function Rank({ k }: { k: SemrushPage['keywords'][number] }) {
  const moved = k.previous === null ? null : k.previous - k.position;
  return (
    <span
      className="inline-flex items-baseline gap-1.5 rounded-[8px] bg-hover px-2 py-0.5 text-[15px]"
      title={`${compact(k.volume)} searches a month${k.previous === null ? ', new this month' : `, was #${k.previous}`}`}
    >
      <span className="truncate">{k.keyword}</span>
      <span className="tnum font-medium">#{k.position}</span>
      {k.previous !== null && moved !== 0 && (
        <Sign now={k.previous} before={k.position} as={moved!} than="places a month before" sure={false} small />
      )}
    </span>
  );
}

/**
 * The Search page's Semrush card: each page Semrush says ranks, its searches, the visits Semrush expects a
 * month, and what Google really sent in the last 30 days. Nothing shows until Semrush is connected.
 */
export function SemrushPages() {
  const { base, site } = useApp();
  const q = useData<SemrushData>(`${base}/semrush`);
  const d = q.data;
  const [open, setOpen] = useState<string | null>(null);
  if (!d?.link || !d.pages.length) return null;
  const most = Math.max(1, ...d.pages.map((p) => p.visits));
  return (
    <section className="card rise p-4 sm:p-6" aria-label="Expected and came">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Expected, and came</h2>
        <InfoTip>
          What Semrush expects a month{d.link.month ? ` (${monthName(d.link.month)})` : ''}, and beside it who really
          came from Google in the last 30 days. Press a page for its searches.
        </InfoTip>
      </header>
      <Lines
        rows={d.pages}
        id={(p) => p.path}
        name={(p) => p.path}
        mono
        bar={(p) => (p.visits / most) * 100}
        cols={[
          { key: 'expects', head: 'Expected', w: 92, phone: 0, get: (p) => compact(p.estimate) },
          { key: 'came', head: 'Came', w: 72, phone: 52, strong: true, get: (p) => compact(p.visits) },
          {
            key: 'money',
            head: 'Money',
            w: 84,
            phone: 58,
            get: (p) => (p.buyers ? money(p.revenue, site.currency, { compact: true }) : ''),
            title: (p) => (p.buyers ? `${compact(p.buyers)} bought` : undefined),
          },
        ]}
        onOpen={(p) => setOpen(open === p.path ? null : p.path)}
        isOpen={(p) => open === p.path}
        body={(p) => (
          <div className="fade-in flex flex-wrap items-center gap-1.5 px-2.5 pb-4 pt-1">
            {p.keywords.map((k) => (
              <Rank key={k.keyword} k={k} />
            ))}
            <button
              type="button"
              onClick={() => navigate({ view: 'overview', filters: { page: p.path } })}
              className="press inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-[15px] font-medium hover:bg-hover"
            >
              Its visitors <Icon name="arrowRight" size={14} />
            </button>
          </div>
        )}
      />
    </section>
  );
}
