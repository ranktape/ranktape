import { useEffect, useState } from 'react';
import { openDoors } from '@ranktape/shared/src/doors';
import { useData } from '../../api';
import { agentName, type Agent } from '../../components/agent';
import { AppPicker, HowToConnect } from '../../components/connectAi';
import type { AiApp } from '../../connectLinks';
import { useApp } from '../../context';
import { compact, timeAgo } from '../../format';
import { navigate, setParams } from '../../router';
import { Icon } from '../../components/icons';
import { LogoTile } from '../../components/logos';
import { Panes } from '../../components/Panes';
import { InfoTip, LiveDot } from '../../components/ui';
import { AgentLogo, aiStatus, useAiActivity } from './AiFeed';
import { GoogleWord } from '../../components/googleWord';
import { scoreOf } from '@ranktape/engine/types';
import { Loop } from './Loop';
import { NightCard } from './Night';
import { RunCard } from './Run';
import { WeekStrip } from './Week';
import type { GrowData, GrowTab } from './types';

/**
 * Grow's first page: the one thing for today, the week's job, the loop, and what is left to set up. Every row
 * is live and opens its place. The other places of Grow stand in the menu above it, so they aren't listed
 * here a second time.
 */

type Where = { tab: GrowTab } | { view: 'audit' | 'seo' | 'crawls' };

interface Platform {
  id: string;
  state: string;
}

interface CheckoutCheck {
  steps: Array<{ state: 'pass' | 'fail' | 'unknown' }>;
}

type StartData = GrowData & { reads?: { at: number | null; tested: boolean | null } };

const go = (w: Where) =>
  'tab' in w ? setParams({ tab: w.tab, section: null }) : navigate({ view: w.view, params: {} });

export function StartTab({ d, onTest, testing = false }: { d: StartData; onTest?: () => void; testing?: boolean }) {
  const { base } = useApp();
  const connect = useData<{ platforms: Platform[] }>(`${base}/connect`);
  const checkout = useData<{ check: CheckoutCheck | null }>(`${base}/grow/checkout`);
  const report = d.latest?.report ?? null;

  const google =
    connect.data?.platforms.filter(
      (p) => (p.id === 'gsc' || p.id === 'ga4') && (p.state === 'live' || p.state === 'reading'),
    ) ?? [];
  const doors = openDoors(d.doors);
  const stops = checkout.data?.check?.steps ?? [];
  const passed = stops.filter((s) => s.state === 'pass').length;
  const readsOn = Boolean(d.reads?.at && Date.now() - d.reads.at < 14 * 86_400_000) || d.reads?.tested === true;
  // A site that didn't open for us is told so once, on its test. A zero on the other lines would say more
  // than we know.
  const shut = Boolean(report) && scoreOf(report) === null;
  const map = d.sitemap?.state === 'done' ? d.sitemap : null;
  const listed = map?.google?.listed ?? 0;

  const setup: Array<{ key: string; label: React.ReactNode; detail?: React.ReactNode; done: boolean; where: Where }> = [
    {
      key: 'connect',
      label: (
        <>
          <GoogleWord /> connected
        </>
      ),
      detail: google.length
        ? google.map((p) => (p.id === 'gsc' ? 'Search Console' : 'Analytics')).join(' · ')
        : undefined,
      done: google.length > 0,
      where: { tab: 'connect' },
    },
    {
      key: 'google',
      label: 'Pages found',
      detail: map?.found
        ? `${compact(map.total)} in your sitemap${listed ? ` · ${compact(listed)} on Google` : ''}`
        : map && !shut && !map.shut
          ? 'No sitemap yet'
          : undefined,
      done: Boolean(map?.found),
      where: { tab: 'google' },
    },
    {
      key: 'doors',
      label: 'AI can read you',
      detail: doors ? `${doors.open} of ${doors.of} open` : undefined,
      done: doors !== null && doors.open === doors.of,
      where: { tab: 'ai' },
    },
    {
      key: 'reads',
      label: 'AI reads show',
      detail: readsOn ? 'From your server' : undefined,
      done: readsOn,
      where: { view: 'crawls' },
    },
    {
      key: 'checkout',
      label: 'AI can buy',
      detail: passed || (stops.length && !shut) ? `${passed} of ${stops.length} stops` : undefined,
      done: stops.length > 0 && passed === stops.length,
      where: { tab: 'checkout' },
    },
    // No score either: zero would be a mark for something nobody has read.
    {
      key: 'test',
      label: 'Full test',
      detail: !report ? undefined : shut ? 'It did not open' : `Score ${report.score}`,
      done: Boolean(report) && !shut,
      where: { tab: 'fixes' },
    },
  ];
  const done = setup.filter((s) => s.done).length;
  const [all, setAll] = useState(false);
  // What is done is folded away: what is left is the list.
  const shown = all ? setup : setup.filter((s) => !s.done);
  // A road of empty stations says little to somebody who has just come: first what to set up, then the road.
  // Decided as the page opens: a run ticks steps off by itself, and the cards must not change places
  // meanwhile.
  const [young] = useState(done < setup.length / 2);
  const today = { key: 'today', label: 'Today', icon: 'moon', body: <NightCard /> };
  const loop = {
    key: 'loop',
    label: 'Your loop',
    icon: 'refresh',
    body: (
      <>
        <div className="grid gap-4 empty:hidden lg:auto-cols-fr lg:grid-flow-col">
          <WeekStrip />
          <YourAi />
        </div>
        <Loop d={d} onTest={onTest ?? (() => {})} testing={testing} />
        <RunCard first={false} />
      </>
    ),
  };
  const left = {
    key: 'setup',
    label: 'Set up',
    icon: 'check',
    body: (
      <section className="card rise p-4 sm:p-6" aria-label="Set up" data-setup={`${done}/${setup.length}`}>
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="press flex w-full items-center gap-4 text-left"
        >
          <Ring done={done} total={setup.length} />
          <h2 className="card-h min-w-0 flex-1">{done === setup.length ? 'All set' : 'Set up'}</h2>
          {done > 0 && (
            <Icon
              name="chevronDown"
              size={16}
              className={`mr-1 shrink-0 text-faint transition-transform ${all ? 'rotate-180' : ''}`}
            />
          )}
        </button>
        {shown.length > 0 && (
          <ul className="mt-2">
            {shown.map((s) => (
              <li key={s.key}>
                <button type="button" onClick={() => go(s.where)} className="press line-row line-press">
                  <span
                    className={`grid h-6 w-6 shrink-0 place-items-center rounded-full ${s.done ? 'bg-[var(--d1)] text-white' : 'border-2 border-[var(--axis)]'}`}
                  >
                    {s.done && <Icon name="check" size={13} strokeWidth={2.75} />}
                  </span>
                  <span className={`min-w-0 flex-1 truncate text-[16px] ${s.done ? 'text-muted' : 'font-medium'}`}>
                    {s.label}
                  </span>
                  {s.detail && (
                    <span className="tnum hidden shrink-0 text-[15px] text-muted sm:inline">{s.detail}</span>
                  )}
                  <Icon name="chevronRight" size={16} className="shrink-0 text-faint" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    ),
  };

  return (
    <div className="one-ask space-y-4">
      <Panes id="start" panes={young ? [today, left, loop] : [today, loop, left]} />
    </div>
  );
}

/**
 * The owner's AI, first on the page: everything else in Grow is work it can do. Not connected yet: pick the
 * app, one press, and this card changes by itself the moment the AI signs in. Connected: one quiet line.
 */
function YourAi() {
  const { base, me, canEdit, isDemo, isShare } = useApp();
  const [app, setApp] = useState<AiApp>('claude');
  // Looked at every 10 s only while nothing is connected, so the card flips the moment an AI signs in.
  const [every, setEvery] = useState<number | undefined>(10_000);
  const who = useData<{ agents?: Agent[] }>(canEdit && !isDemo && !isShare ? `${base}/agents` : null, every);
  const agents = who.data?.agents ?? [];
  // What it did, live: the row says when the AI was last here and the last thing it did, not only that it is
  // connected.
  const feed = useAiActivity();
  useEffect(() => {
    if (agents.length) setEvery(undefined);
  }, [agents.length]);
  if (!who.data) return null;
  if (agents.length) {
    const names = [...new Set(agents.map(agentName))].filter((n) => n !== 'your AI');
    const { working, last } = aiStatus(feed.rows ?? [], Date.now());
    const did = [...(feed.rows ?? [])].reverse().find((r) => r.kind !== 'read' && r.ok);
    const title = last?.who ?? (names.length ? names.slice(0, 2).join(' and ') : 'Your AI');
    // Nothing written down yet (calls are kept from 22 Nov): a command-line key still says when it was last
    // used.
    const keyUsed = Math.max(0, ...agents.filter((a) => a.via === 'cli').map((a) => a.at));
    return (
      <button
        type="button"
        onClick={() => setParams({ tab: 'agent', section: null })}
        title={did ? `${did.what}${did.detail ? `: ${did.detail}` : ''}` : undefined}
        className="card press rise group flex w-full items-center gap-4 p-3 pl-4 pr-4 text-left sm:px-6"
      >
        <LogoTile size={44} className="rounded-[12px]">
          <AgentLogo name={title} size={24} />
        </LogoTile>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-[17px] font-semibold tracking-[-0.012em]">
            <span className="truncate">{title}</span>
            {working && <LiveDot />}
          </span>
          <span className="block truncate text-[15px] text-muted">
            {working ? 'Working now' : last ? timeAgo(last.at) : keyUsed ? timeAgo(keyUsed) : 'Connected'}
          </span>
        </span>
        <Icon
          name="chevronRight"
          size={16}
          className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
        />
      </button>
    );
  }
  return (
    <section className="card rise p-4 sm:p-6" aria-label="Connect your AI">
      <h2 className="card-h flex h-9 items-center gap-1">
        Connect your AI <InfoTip>It reads your numbers and does the work here. One press.</InfoTip>
      </h2>
      <div className="mt-3">
        <AppPicker value={app} onChange={setApp} />
      </div>
      <div key={app} className="step-in mt-4">
        <HowToConnect app={app} url={`${me?.features?.appUrl ?? window.location.origin}/mcp`} />
      </div>
    </section>
  );
}

/** How much of setup is done: a ring that fills, and the count in the middle. */
function Ring({ done, total }: { done: number; total: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative block h-16 w-16 shrink-0">
      <svg width="64" height="64" className="-rotate-90" aria-hidden>
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--s1-bar)" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke="var(--d1)"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(c * done) / total} ${c}`}
          style={{ transition: 'stroke-dasharray 700ms cubic-bezier(0.2, 0.8, 0.2, 1)' }}
        />
      </svg>
      <span className="tnum absolute inset-0 grid place-items-center text-[17px] font-semibold">
        {done}/{total}
      </span>
    </span>
  );
}
