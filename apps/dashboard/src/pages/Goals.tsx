import { useState } from 'react';
import { closestName, type Seen } from '@ranktape/shared';
import { FOUND_EVENTS } from '@ranktape/shared/src/found';
import { attempt, send, useData } from '../api';
import { useApp } from '../context';
import { countMove } from '../dayline';
import { channelLabel, compact, money, timeAgo, goalBy } from '../format';
import { navigate } from '../router';
import { CountUp, RowBar } from '../components/kit';
import { Icon } from '../components/icons';
import { AskAiButton } from '../components/setup';
import { Sign } from '../components/Sign';
import { Button, Confirm, ErrorNote, Field, Input, Modal, Spinner, Tabs } from '../components/ui';

interface GoalStat {
  id: string;
  name: string;
  kind: 'event' | 'page';
  match: string;
  value: number | null;
  completions: number;
  visitors: number;
  /** people who did it in the days these are held against; null when nobody was counting for all of them */
  before?: number | null;
  conversion_rate: number;
  total_value: number;
  revenue: number;
  top_channel: string;
  /** the last time it happened, within 90 days */
  last_at?: number | null;
  /** it happened every day and stopped, while visitors kept coming */
  stopped?: { last_week: number } | null;
  /** never happened: the real event or page it was probably meant to be */
  hint?: Seen | null;
  /** it made itself: the script saw the first one happen */
  found?: boolean;
}
interface GoalsData {
  visitors: number;
  goals: GoalStat[];
  suggestions: Array<Seen & { kind?: 'event' | 'page' }>;
}
interface Options {
  events: Seen[];
  pages: Seen[];
}
type Draft = { id?: string; name: string; kind: 'event' | 'page'; match: string; value: string };

/** A goal nobody had to make says how it counts, in place of an event name the owner never wrote. */
const FOUND_HOW: Record<string, string> = {
  [FOUND_EVENTS.signup]: 'Found by itself · a sign-up form that went through',
  [FOUND_EVENTS.checkout]: 'Found by itself · someone left for the checkout',
  [FOUND_EVENTS.email]: 'Found by itself · an email form that went through',
  [FOUND_EVENTS.contact]: 'Found by itself · a contact form that went through',
};

const EMPTY: Draft = { name: '', kind: 'event', match: '', value: '' };

/**
 * Names most sites use for the moments that matter: a typo of one of these is caught even before the site
 * sends it.
 */
const USUAL = [
  'signup',
  'login',
  'purchase',
  'checkout',
  'subscribe',
  'trial',
  'demo',
  'contact',
  'download',
  'register',
  'lead',
  'upgrade',
  'add_to_cart',
  'booking',
].map((name) => ({ name, count: 1 }));

/** What the goal counts, for whoever points at it. */
const counts = (g: Pick<GoalStat, 'kind' | 'match' | 'found'>) =>
  g.found
    ? (FOUND_HOW[g.match] ?? 'Found by itself')
    : g.kind === 'event'
      ? `Counts “${g.match}”`
      : `Counts visits to ${g.match}`;

/** Everything else about a goal, for whoever points at it. */
function about(g: GoalStat, currency: string): string {
  return [
    counts(g),
    g.completions > 0 ? goalBy(g.completions, g.visitors, g.conversion_rate) : '',
    g.last_at && !g.stopped ? `last one ${timeAgo(g.last_at)}` : '',
    g.top_channel && g.completions > 0 ? `mostly ${channelLabel(g.top_channel)}` : '',
    g.total_value > 0 ? `worth ${money(g.total_value, currency, { compact: true })}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

const did = (kind: 'event' | 'page', match: string) => (kind === 'event' ? `done “${match}”` : `opened ${match}`);

/** For the owner's AI: send the event the goal waits for, from the right moment in their code. */
const sendRequest = (domain: string, g: { name: string; match: string }) =>
  `On ${domain}, send the RankTape event "${g.match}" at the moment it happens${g.name && g.name !== g.match ? ` (the owner's goal "${g.name}")` : ''}: call window.ranktape?.('${g.match}') right after it succeeds, or add data-ranktape-event="${g.match}" to the button that does it. If it isn't clear which moment that is, ask me one short question first. Then deploy the way this project deploys, and tell me in one line where you put it.`;

/** What was probably meant: a real name from the site first, then a usual event name. */
function meant(kind: 'event' | 'page', match: string, real: Seen[]): (Seen & { real: boolean }) | null {
  const near = closestName(match, real);
  if (near) return { ...near, real: true };
  const usual = kind === 'event' ? closestName(match, USUAL, { parts: false }) : null;
  return usual && usual.name !== match.toLowerCase() ? { ...usual, real: false } : null;
}

function GoalEditor({
  draft,
  onClose,
  onSaved,
  onDelete,
}: {
  draft: Draft | null;
  onClose: () => void;
  onSaved: () => void;
  onDelete: (id: string, name: string) => void;
}) {
  const { base, site } = useApp();
  const [d, setD] = useState<Draft>(draft ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const opts = useData<Options>(draft ? `${base}/goals/options` : null);
  const [prev, setPrev] = useState(draft);
  if (draft !== prev) {
    setPrev(draft);
    setD(draft ?? EMPTY);
  }
  const real = (d.kind === 'event' ? opts.data?.events : opts.data?.pages) ?? [];
  const typed = d.match.trim();
  const exact = real.find((s) => s.name === typed);
  const fix = typed && !exact ? meant(d.kind, typed, real) : null;
  // The real ones to pick from, narrowed by what's typed.
  const picks = real
    .filter((s) => s.name !== typed && (!typed || s.name.toLowerCase().includes(typed.toLowerCase())))
    .slice(0, 8);

  const save = async () => {
    setBusy(true);
    const body = {
      name: d.name.trim() || undefined,
      kind: d.kind,
      match: typed,
      value: d.value === '' ? null : Number(d.value),
    };
    const ok = await attempt(
      () => (d.id ? send('PATCH', `${base}/goals/${d.id}`, body) : send('POST', `${base}/goals`, body)),
      d.id ? 'Goal saved' : 'Goal created',
    );
    setBusy(false);
    if (ok) onSaved();
  };
  return (
    <Modal
      open={!!draft}
      onClose={onClose}
      title={d.id ? 'Edit goal' : 'New goal'}
      footer={
        <>
          {d.id && (
            <button
              type="button"
              className="mr-auto text-[16px] font-medium text-down-bad hover:underline"
              onClick={() => onDelete(d.id!, d.name || d.match)}
            >
              Delete goal
            </button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!typed} onClick={() => void save()}>
            {d.id ? 'Save' : 'Create goal'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed) void save();
        }}
      >
        <Tabs
          size="md"
          value={d.kind}
          onChange={(kind) => setD({ ...d, kind, match: '' })}
          options={[
            ['event', 'Someone does something'],
            ['page', 'Someone opens a page'],
          ]}
        />
        <div>
          <Field label={d.kind === 'event' ? 'What they do' : 'Which page'}>
            <Input
              value={d.match}
              onChange={(e) => setD({ ...d, match: e.target.value })}
              placeholder={d.kind === 'event' ? 'signup' : '/thank-you'}
              autoFocus
            />
          </Field>
          <div className="mt-2 min-h-[22px] text-[15px]" aria-live="polite">
            {!typed ? null : exact ? (
              <span className="inline-flex items-center gap-1.5 text-muted">
                <Icon name="check" size={14} /> {compact(exact.count)} times in the last 90 days
              </span>
            ) : fix ? (
              <span className="text-down-bad">
                Nobody has {did(d.kind, typed)}. Did you mean{' '}
                <button
                  type="button"
                  className="font-semibold underline underline-offset-2"
                  onClick={() => setD({ ...d, match: fix.name })}
                >
                  {fix.name}
                </button>
                ?{fix.real ? ` (${compact(fix.count)} times)` : ''}
              </span>
            ) : opts.data ? (
              <span className="text-muted">
                Nobody has {did(d.kind, typed)} yet. It counts from the moment{' '}
                {d.kind === 'event' ? 'your site sends it' : 'someone opens it'}.
              </span>
            ) : null}
          </div>
          {picks.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-[15px] text-muted">
                {d.kind === 'event' ? 'Happening on your site' : 'Pages people open'}
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                {picks.map((s) => (
                  <button
                    key={s.name}
                    type="button"
                    className="max-w-full truncate text-left text-[16px] font-medium hover:underline"
                    onClick={() => setD({ ...d, match: s.name })}
                  >
                    {s.name} <span className="tnum font-normal text-muted">{compact(s.count)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <Field label="Name (optional)">
          <Input
            value={d.name}
            onChange={(e) => setD({ ...d, name: e.target.value })}
            placeholder={typed || 'Signed up'}
          />
        </Field>
        <Field
          label={`Worth each time (${site.currency}, optional)`}
          hint="Without payments here, a value turns signups or leads into money you can compare across sources."
        >
          <Input
            type="number"
            min={0}
            step="any"
            value={d.value}
            onChange={(e) => setD({ ...d, value: e.target.value })}
            placeholder="e.g. 20"
            className="w-40"
          />
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** A line under a goal that isn't working: stopped, or never happened (with the fix). */
function Health({ g, onUse }: { g: GoalStat; onUse: (match: string) => void }) {
  const { site, canEdit } = useApp();
  if (g.stopped)
    return (
      <p className="px-2.5 pb-3 text-[15px] text-down-bad">
        Stopped: none in the last day, {compact(g.stopped.last_week)} the same day last week
      </p>
    );
  if (g.completions > 0 || g.last_at) return null;
  const fix = g.hint ? { ...g.hint, real: true } : meant(g.kind, g.match, []);
  return (
    <div className="flex flex-col items-start gap-x-4 gap-y-2 px-2.5 pb-3 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 text-[15px] text-down-bad">
        Nobody has {did(g.kind, g.match)} in the last 90 days.
        {fix
          ? ` Did you mean “${fix.name}”?${fix.real ? ` It happened ${compact(fix.count)} times.` : ''}`
          : g.kind === 'event'
            ? ' Your site doesn’t send it yet.'
            : ''}
      </p>
      {canEdit && fix && (
        <Button size="sm" onClick={() => onUse(fix.name)}>
          Use {fix.name}
        </Button>
      )}
      {canEdit && !fix && g.kind === 'event' && <AskAiButton request={sendRequest(site.domain, g)} quiet />}
    </div>
  );
}

export default function Goals() {
  const { base, qs, site, canEdit, isAdmin, me } = useApp();
  const g = useData<GoalsData>(`${base}/goals?compare=1&${qs}`);
  const alerts = useData<{ alerts: Array<{ kind: string; config: { goalId?: string } }> }>(
    isAdmin ? `${base}/alerts` : null,
  );
  const [edit, setEdit] = useState<Draft | null>(null);
  const [del, setDel] = useState<{ id: string; name: string } | null>(null);
  const d = g.data;
  const told = new Set((alerts.data?.alerts ?? []).filter((a) => a.kind === 'goal').map((a) => a.config.goalId));

  const quickAdd = (s: Seen & { kind?: 'event' | 'page' }) =>
    attempt(
      () => send('POST', `${base}/goals`, { kind: s.kind ?? 'event', match: s.name, name: s.name }),
      `“${s.name}” is now a goal`,
    ).then((ok) => ok && g.reload());
  const use = (goal: GoalStat, match: string) =>
    attempt(
      () => send('PATCH', `${base}/goals/${goal.id}`, { match, name: goal.name === goal.match ? match : goal.name }),
      `The goal now counts “${match}”`,
    ).then((ok) => ok && g.reload());
  const tellMe = (goal: GoalStat) =>
    me?.user &&
    attempt(
      () =>
        send('POST', `${base}/alerts`, {
          kind: 'goal',
          name: `Goal: ${goal.name}`,
          config: { goalId: goal.id },
          channels: [{ type: 'email', to: [me.user!.email] }],
        }),
      me.features.email
        ? `We’ll email you each time, and if it stops`
        : `Saved under Alerts. Email starts once this server can send it`,
    ).then((ok) => ok && alerts.reload());

  if (g.error) return <ErrorNote error={g.error} onRetry={g.reload} />;
  if (!d)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );

  const suggestions = d.suggestions.filter((s) => !/^(pageview|Outbound)/i.test(s.name)).slice(0, 8);
  const held = d.goals.some((x) => typeof x.before === 'number');
  const worth = d.goals.some((x) => x.total_value > 0);
  const most = Math.max(1, ...d.goals.map((x) => Math.max(x.visitors, x.before ?? 0)));
  const ideas = suggestions.map((s) => (
    <button
      key={`${s.kind}:${s.name}`}
      type="button"
      onClick={() => void quickAdd(s)}
      title={`Happened ${compact(s.count)} times in 30 days. Make it a goal`}
      className="press inline-flex h-9 max-w-full items-center gap-1.5 rounded-full bg-hover px-3 text-[15px] font-medium hover:bg-hover-strong"
    >
      <Icon name="plus" size={13} />
      <span className="truncate">{s.name}</span>
      <span className="tnum font-normal text-muted">{compact(s.count)}</span>
    </button>
  ));

  return (
    <div className="space-y-4">
      {d.goals.length === 0 ? (
        <section className="card p-5 sm:p-6">
          <h2 className="text-[22px] font-semibold tracking-[-0.02em]">What counts as a win on {site.domain}?</h2>
          <p className="mt-1.5 max-w-[560px] text-[16px] text-ink-2">
            A signup, a demo request, a purchase. Make it a goal and see which sources and pages bring the people who do
            it.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {canEdit && (
              <Button variant="primary" icon="plus" onClick={() => setEdit({ ...EMPTY })}>
                Create a goal
              </Button>
            )}
            {canEdit && !suggestions.some((s) => s.kind !== 'page') && (
              <AskAiButton
                quiet
                request={`On ${site.domain}, send a RankTape event at each moment that matters to the business: window.ranktape?.('signup') right after a successful signup, and the same for a purchase, a demo request or a contact form if the site has them. Then make each one a goal (create_goal, kind "event"). Deploy the way this project deploys and tell me in one line what you added.`}
              />
            )}
          </div>
        </section>
      ) : (
        <section className={`card p-3 ${g.loading ? 'opacity-70' : ''} transition-opacity`}>
          <ul>
            {d.goals.map((x) => (
              <li key={x.id}>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="press line-row line-press min-w-0 flex-1"
                    onClick={() => navigate({ view: 'overview', filters: { goal: x.id } })}
                    title={about(x, site.currency)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-baseline gap-2 leading-[22px]">
                        <span className="truncate text-[16px] font-medium">{x.name}</span>
                        {x.completions > 0 && (
                          <span className="tnum shrink-0 text-[15px] text-muted">{x.conversion_rate}%</span>
                        )}
                      </span>
                      <RowBar
                        under
                        w={(x.visitors / most) * 100}
                        was={typeof x.before === 'number' ? (x.before / most) * 100 : undefined}
                        hue="var(--d1)"
                      />
                    </span>
                    <span className="tnum w-[52px] shrink-0 text-right text-[17px] font-semibold">
                      <CountUp value={x.visitors} format={compact} />
                    </span>
                    {held && (
                      <span className="flex w-[56px] shrink-0 justify-end">
                        <Sign
                          now={x.visitors}
                          before={x.before}
                          sure={countMove(x.visitors, x.before ?? 0) !== 'same'}
                          small
                        />
                      </span>
                    )}
                    {worth && (
                      <span className="tnum w-[66px] shrink-0 text-right text-[15px] text-ink-2 max-sm:hidden">
                        {x.total_value > 0 ? money(x.total_value, site.currency, { compact: true }) : ''}
                      </span>
                    )}
                  </button>
                  {canEdit && isAdmin && me?.user && (
                    <button
                      type="button"
                      onClick={() => void (told.has(x.id) ? navigate({ view: 'alerts' }) : tellMe(x))}
                      aria-pressed={told.has(x.id)}
                      aria-label={told.has(x.id) ? `We tell you about ${x.name}` : `Tell me when ${x.name} happens`}
                      title={told.has(x.id) ? 'We tell you when it happens' : 'Tell me when it happens'}
                      className="press grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink aria-pressed:text-ink max-sm:hidden"
                    >
                      <Icon name="alerts" size={17} strokeWidth={told.has(x.id) ? 2.4 : 1.8} />
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() =>
                        setEdit({
                          id: x.id,
                          name: x.name,
                          kind: x.kind,
                          match: x.match,
                          value: x.value === null ? '' : String(x.value),
                        })
                      }
                      aria-label={`Edit ${x.name}`}
                      title="Edit"
                      className="press grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-ink"
                    >
                      <Icon name="edit" size={17} />
                    </button>
                  )}
                </div>
                <Health g={x} onUse={(m) => void use(x, m)} />
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line px-2 pb-1 pt-3">
              <Button size="sm" variant="primary" icon="plus" onClick={() => setEdit({ ...EMPTY })}>
                New goal
              </Button>
              {ideas}
            </div>
          )}
        </section>
      )}

      {d.goals.length === 0 && canEdit && suggestions.length > 0 && (
        <section className="card p-4 sm:p-5">
          <h3 className="text-[16px] font-semibold">Already happening here</h3>
          <div className="mt-3 flex flex-wrap gap-2">{ideas}</div>
        </section>
      )}

      <GoalEditor
        draft={edit}
        onClose={() => setEdit(null)}
        onSaved={() => {
          setEdit(null);
          g.reload();
        }}
        onDelete={(id, name) => {
          setEdit(null);
          setDel({ id, name });
        }}
      />
      <Confirm
        open={!!del}
        onClose={() => setDel(null)}
        title={`Delete the goal “${del?.name}”?`}
        onConfirm={async () => {
          if (del && (await attempt(() => send('DELETE', `${base}/goals/${del.id}`), 'Goal deleted'))) g.reload();
        }}
      >
        Funnels and alerts that use it stop working. Your visit data stays.
      </Confirm>
    </div>
  );
}
