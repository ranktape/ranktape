import { useState } from 'react';
import { send, toast, useData } from '../api';
import { useApp } from '../context';
import { timeAgo } from '../format';
import { AskAiButton } from '../components/setup';
import { useCli } from './grow/shared';
import { Button, Confirm, Empty, ErrorNote, Input, Spinner } from '../components/ui';

/**
 * Private pages: addresses only the owner should open (an admin area). The screen answers three questions in
 * plain words: what does a stranger get there, does anything give the address away, and who has been in.
 * Details wait behind a press.
 */

type Door = 'hidden' | 'locked' | 'sign-in' | 'open' | 'unknown';
interface Finding {
  id: string;
  state: 'good' | 'bad' | 'unknown';
  line: string;
  fix?: string;
}
interface Check {
  path: string;
  at: number;
  door: Door;
  findings: Finding[];
}
interface Area {
  path: string;
  people: number;
  opened: number;
  lastAt: number | null;
  check: Check | null;
}
interface Person {
  id: string;
  area: string;
  who: string;
  lastAt: number;
  visits: number;
  opened: number;
  isNew: boolean;
}
interface View {
  areas: Area[];
  people: Person[];
  ideas: Array<{ path: string; people: number }>;
  most: number;
}

const DOOR: Record<Door, string> = {
  hidden: 'Hidden from strangers',
  locked: 'Locked to strangers',
  'sign-in': 'Strangers must sign in',
  open: 'Open to anyone',
  unknown: 'Could not tell',
};
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What to say beside an area's name: the door first, then how many other things point to it. */
function verdict(c: Check | null): { text: string; bad: boolean } {
  if (!c) return { text: 'Not checked yet', bad: false };
  const leaks = c.findings.filter((f) => f.state === 'bad' && f.id !== 'door').length;
  const text = DOOR[c.door] + (leaks ? `, ${count(leaks, 'thing gives', 'things give')} it away` : '');
  return { text, bad: c.door === 'open' || leaks > 0 };
}

/** The request handed to the owner's AI: every change, and how to prove it afterwards. */
function request(domain: string, a: Area, cli: string): string {
  const todo = (a.check?.findings ?? []).filter((f) => f.fix && f.state !== 'good');
  const better = (a.check?.findings ?? []).filter((f) => f.fix && f.state === 'good');
  return [
    `On ${domain}, ${a.path} is a private area: only the owner should be able to open it. RankTape tried it from outside, as a stranger.`,
    ...(todo.length ? ['', 'Change these:', ...todo.map((f) => `- ${f.line} ${f.fix}`)] : []),
    ...(better.length ? ['', 'Stronger still:', ...better.map((f) => `- ${f.fix}`)] : []),
    '',
    `Then deploy and prove it: run \`${cli} private check ${a.path}\` (or the RankTape tool check_private_page). Nothing should show a stranger that this address exists.`,
  ].join('\n');
}

function Mark({ state }: { state: Finding['state'] }) {
  // One width for all three, so every line of words starts at the same place.
  const at = 'w-4 shrink-0 text-center';
  if (state === 'good')
    return (
      <span className={`${at} text-ink`} aria-label="Fine">
        ✓
      </span>
    );
  if (state === 'bad')
    return (
      <span className={`${at} font-semibold text-down-bad`} aria-label="To change">
        !
      </span>
    );
  return (
    <span className={`${at} text-muted`} aria-label="Not known">
      ?
    </span>
  );
}

function AreaCard({
  a,
  people,
  isOpen,
  onToggle,
  onChanged,
}: {
  a: Area;
  people: Person[];
  isOpen: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const { base, site } = useApp();
  const [checking, setChecking] = useState(false);
  const [stop, setStop] = useState(false);
  const v = verdict(a.check);
  const check = async () => {
    setChecking(true);
    try {
      await send('POST', `${base}/private/check`, { path: a.path });
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setChecking(false);
  };
  const cli = useCli();
  const hasFix = (a.check?.findings ?? []).some((f) => f.fix);
  return (
    <section className="card">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="press flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-[inherit] p-5 text-left sm:p-6"
      >
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <div className="truncate text-[22px] font-semibold tracking-tight">{a.path}</div>
          <div className="mt-1 text-[16px] text-ink-2">
            {a.people
              ? `${count(a.people, 'person', 'people')} this month, last ${timeAgo(a.lastAt ?? 0)}`
              : 'Nobody seen here yet'}
          </div>
        </div>
        <div className={`text-[16px] font-medium ${v.bad ? 'text-down-bad' : 'text-ink'}`}>{v.text}</div>
      </button>
      {isOpen && (
        <div className="space-y-6 px-5 pb-5 sm:px-6 sm:pb-6">
          <div>
            <h3 className="text-[16px] font-semibold">What a stranger gets</h3>
            {a.check ? (
              <ul className="mt-2 space-y-2.5">
                {a.check.findings.map((f) => (
                  <li key={f.id} className="flex gap-3 text-[16px]">
                    <Mark state={f.state} />
                    <div className="min-w-0">
                      <div>{f.line}</div>
                      {f.fix && <div className="mt-0.5 text-sm text-muted">{f.fix}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[16px] text-ink-2">Not tried from outside yet.</p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {hasFix && <AskAiButton request={request(site.domain, a, cli)} />}
              <Button variant="secondary" icon="refresh" loading={checking} onClick={() => void check()}>
                {a.check ? `Check again` : 'Check now'}
              </Button>
              {a.check && <span className="text-sm text-muted">Checked {timeAgo(a.check.at)}</span>}
            </div>
          </div>
          <div>
            <h3 className="text-[16px] font-semibold">Who opened it</h3>
            {people.length ? (
              <ul className="mt-2 space-y-2">
                {people.slice(0, 12).map((p) => (
                  <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-4 text-[16px]">
                    <span className="min-w-0">
                      {p.isNew && <span className="mr-2 font-semibold">New</span>}
                      {p.who}
                    </span>
                    <span className="text-sm text-muted">
                      {p.opened ? count(p.visits, 'visit', 'visits') : 'turned away'}, {timeAgo(p.lastAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[16px] text-ink-2">Nobody yet. The RankTape tag has to be on these pages too.</p>
            )}
          </div>
          <Button variant="ghost" onClick={() => setStop(true)}>
            Stop watching
          </Button>
        </div>
      )}
      <Confirm
        open={stop}
        onClose={() => setStop(false)}
        title={`Stop watching ${a.path}?`}
        confirmLabel="Stop watching"
        onConfirm={async () => {
          try {
            await send('DELETE', `${base}/private`, { path: a.path });
            onChanged();
          } catch (e) {
            toast((e as Error).message, 'bad');
          }
        }}
      >
        Visits there count as traffic again, and who opened it is forgotten.
      </Confirm>
    </section>
  );
}

export default function Private() {
  const { base, route } = useApp();
  const v = useData<View>(`${base}/private`);
  const [path, setPath] = useState(route.params.add ?? '');
  const [adding, setAdding] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  if (v.status === 403)
    return (
      <div className="card">
        <Empty icon="lock" title="Private pages are for admins">
          Ask an admin of this workspace to change your role.
        </Empty>
      </div>
    );
  if (v.error) return <ErrorNote error={v.error} onRetry={v.reload} />;
  if (!v.data)
    return (
      <div className="grid h-60 place-items-center text-ink-2">
        <Spinner />
      </div>
    );
  const d = v.data;
  const add = async (p: string) => {
    if (!p.trim() || adding) return;
    setAdding(p);
    try {
      await send('POST', `${base}/private`, { path: p });
      setPath('');
      setOpen(null);
      v.reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setAdding('');
  };

  return (
    <div className="space-y-4">
      <section className="card p-5 sm:p-6">
        <h2 className="text-[22px] font-semibold tracking-tight">Private pages</h2>
        <p className="mt-1.5 max-w-[52ch] text-[16px] text-ink-2">
          Pages only you should open, like an admin area. They stay out of your numbers, and you hear when someone new
          gets in.
        </p>
        {d.areas.length < d.most && (
          <form
            className="mt-4 flex max-w-md gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void add(path);
            }}
          >
            <Input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/admin"
              aria-label="Address of the private area"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <Button type="submit" variant="primary" loading={adding === path && !!adding} disabled={!path.trim()}>
              Watch
            </Button>
          </form>
        )}
        {d.ideas.map((i) => (
          <button
            key={i.path}
            type="button"
            disabled={!!adding}
            onClick={() => void add(i.path)}
            className="press mt-3 flex w-full flex-wrap items-baseline gap-x-2 rounded-xl text-left text-[16px] hover:text-ink"
          >
            <span className="font-medium underline decoration-[var(--line)] underline-offset-4">Watch {i.path}</span>
            <span className="text-muted">
              {count(i.people, 'person', 'people')} opened it this month, counted as traffic
            </span>
            {adding === i.path && <Spinner size={14} />}
          </button>
        ))}
      </section>
      {d.areas.map((a) => (
        <AreaCard
          key={a.path}
          a={a}
          people={d.people.filter((p) => p.area === a.path)}
          isOpen={open === a.path || d.areas.length === 1}
          onToggle={() => setOpen(open === a.path ? null : a.path)}
          onChanged={v.reload}
        />
      ))}
    </div>
  );
}
