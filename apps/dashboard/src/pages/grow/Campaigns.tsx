import { useState, type CSSProperties } from 'react';
import { ApiError, send, toast, useData } from '../../api';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { Sign } from '../../components/Sign';
import { InfoTip } from '../../components/ui';
import { useApp } from '../../context';
import { compact, money } from '../../format';
import { navigate } from '../../router';
import { brickShade, trackScale } from '../../campaigns';

/** What GET /:site/campaigns answers (apps/server/src/grow/campaigns.ts). */
type Kind = 'channel' | 'source' | 'entry_path' | 'utm_campaign';
interface Brick {
  kind: Kind;
  value: string;
}
interface Counts {
  people: number;
  sales: number;
  money: number;
}
interface BrickResult extends Counts {
  brick: Brick;
  label: string;
  before: Counts;
}
interface Base {
  id: string;
  goal: string;
  measure: 'people' | 'sales';
  target: number;
  starts: string;
  ends: string;
}
interface Measured extends Base {
  state: 'waiting' | 'running' | 'over';
  day: number;
  days: number;
  currency: string;
  total: Counts;
  before: Counts;
  bricks: BrickResult[];
  pace: number | null;
}
type Listed = Measured | (Base & { failed: true; bricks: Brick[] });
interface Choice extends Brick {
  label: string;
  people: number;
}

const dayName = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const n = (x: number) => x.toLocaleString('en-US');
const unit = (m: Base['measure'], x: number) =>
  m === 'sales' ? (x === 1 ? 'sale' : 'sales') : x === 1 ? 'person' : 'people';
const localDay = (offset = 0) => {
  const t = new Date(Date.now() + offset * 86_400_000);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

/**
 * Campaigns (Grow → Track): a goal, a few doors people come in by, and one result. Each campaign is a bar of
 * blocks filling toward its target: a block's width is what it brought, so the result is visibly the sum of
 * its blocks. Beside it, what the same doors brought in the same time before it started.
 */
export function CampaignsTab() {
  const { base, canEdit, isDemo, isShare } = useApp();
  const q = useData<{ campaigns: Listed[] }>(`${base}/campaigns`);
  const [editing, setEditing] = useState<Listed | 'new' | null>(null);
  const can = canEdit && !isDemo && !isShare;
  const done = () => {
    setEditing(null);
    q.reload();
  };
  if (!q.data) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    return (
      <section className="card p-5 sm:p-8" aria-busy="true">
        <div className="h-6 w-64 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        <div className="mt-5 h-10 w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
      </section>
    );
  }
  const list = q.data.campaigns;
  return (
    <div className="space-y-4" data-campaigns>
      {(can || !list.length) && (
        <header className="flex min-h-11 items-center gap-1 px-1">
          <h2 className="card-h">Campaigns</h2>
          <InfoTip>
            A goal, a few doors people come in by, and one result that is the sum of them. Someone who came in by two
            doors counts once, for the higher one.
          </InfoTip>
          <span className="flex-1" />
          {can && editing === null && (
            <button
              type="button"
              onClick={() => setEditing('new')}
              aria-label="Start a campaign"
              className="btn-ink press inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[16px] font-medium"
            >
              <Icon name="plus" size={16} /> New
            </button>
          )}
        </header>
      )}
      {editing === 'new' && <CampaignForm onDone={done} />}
      {!list.length && editing === null && <Empty can={can} />}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        {list.map((c, i) => (
          <li key={c.id} className={editing !== 'new' && editing?.id === c.id ? 'lg:col-span-2' : ''}>
            {editing !== 'new' && editing?.id === c.id ? (
              <CampaignForm initial={c} onDone={done} />
            ) : (
              <CampaignCard c={c} i={i} can={can && editing === null} onEdit={() => setEditing(c)} onGone={done} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Empty({ can }: { can: boolean }) {
  return (
    <section className="card p-5 sm:p-7">
      <p className="text-[17px] text-ink">“Get named by ChatGPT for invoice apps”</p>
      <div className="mt-3 flex flex-wrap gap-2 text-[15px]">
        {['AI Search', 'From Reddit', 'Landed on /vs/notion'].map((x, i) => (
          <span key={x} className="inline-flex items-center gap-2 rounded-full bg-[var(--sunken)] py-1 pl-2 pr-3">
            <span className="h-3 w-3 rounded-[3px]" style={{ background: brickShade(i) }} />
            {x}
          </span>
        ))}
      </div>
      <p className="mt-3 text-[16px] text-muted">
        {can ? 'Pick the doors and a target. The bar fills as people come in.' : 'The team starts campaigns here.'}
      </p>
    </section>
  );
}

const ICON = 'press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-muted hover:bg-hover hover:text-ink';

function CampaignCard({
  c,
  i,
  can,
  onEdit,
  onGone,
}: {
  c: Listed;
  i: number;
  can: boolean;
  onEdit: () => void;
  onGone: () => void;
}) {
  const { base } = useApp();
  const [sure, setSure] = useState(false);
  const remove = async () => {
    try {
      await send('DELETE', `${base}/campaigns/${c.id}`);
      toast('Campaign deleted');
      onGone();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  };
  const today = localDay();
  const open = (filters: Record<string, string> = {}) =>
    navigate({ view: 'overview', period: 'custom', from: c.starts, to: c.ends < today ? c.ends : today, filters });
  const head = (
    <header className="flex items-start gap-1">
      <h3 className="min-w-0 flex-1 py-2 text-[18px] font-semibold leading-snug tracking-[-0.01em]">{c.goal}</h3>
      {('failed' in c || c.state !== 'waiting') && (
        <button type="button" onClick={() => open()} aria-label="Open on Home" title="Open on Home" className={ICON}>
          <Icon name="overview" size={17} />
        </button>
      )}
      {can && (
        <>
          <button type="button" onClick={onEdit} aria-label="Change" title="Change" className={ICON}>
            <Icon name="edit" size={17} />
          </button>
          <button
            type="button"
            onClick={() => setSure(!sure)}
            aria-expanded={sure}
            aria-label="Delete"
            title="Delete"
            className={ICON}
          >
            <Icon name="trash" size={17} />
          </button>
        </>
      )}
    </header>
  );
  const ask = sure && (
    <div className="open-in mb-2 flex items-center gap-2 rounded-[14px] bg-[var(--sunken)] p-2 pl-4">
      <span className="min-w-0 flex-1 text-[16px]">Delete it?</span>
      <button type="button" onClick={() => setSure(false)} className="key key-sm press">
        Keep
      </button>
      <button type="button" onClick={() => void remove()} className="key key-sm press text-[var(--down-bad)]">
        Yes, delete it
      </button>
    </div>
  );
  if ('failed' in c) {
    return (
      <section className="card p-4 sm:p-6" data-campaign={c.id}>
        {head}
        {ask}
        <p className="mt-1 text-[16px] text-muted">Couldn’t read its numbers just now. They come back on their own.</p>
      </section>
    );
  }
  const key = c.measure === 'sales' ? 'sales' : 'people';
  const so = c.total[key];
  const was = c.before[key];
  const reached = so >= c.target;
  const fine = reached || (c.pace !== null && c.pace >= c.target);
  // Where it stands, in one word: reached, on track, or behind; the sum it comes from is there for whoever
  // points at it.
  const word =
    c.state === 'waiting'
      ? `Starts ${dayName(c.starts)}`
      : reached
        ? 'Reached'
        : c.state === 'over'
          ? 'Ended'
          : c.pace === null
            ? `Day ${c.day} of ${c.days}`
            : fine
              ? 'On track'
              : 'Behind';
  const why =
    c.pace !== null && c.state === 'running'
      ? `At this rate, ${n(c.pace)} by ${dayName(c.ends)}`
      : `${dayName(c.starts)} – ${dayName(c.ends)}`;
  return (
    <section className="card h-full p-4 sm:p-6" data-campaign={c.id} style={{ '--ci': i } as CSSProperties}>
      {head}
      {ask}
      <div className="stand one mt-1">
        <span className="stand-now">
          <span className="num" data-total>
            {n(so)}
          </span>
          <span className="text-[17px] font-medium text-muted">
            of {n(c.target)} {unit(c.measure, c.target)}
          </span>
          {c.state !== 'waiting' && (
            <Sign now={so} before={was} format={n} than="by the same doors, in the same time before it started" />
          )}
        </span>
      </div>
      <Track c={c} scale={trackScale(c.target, so, c.pace)} />
      <div className="mb-1 mt-2.5 flex items-center gap-2 text-[15px] text-muted">
        <span
          className={`inline-flex items-center gap-1.5 font-medium ${fine ? 'text-up-good' : c.state === 'running' && c.pace !== null ? 'text-[var(--down-bad)]' : ''}`}
          title={why}
        >
          {fine && <Icon name="check" size={15} strokeWidth={2.4} />} {word}
        </span>
        <span className="flex-1" />
        <span className="tnum whitespace-nowrap">
          {c.state === 'running'
            ? c.pace === null
              ? `until ${dayName(c.ends)}`
              : `Day ${c.day} of ${c.days}`
            : c.state === 'over'
              ? dayName(c.ends)
              : ''}
        </span>
      </div>
      <Lines
        rows={c.bricks.map((b, j) => ({ ...b, j }))}
        id={(b) => `${b.brick.kind}:${b.brick.value}`}
        icon={(b) => <span className="h-3.5 w-3.5 rounded-[4px]" style={{ background: brickShade(b.j) }} />}
        name={(b) => b.label}
        title={() => 'Open on Home with only this door'}
        onOpen={(b) => open({ [b.brick.kind]: b.brick.value })}
        cols={[
          {
            key: 'money',
            w: 76,
            phone: 64,
            get: (b) => (b.money > 0 ? money(b.money, c.currency, { compact: true }) : ''),
          },
          { key: 'n', w: 62, phone: 52, strong: true, get: (b) => <span data-brick-n>{compact(b[key])}</span> },
        ]}
      />
    </section>
  );
}

/** The bar: the target is the track, each block fills its share, the pale part is where this rate ends up. */
function Track({ c, scale }: { c: Measured; scale: number }) {
  const key = c.measure === 'sales' ? 'sales' : 'people';
  const so = c.total[key];
  const pct = (x: number) => `${Math.min(100, (x / scale) * 100)}%`;
  const label = `${n(so)} of ${n(c.target)} ${unit(c.measure, c.target)}: ${c.bricks.map((b) => `${b.label} ${n(b[key])}`).join(', ')}`;
  return (
    <div className="relative mt-4 h-4" role="img" aria-label={label}>
      <div className="absolute inset-0 rounded-full bg-[var(--s1-bar)]" />
      {c.pace !== null && c.pace > so && (
        <div
          className="absolute inset-y-0 rounded-r-full bg-[var(--d1-soft)]"
          style={{ left: pct(so), width: `calc(${pct(c.pace)} - ${pct(so)})` }}
        />
      )}
      <div className="absolute inset-y-0 left-0 flex gap-[2px] overflow-hidden rounded-full" style={{ width: pct(so) }}>
        {c.bricks.map((b, j) =>
          b[key] > 0 ? (
            <div
              key={j}
              className="brick h-full "
              style={
                { flexGrow: b[key], flexBasis: 0, minWidth: 3, background: brickShade(j), '--i': j } as CSSProperties
              }
            />
          ) : null,
        )}
      </div>
      <div
        className="absolute -bottom-1 -top-1 w-[2px] rounded-full bg-[var(--ink)]"
        style={{ left: `calc(${pct(c.target)} - 1px)` }}
        title={`Target: ${n(c.target)}`}
      />
    </div>
  );
}

const KINDS: Array<{ kind: Kind; title: string }> = [
  { kind: 'channel', title: 'Channels' },
  { kind: 'source', title: 'Sources' },
  { kind: 'entry_path', title: 'Pages they land on' },
  { kind: 'utm_campaign', title: 'Tagged links' },
];

function CampaignForm({ initial, onDone }: { initial?: Listed; onDone: () => void }) {
  const { base } = useApp();
  const choices = useData<{ bricks: Choice[] }>(`${base}/campaigns/bricks`);
  const [goal, setGoal] = useState(initial?.goal ?? '');
  const [measure, setMeasure] = useState<Base['measure']>(initial?.measure ?? 'people');
  const [target, setTarget] = useState(String(initial?.target ?? 100));
  const [starts, setStarts] = useState(initial?.starts ?? localDay());
  const [ends, setEnds] = useState(initial?.ends ?? localDay(27));
  const [bricks, setBricks] = useState<Brick[]>(initial ? initial.bricks.map((b) => ('brick' in b ? b.brick : b)) : []);
  const [own, setOwn] = useState<{ kind: Kind; value: string }>({ kind: 'entry_path', value: '' });
  const [saving, setSaving] = useState(false);
  const [more, setMore] = useState<Set<Kind>>(new Set());
  const has = (b: Brick) => bricks.some((x) => x.kind === b.kind && x.value === b.value);
  const full = bricks.length >= 6;
  const add = (b: Brick) => !has(b) && !full && setBricks([...bricks, { kind: b.kind, value: b.value }]);
  const labelOf = (b: Brick) =>
    choices.data?.bricks.find((x) => x.kind === b.kind && x.value === b.value)?.label ??
    (b.kind === 'entry_path'
      ? `Landed on ${b.value}`
      : b.kind === 'utm_campaign'
        ? `Link tagged “${b.value}”`
        : b.kind === 'source'
          ? `From ${b.value}`
          : b.value);
  const save = async () => {
    setSaving(true);
    try {
      const body = { goal, measure, target: Number(target), starts, ends, bricks };
      if (initial) await send('PUT', `${base}/campaigns/${initial.id}`, body);
      else await send('POST', `${base}/campaigns`, body);
      toast(initial ? 'Campaign changed' : 'Campaign started');
      onDone();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    } finally {
      setSaving(false);
    }
  };
  const field = 'rt-field h-11 bg-hover px-4 text-[17px]';
  return (
    <section className="card p-5 sm:p-6" data-campaign-form>
      <h3 className="text-[19px] font-semibold tracking-[-0.01em]">
        {initial ? 'Change the campaign' : 'A new campaign'}
      </h3>
      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="block md:col-span-2">
          <span className="text-[15px] text-muted">The goal, in a few words</span>
          <input
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            maxLength={140}
            placeholder="Get named by ChatGPT for invoice apps"
            className={`${field} mt-1 block w-full`}
          />
        </label>
        <div>
          <span className="text-[15px] text-muted">Target by the last day</span>
          <div className="mt-1 flex gap-2">
            <input
              type="number"
              min={1}
              inputMode="numeric"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              aria-label="Target"
              className={`${field} w-28`}
            />
            <div className="flex rounded-[12px] bg-[var(--sunken)] p-1" role="radiogroup" aria-label="Counts">
              {(['people', 'sales'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={measure === m}
                  onClick={() => setMeasure(m)}
                  className={`press rounded-[9px] px-3 text-[16px] ${measure === m ? 'bg-[var(--surface)] font-semibold text-ink shadow-[var(--card-shadow)]' : 'text-muted'}`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[15px] text-muted">First day</span>
            <input
              type="date"
              value={starts}
              onChange={(e) => setStarts(e.target.value)}
              className={`${field} mt-1 block w-full`}
            />
          </label>
          <label className="block">
            <span className="text-[15px] text-muted">Last day</span>
            <input
              type="date"
              value={ends}
              min={starts}
              onChange={(e) => setEnds(e.target.value)}
              className={`${field} mt-1 block w-full`}
            />
          </label>
        </div>
      </div>

      <div className="mt-5">
        <p className="text-[15px] text-muted">The doors, most important first ({bricks.length} of 6)</p>
        {bricks.length ? (
          <ol className="mt-2 space-y-1.5">
            {bricks.map((b, j) => (
              <li
                key={`${b.kind}:${b.value}`}
                className="flex items-center gap-2 rounded-[12px] bg-[var(--sunken)] py-1.5 pl-3 pr-1.5"
              >
                <span className="h-3.5 w-3.5 shrink-0 rounded-[4px]" style={{ background: brickShade(j) }} />
                <span className="min-w-0 flex-1 truncate text-[16px]">{labelOf(b)}</span>
                {j > 0 && (
                  <button
                    type="button"
                    aria-label="Move up"
                    onClick={() => setBricks(bricks.map((x, k) => (k === j - 1 ? b : k === j ? bricks[j - 1]! : x)))}
                    className="key key-sm key-icon press"
                  >
                    <Icon name="chevronDown" size={16} className="rotate-180" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Take out"
                  onClick={() => setBricks(bricks.filter((_, k) => k !== j))}
                  className="key key-sm key-icon press"
                >
                  <Icon name="x" size={16} />
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-[16px] text-ink-2">
            Pick one or more below: where you expect this campaign’s people to come from.
          </p>
        )}
      </div>

      <div className="mt-4 space-y-3">
        {choices.data ? (
          KINDS.map(({ kind, title }) => {
            const all = choices.data!.bricks.filter((b) => b.kind === kind);
            if (!all.length) return null;
            const xs = more.has(kind) ? all : all.slice(0, 5);
            return (
              <div key={kind}>
                <p className="text-[15px] text-muted">{title}, last 30 days</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {xs.map((b) => (
                    <button
                      key={b.value}
                      type="button"
                      disabled={has(b) || full}
                      onClick={() => add(b)}
                      className="press inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-3 py-1.5 text-[15px] hover:bg-hover disabled:opacity-40"
                      data-choice
                    >
                      <Icon name="plus" size={14} />
                      <span className="max-w-[16rem] truncate">{b.label}</span>
                      <span className="tnum text-muted">{compact(b.people)}</span>
                    </button>
                  ))}
                  {all.length > xs.length && (
                    <button
                      type="button"
                      onClick={() => setMore(new Set([...more, kind]))}
                      className="key key-sm press text-muted"
                    >
                      {all.length - xs.length} more
                    </button>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <div className="h-9 w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
        )}
        <div>
          <p className="text-[15px] text-muted">Or a new one, before anyone has used it</p>
          <form
            className="mt-1.5 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (own.value.trim()) add({ kind: own.kind, value: own.value.trim() });
              setOwn({ ...own, value: '' });
            }}
          >
            <select
              value={own.kind}
              onChange={(e) => setOwn({ ...own, kind: e.target.value as Kind })}
              aria-label="What kind"
              className={field}
            >
              <option value="entry_path">Page they land on</option>
              <option value="utm_campaign">Tagged link</option>
              <option value="source">Source</option>
            </select>
            <input
              value={own.value}
              onChange={(e) => setOwn({ ...own, value: e.target.value })}
              maxLength={300}
              placeholder={own.kind === 'entry_path' ? '/vs/notion' : own.kind === 'utm_campaign' ? 'launch' : 'Reddit'}
              aria-label="Its name"
              className={`${field} min-w-0 flex-1 basis-40`}
            />
            <button type="submit" disabled={full || !own.value.trim()} className="key press disabled:opacity-40">
              Add
            </button>
          </form>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !goal.trim() || !bricks.length || !(Number(target) >= 1)}
          className="btn-ink inline-flex h-11 items-center rounded-xl px-5 text-[16px] font-medium disabled:opacity-40"
        >
          {saving ? 'Saving…' : initial ? 'Save changes' : 'Start it'}
        </button>
        <button type="button" onClick={onDone} className="key press h-11">
          Cancel
        </button>
      </div>
    </section>
  );
}
