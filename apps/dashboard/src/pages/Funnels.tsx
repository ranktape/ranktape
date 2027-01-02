import { useEffect, useMemo, useState } from 'react';
import { attempt, send, useData, type Row } from '../api';
import { useApp } from '../context';
import { compact, FEW_VISITORS } from '../format';
import { setParam, statsQuery } from '../router';
import { rowLabel } from '../components/Breakdown';
import { NoVisits } from '../components/nothing';
import { FunnelFlow } from '../components/FunnelFlow';
import { DimIcon } from '../components/logos';
import { Icon } from '../components/icons';
import { RowBar } from '../components/kit';
import { Lines } from '../components/Lines';
import { Button, Card, Confirm, Drawer, IconButton, Input, Seg, Select, Spinner, Status } from '../components/ui';

interface Step {
  /** a moment is one RankTape knows by itself: nobody has to say what the site calls it */
  kind: 'page' | 'event' | 'goal' | 'moment';
  match: string;
  label?: string;
}
type Win = 'session' | '1d' | '7d' | '30d';
interface Saved {
  id: string;
  name: string;
  steps: Step[];
  window: Win;
}
interface Result {
  window: Win;
  steps: Array<{
    label: string;
    kind: string;
    match: string;
    count: number;
    pct_of_start: number;
    pct_of_previous: number;
    dropped: number;
    median_seconds: number | null;
  }>;
  breakdown?: Array<{ name: string; counts: number[]; conversion: number }>;
}
interface Dropoff {
  step: number;
  total: number;
  next: Array<{ next: string; people: number; pct: number }>;
}

const WINDOWS: Array<[Win, string]> = [
  ['session', 'In one visit'],
  ['1d', 'Within 1 day'],
  ['7d', 'Within 7 days'],
  ['30d', 'Within 30 days'],
];
const MOMENTS: Array<[string, string]> = [
  ['came', 'Came'],
  ['signup', 'Signed up or in'],
  ['checkout', 'Opened the checkout'],
  ['paid', 'Paid'],
];
/** The address of the path that finds itself, beside the ids of the kept ones. */
const TO_MONEY = 'money';
const NEW = 'new';
const BREAKDOWNS: Array<[string, string]> = [
  ['', 'Everyone'],
  ['channel', 'Channel'],
  ['source', 'Source'],
  ['utm_campaign', 'Campaign'],
  ['country', 'Country'],
  ['device', 'Device'],
  ['entry_path', 'Landing page'],
];

export default function Funnels() {
  const { base, route, canEdit } = useApp();
  const [v, setV] = useState(0);
  const saved = useData<Saved[]>(`${base}/funnels?v=${v}`);
  const pages = useData<{ base: string; pages: string[] }>(`${base}/links/pages`);
  const events = useData<Row[]>(`${base}/breakdown?dim=event&limit=50&period=90d`);
  const goals = useData<{ goals: Array<{ id: string; name: string }> }>(`${base}/goals?period=30d`);
  // The way from a visit to the money, drawn from what happens on the site (server: analytics/found.ts).
  const found = useData<{ steps: Step[] | null; window: Win }>(`${base}/funnels/found`);
  const money = found.data?.steps ?? null;
  const asked = route.params.funnel;
  const openId = asked ?? (money ? TO_MONEY : undefined);
  const [steps, setSteps] = useState<Step[]>([]);
  const [win, setWin] = useState<Win>('session');
  const [by, setBy] = useState('');
  const [name, setName] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [drop, setDrop] = useState<Dropoff | null>(null);
  const [del, setDel] = useState<Saved | null>(null);
  const [editing, setEditing] = useState(false);

  // Starting point: an opened funnel, else a smart template from this site's pages and events.
  const template = useMemo<Step[]>(() => {
    const ps = pages.data?.pages ?? [];
    const evs = (events.data ?? []).map((e) => e.name);
    const pricing = ps.find((p) => /pricing|plans/.test(p));
    const signupEvent = evs.find((e) => /sign ?up|register|trial/i.test(e));
    const signupPage = ps.find((p) => /signup|sign-up|register|trial|start/.test(p));
    const buy = evs.find((e) => /purchase|order|paid|subscribe/i.test(e));
    const out: Step[] = [{ kind: 'page', match: '/' }];
    if (pricing) out.push({ kind: 'page', match: pricing });
    if (signupEvent) out.push({ kind: 'event', match: signupEvent });
    else if (signupPage) out.push({ kind: 'page', match: signupPage });
    if (buy) out.push({ kind: 'event', match: buy });
    if (out.length < 2) out.push({ kind: 'page', match: ps.find((p) => p !== '/') ?? '/pricing' });
    return out;
  }, [pages.data, events.data]);

  // "Turn this path into a funnel" from Journeys arrives as ?steps=["/a","/b"].
  const fromPath = route.params.steps;
  useEffect(() => {
    if (!fromPath) return;
    try {
      const arr = JSON.parse(fromPath) as unknown;
      if (Array.isArray(arr) && arr.length >= 2) {
        setSteps(arr.slice(0, 8).map((p) => ({ kind: 'page' as const, match: String(p) })));
        setName('');
      }
    } catch {}
    setParam('steps', null);
  }, [fromPath]);

  useEffect(() => {
    const f = saved.data?.find((x) => x.id === openId);
    if (f) {
      setSteps(f.steps);
      setWin(f.window);
      setName(f.name);
    } else if (openId === TO_MONEY && money) {
      setSteps(money);
      setWin(found.data!.window);
      setName('');
    } else if (!steps.length && pages.data && events.data && (found.data || found.error)) {
      setSteps(template);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, saved.data, template, found.data, found.error]);

  // The first steps come from what the site really has: until they stand here, nothing is asked of anyone.
  // There are always two or more once they are, so none at all means "on the way", also in the moment between
  // the answers and the steps.
  const waiting = !steps.length;
  const valid =
    steps.length >= 2 && steps.every((s) => s.match.trim() && (s.kind !== 'page' || s.match.startsWith('/')));
  const qs = statsQuery(route);

  useEffect(() => {
    setDrop(null);
    if (!valid) {
      setResult(null);
      return;
    }
    const t = setTimeout(() => {
      setRunning(true);
      setError('');
      send<Result>('POST', `${base}/funnels/run?${qs}`, { steps, window: win, breakdown: by || undefined })
        .then(setResult)
        .catch((e: Error) => setError(e.message))
        .finally(() => setRunning(false));
    }, 350);
    return () => clearTimeout(t);
  }, [steps, win, by, qs, base, valid]);

  const update = (i: number, patch: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: -1 | 1) => {
    const n = [...steps];
    const j = i + d;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j]!, n[i]!];
    setSteps(n);
  };
  const showDrop = (i: number) =>
    void send<Dropoff>('POST', `${base}/funnels/run?${qs}`, { steps, window: win, dropoffAt: i + 1 })
      .then(setDrop)
      .catch(() => undefined);

  const opened = saved.data?.find((x) => x.id === openId);
  const first = result?.steps[0]?.count ?? 0;
  const last = result?.steps[result.steps.length - 1];
  const conv = last && first ? last.pct_of_start : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Seg role="tablist" aria-label="Funnels" className="min-w-0">
          {money && (
            <button
              type="button"
              role="tab"
              aria-selected={openId === TO_MONEY}
              onClick={() => setParam('funnel', null)}
              className="shrink-0"
            >
              To the money
            </button>
          )}
          {(saved.data ?? []).map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={openId === f.id}
              onClick={() => setParam('funnel', f.id)}
              className="shrink-0"
            >
              {f.name}
            </button>
          ))}
          {(openId === NEW || (!openId && !waiting)) && (
            <button type="button" role="tab" aria-selected className="shrink-0">
              {name || 'New'}
            </button>
          )}
        </Seg>
        <IconButton
          icon="plus"
          label="New funnel"
          onClick={() => {
            setParam('funnel', money ? NEW : null);
            setSteps(template);
            setName('');
            setEditing(true);
          }}
        />
      </div>

      {error && <Status tone="critical">{error}</Status>}
      {(valid || waiting) && !result && !error && (
        <div className="card grid h-72 place-items-center text-muted">
          <Spinner />
        </div>
      )}
      {!valid && !waiting && (
        <section className="card p-8 text-center">
          <Button variant="primary" icon="edit" onClick={() => setEditing(true)}>
            Choose the steps
          </Button>
        </section>
      )}

      {result && (
        <section className={`card rise p-4 sm:p-5 ${running ? 'opacity-70' : ''} transition-opacity`}>
          <header className="mb-4 flex items-center gap-3">
            {first > 0 && (
              <h2
                className="flex min-w-0 flex-1 items-baseline gap-2.5"
                title={`${win === 'session' ? 'Steps in order, in one visit' : `Steps in order, within ${win.replace('d', ' day')}${win === '1d' ? '' : 's'}`}: ${last?.count ?? 0} of ${first} finished`}
              >
                <span className="num text-[34px]">{first < FEW_VISITORS ? (last?.count ?? 0) : `${conv}%`}</span>
                <span className="tnum truncate text-[16px] text-muted">
                  {first < FEW_VISITORS ? `of ${first}` : 'finish'}
                </span>
              </h2>
            )}
            <Select
              value={by}
              onChange={(e) => setBy(e.target.value)}
              aria-label="Split by"
              className="ml-auto w-auto shrink-0"
            >
              {BREAKDOWNS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
            <IconButton icon="edit" label="Change the steps" onClick={() => setEditing(true)} />
          </header>
          {first === 0 ? (
            <NoVisits icon="funnels" title="Nobody did step 1 in these dates">
              Check the page or event, or pick more days.
            </NoVisits>
          ) : (
            <FunnelFlow steps={result.steps} onDrop={showDrop} />
          )}
        </section>
      )}

      {drop && (
        <Card
          title={`After step ${drop.step}, ${compact(drop.total)} people went…`}
          right={
            <Button size="sm" variant="ghost" icon="x" onClick={() => setDrop(null)}>
              Close
            </Button>
          }
        >
          <ul className="space-y-1.5 text-sm">
            {drop.next.map((n) => (
              <li key={n.next} className="flex min-h-11 items-center gap-3 px-2">
                <span className="min-w-0 flex-1">
                  <span
                    className={`block truncate leading-tight ${n.next === '(left the site)' ? 'text-[16px]' : 'font-mono text-[15px]'}`}
                  >
                    {n.next}
                  </span>
                  <RowBar under w={n.pct} hue={n.next === '(left the site)' ? 'var(--ring-bad)' : undefined} />
                </span>
                <span className="tnum w-[92px] shrink-0 text-right text-[15px] text-ink-2">
                  <b className="font-semibold text-ink">{compact(n.people)}</b> · {n.pct}%
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {result?.breakdown && result.breakdown.length > 0 && (
        <section className="card rise p-3">
          <Lines
            rows={result.breakdown}
            id={(r) => r.name}
            head={BREAKDOWNS.find((b) => b[0] === by)?.[1]}
            icon={(r) => <DimIcon dim={by} value={r.name} size={17} />}
            name={(r) => rowLabel(by, r.name)}
            bar={(r) => (r.conversion / Math.max(1, ...result.breakdown!.map((x) => x.conversion))) * 100}
            cols={[
              ...result.steps.map((s, i) => ({
                key: `s${i}`,
                head: s.label,
                w: 92,
                phone: i === 0 || i === result.steps.length - 1 ? 46 : 0,
                get: (r: NonNullable<Result['breakdown']>[number]) => (
                  <span className="truncate">{compact(r.counts[i] ?? 0)}</span>
                ),
              })),
              { key: 'c', head: 'Finish', w: 62, phone: 52, strong: true, get: (r) => `${r.conversion}%` },
            ]}
          />
        </section>
      )}

      <Drawer open={editing} onClose={() => setEditing(false)} title="Steps" width={440}>
        <ol className="space-y-3">
          {steps.map((s, i) => (
            <li key={i} className="group/step">
              <div className="flex items-center gap-2">
                <span className="tnum w-5 shrink-0 text-[16px] font-semibold text-muted">{i + 1}</span>
                <Select
                  value={s.kind}
                  onChange={(e) => update(i, { kind: e.target.value as Step['kind'], match: '', label: undefined })}
                  className="w-[122px] shrink-0"
                  aria-label={`Step ${i + 1} type`}
                >
                  <option value="page">Page</option>
                  <option value="event">Event</option>
                  <option value="goal">Goal</option>
                  <option value="moment">Moment</option>
                </Select>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => move(i, -1)}
                  disabled={!i}
                  className="press grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink disabled:opacity-30"
                  aria-label={`Move step ${i + 1} up`}
                >
                  <Icon name="chevronDown" size={15} className="rotate-180" />
                </button>
                <button
                  type="button"
                  onClick={() => move(i, 1)}
                  disabled={i === steps.length - 1}
                  className="press grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink disabled:opacity-30"
                  aria-label={`Move step ${i + 1} down`}
                >
                  <Icon name="chevronDown" size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setSteps(steps.filter((_, j) => j !== i))}
                  disabled={steps.length <= 2}
                  className="press grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-down-bad disabled:opacity-30"
                  aria-label={`Remove step ${i + 1}`}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              <div className="mt-1.5 pl-7">
                {s.kind === 'moment' ? (
                  <Select
                    value={s.match}
                    onChange={(e) => update(i, { match: e.target.value, label: undefined })}
                    className="w-full"
                    aria-label={`Step ${i + 1} moment`}
                  >
                    <option value="">Choose a moment…</option>
                    {MOMENTS.map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                ) : s.kind === 'goal' ? (
                  <Select
                    value={s.match}
                    onChange={(e) => update(i, { match: e.target.value })}
                    className="w-full"
                    aria-label={`Step ${i + 1} goal`}
                  >
                    <option value="">Choose a goal…</option>
                    {(goals.data?.goals ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    value={s.match}
                    onChange={(e) => update(i, { match: e.target.value, label: undefined })}
                    list={s.kind === 'page' ? 'rt-funnel-pages' : 'rt-funnel-events'}
                    placeholder={s.kind === 'page' ? '/pricing or /blog/*' : 'Signup'}
                    aria-label={`Step ${i + 1} ${s.kind}`}
                    className="w-full font-mono text-xs"
                  />
                )}
              </div>
            </li>
          ))}
        </ol>
        <datalist id="rt-funnel-pages">
          {(pages.data?.pages ?? []).map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <datalist id="rt-funnel-events">
          {(events.data ?? []).map((e) => (
            <option key={e.name} value={e.name} />
          ))}
        </datalist>
        {steps.length < 8 && (
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            className="mt-3"
            onClick={() => setSteps([...steps, { kind: 'page', match: '' }])}
          >
            Add step
          </Button>
        )}
        <div className="mt-4">
          <Select value={win} onChange={(e) => setWin(e.target.value as Win)} aria-label="Time to finish">
            {WINDOWS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        {canEdit && (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(async () => {
                const f = await send<Saved>('POST', `${base}/funnels`, { name: name || undefined, steps, window: win });
                setV((x) => x + 1);
                setParam('funnel', f.id);
                setEditing(false);
              }, 'Funnel saved');
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name it to keep it"
              aria-label="Name"
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="primary" disabled={!valid}>
              Save
            </Button>
          </form>
        )}
        {canEdit && opened && (
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            className="mt-6"
            onClick={() => {
              setEditing(false);
              setDel(opened);
            }}
          >
            Delete this funnel
          </Button>
        )}
      </Drawer>

      <Confirm
        open={!!del}
        onClose={() => setDel(null)}
        title={`Delete "${del?.name}"?`}
        onConfirm={async () => {
          if (del && (await attempt(() => send('DELETE', `${base}/funnels/${del.id}`), 'Funnel deleted'))) {
            setV((x) => x + 1);
            if (openId === del.id) setParam('funnel', null);
          }
        }}
      >
        Only the saved funnel is deleted; your data stays.
      </Confirm>
    </div>
  );
}
