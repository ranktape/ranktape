import { useData } from '../../api';
import { useApp } from '../../context';
import { countMove } from '../../dayline';
import { compact, timeAgo } from '../../format';
import { setParams } from '../../router';
import { CountUp } from '../../components/kit';
import { Icon } from '../../components/icons';
import { Sign } from '../../components/Sign';
import { LiveDot } from '../../components/ui';
import { aiStatus, useAiActivity, type ActKind } from './AiFeed';
import { mapRequest } from './Rivals';
import { RunAll } from './Run';
import { scoreOf } from '@ranktape/engine/types';
import { CopyPrompt, useCli, useNow } from './shared';
import type { GrowData, GrowTab, Report } from './types';

/**
 * Grow as one loop the owner can follow at a glance: map the market, check the site, fix what the check
 * found, ship it, measure who came. Each station says where it stands in one number; the loop marks where the
 * site is now, the station the owner's AI is working on lights up while it works, and there is one next move
 * with one button.
 */

type StationId = 'map' | 'check' | 'fix' | 'ship' | 'measure';

interface Station {
  id: StationId;
  name: string;
  value: number | null;
  /** shown instead of a number */
  word?: string;
  /** the 7 days before, for the sign beside the number */
  before?: number | null;
  /** for whoever points at it */
  sub: string;
  done: boolean;
  tab: GrowTab;
}

/** Which station each kind of AI work belongs to. */
const KIND_AT: Record<ActKind, StationId> = {
  map: 'map',
  test: 'check',
  run: 'check',
  setup: 'check',
  step: 'fix',
  ship: 'ship',
  read: 'measure',
  send: 'measure',
};

const WEEK = 7 * 86_400_000;

/** The request for the fixes: the most important first, and the design left alone. */
function fixesRequest(domain: string, cli: string, fixes: Report['fixes']): string {
  return [
    `Make these changes on ${domain}, most important first:`,
    fixes
      .slice(0, 6)
      .map((f, i) => `${i + 1}. ${f.what}. ${f.how}`)
      .join('\n'),
    'Change only words, page titles and descriptions, structured data and links. Keep the design, the layout, the colours and the look of every page exactly as they are. If a fix needs something visible to change, describe it to me and wait instead of doing it.',
    `Work on a local branch and don't deploy until I've looked. Then run \`${cli} test http://localhost:<your port> --site ${domain}\` and show me the score.`,
  ].join('\n\n');
}

function Node({ state, live }: { state: 'done' | 'now' | 'todo'; live: boolean }) {
  if (live) {
    return (
      <span className="grid h-8 w-8 place-items-center rounded-full bg-[var(--surface)] ring-2 ring-[var(--d1)]">
        <LiveDot />
      </span>
    );
  }
  if (state === 'done') {
    return (
      <span className="grid h-8 w-8 place-items-center rounded-full bg-[var(--d1)] text-white">
        <Icon name="check" size={16} strokeWidth={2.75} />
      </span>
    );
  }
  if (state === 'now') {
    return (
      <span className="grid h-8 w-8 place-items-center rounded-full bg-[var(--surface)] ring-2 ring-[var(--d1)]">
        <span className="h-2.5 w-2.5 rounded-full bg-[var(--d1)]" />
      </span>
    );
  }
  return <span className="block h-8 w-8 rounded-full bg-[var(--surface)] ring-2 ring-inset ring-[var(--axis)]" />;
}

function Value({ s }: { s: Station }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`num text-[26px] leading-none ${s.value === null && !s.word ? 'text-faint' : ''}`}>
        {s.value === null ? (s.word ?? '–') : <CountUp value={s.value} format={(n) => compact(Math.round(n))} />}
      </span>
      {s.value !== null && (
        <Sign
          now={s.value}
          before={s.before}
          sure={countMove(s.value, s.before ?? 0) !== 'same'}
          than="in the 7 days before"
        />
      )}
    </span>
  );
}

export function Loop({ d, onTest, testing }: { d: GrowData; onTest: () => void; testing: boolean }) {
  const { site, base, canEdit, isDemo } = useApp();
  const cli = useCli();
  const now = useNow(30_000);
  const feed = useAiActivity();
  const { working, last } = aiStatus(feed.rows ?? [], now);
  // The night crew's one thing waits above this card (Night.tsx): one job at a time, so the loop's own waits
  // its turn.
  const morning = useData<{ night: { offer: unknown; answer: unknown } | null }>(`${base}/night`).data?.night;
  const waits = Boolean(morning?.offer && !morning.answer);

  const report = d.latest?.report ?? null;
  const testedAt = d.latest?.at ?? null;
  const shipped = d.deploys[0]?.at ?? null;
  const map = d.loop?.map ?? null;
  const found = d.loop?.found ?? null;
  const people = found && found.search !== null && found.ai !== null ? found.search + found.ai : null;
  const before =
    found && found.searchBefore !== null && found.aiBefore !== null ? found.searchBefore + found.aiBefore : null;
  const fresh = (d.sitemap?.pages ?? []).filter((p) => p.since).length;
  const fixes = report ? report.fixes.length : null;

  const mapOk = Boolean(map && !map.stale);
  // The last test never got in: nothing was checked, and nothing else matters until the site opens.
  const shut = Boolean(report) && scoreOf(report) === null;
  const checkOk = Boolean(!shut && testedAt && now - testedAt < WEEK);
  // A version went live after the last check: what changed hasn't been read yet.
  const shippedSince = Boolean(shipped && testedAt && shipped > testedAt);
  const at: StationId = shut
    ? 'check'
    : !mapOk
      ? 'map'
      : !checkOk || shippedSince
        ? 'check'
        : fixes
          ? 'fix'
          : 'measure';

  const stations: Station[] = [
    {
      id: 'map',
      name: 'Map',
      value: map ? map.rivals : null,
      sub: map
        ? `rivals in ${map.areas} ${map.areas === 1 ? 'area' : 'areas'}${map.stale ? ' · old' : ''}`
        : 'your offer, your rivals',
      done: mapOk,
      tab: 'rivals',
    },
    {
      id: 'check',
      name: 'Check',
      value: report && !shut ? Math.round(report.score) : null,
      sub: shut
        ? 'it did not open'
        : testedAt
          ? `${fresh ? `${fresh} new ${fresh === 1 ? 'page' : 'pages'} · ` : ''}read ${timeAgo(testedAt, now)}`
          : 'every page, read',
      done: checkOk && !shippedSince,
      tab: 'fixes',
    },
    {
      id: 'fix',
      name: 'Fix',
      value: fixes,
      sub: fixes === null ? 'after the check' : fixes ? 'to change' : 'nothing to change',
      done: fixes === 0,
      tab: 'fixes',
    },
    {
      id: 'ship',
      name: 'Ship',
      value: null,
      word: shipped ? timeAgo(shipped, now).replace(/ ago$/, '') : undefined,
      sub: shipped ? 'since it went live' : 'nothing live yet',
      done: Boolean(shipped && now - shipped < WEEK),
      tab: 'compare',
    },
    {
      id: 'measure',
      name: 'Measure',
      value: people,
      before: before !== null && before >= 10 ? before : null,
      sub: people === null ? 'from search and AI' : 'from search and AI, 7 days',
      done: false,
      tab: 'traffic',
    },
  ];
  /** How far along the road the site is: every station before this one is behind it. */
  const reached = shut ? 0 : stations.findIndex((s) => s.id === at);
  const liveAt = working && last ? KIND_AT[last.kind] : null;
  const state = (s: Station, i: number): 'done' | 'now' | 'todo' =>
    s.id === at ? 'now' : s.done || i < reached ? 'done' : 'todo';

  const next = (() => {
    const edit = canEdit && !isDemo;
    if (at === 'map')
      return {
        text: 'Map what you offer, with your real rivals.',
        action: edit ? <CopyPrompt primary text={mapRequest(site.domain, cli)} label="Give it to my AI" /> : null,
      };
    if (at === 'check') {
      const text = shut
        ? 'Your site did not open for us. Once it does, read it again.'
        : shippedSince
          ? `A new version went live ${timeAgo(shipped, now)}. Read the site again to see what changed.`
          : testedAt
            ? `The site was last read ${timeAgo(testedAt, now)}. Read it again.`
            : 'Read every page, your rivals and what AI says about you.';
      return {
        text,
        action: edit ? (
          <button
            type="button"
            onClick={onTest}
            disabled={testing}
            className="btn-ink inline-flex h-10 shrink-0 items-center gap-2 rounded-xl px-4 text-[16px] font-medium disabled:opacity-60"
          >
            {testing ? <LiveDot /> : <Icon name="play" size={14} />} {testing ? 'Reading…' : 'Read it now'}
          </button>
        ) : null,
      };
    }
    if (at === 'fix' && report)
      return {
        text: `${fixes} ${fixes === 1 ? 'change' : 'changes'} to make. First: ${report.fixes[0]!.what}.`,
        action: edit ? (
          <CopyPrompt primary text={fixesRequest(site.domain, cli, report.fixes)} label="Give them to my AI" />
        ) : null,
      };
    return {
      text:
        people === null
          ? 'Watching who comes from search and AI.'
          : `${compact(people)} ${people === 1 ? 'person' : 'people'} came from search and AI this week.`,
      action: (
        <button
          type="button"
          onClick={() => setParams({ tab: 'traffic', section: null })}
          className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-hover px-4 text-[16px] font-medium"
        >
          See where <Icon name="chevronRight" size={14} />
        </button>
      ),
    };
  })();

  return (
    <section className="card rise p-4 sm:p-6" aria-label="Your loop">
      <div className="flex min-h-9 items-center justify-between gap-4">
        <h2 className="card-h">Your loop</h2>
        {at !== 'check' && <RunAll />}
      </div>

      <ol className="relative mt-4 hidden grid-cols-5 md:grid">
        <span aria-hidden className="absolute left-[10%] right-[10%] top-4 h-[2px] -translate-y-1/2 bg-[var(--axis)]" />
        <span
          aria-hidden
          className="absolute left-[10%] top-4 h-[2px] -translate-y-1/2 bg-[var(--d1)] transition-[width] duration-700"
          style={{ width: `${(reached / 4) * 80}%` }}
        />
        {stations.map((s, i) => (
          <li key={s.id} className="relative">
            <button
              type="button"
              onClick={() => setParams({ tab: s.tab, section: null })}
              title={s.sub}
              className="press group flex w-full flex-col items-center rounded-2xl px-2 pb-3 text-center hover:bg-hover"
            >
              <Node state={state(s, i)} live={liveAt === s.id} />
              <span className={`mt-2.5 text-[15px] ${s.id === at ? 'font-semibold text-ink' : 'text-muted'}`}>
                {s.name}
              </span>
              <span className="mt-1.5">
                <Value s={s} />
              </span>
            </button>
          </li>
        ))}
      </ol>
      <ol className="mt-3 md:hidden">
        {stations.map((s, i) => (
          <li key={s.id} className="relative">
            {i < stations.length - 1 && (
              <span
                aria-hidden
                className={`absolute left-4 top-[42px] h-[calc(100%-32px)] w-[2px] -translate-x-1/2 ${i < reached ? 'bg-[var(--d1)]' : 'bg-[var(--axis)]'}`}
              />
            )}
            <button
              type="button"
              onClick={() => setParams({ tab: s.tab, section: null })}
              title={s.sub}
              className="press flex min-h-[52px] w-full items-center gap-4 rounded-2xl pr-2 text-left"
            >
              <Node state={state(s, i)} live={liveAt === s.id} />
              <span className={`min-w-0 flex-1 text-[16px] ${s.id === at ? 'font-semibold text-ink' : 'text-muted'}`}>
                {s.name}
              </span>
              <span className="shrink-0">
                <Value s={s} />
              </span>
            </button>
          </li>
        ))}
      </ol>

      {!(waits && (at === 'fix' || at === 'measure')) && (
        <div className="ask-strip mt-4 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-2xl bg-[var(--sunken)] px-4 py-3">
          <Icon name="arrowRight" size={18} className="shrink-0 text-muted" aria-label="Next" />
          <p className="min-w-0 flex-1 basis-[200px] text-[16px] leading-snug">{next.text}</p>
          {next.action}
        </div>
      )}
    </section>
  );
}
