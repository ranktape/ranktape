import { useCallback, useEffect, useRef, useState } from 'react';
import { SECTIONS, SECTION_ORDER, scoreOf } from '@ranktape/engine/types';
import { ApiError, send, toast, useData, warm } from '../api';
import { useLiveEvent } from '../live';
import { useApp } from '../context';
import { timeAgo } from '../format';
import { usePhone } from '../media';
import { navigate, setParam, setParams } from '../router';
import { useAgent } from '../components/agent';
import { Icon } from '../components/icons';
import { AgentTab } from './grow/AgentRoom';
import { CompareTab } from './grow/Compare';
import { DoorsTab } from './grow/Doors';
import { FixesTab } from './grow/Fixes';
import { LaunchTab } from './grow/Launch';
import { NameTab } from './grow/Name';
import { LookTab } from './grow/Look';
import { SpotsTab } from './grow/Spots';
import { RankingsTab } from './grow/Rankings';
import { ReportTab } from './grow/Report';
import { DomainTab } from './grow/Domain';
import { Rewind } from './grow/Rewind';
import { RivalsTab } from './grow/Rivals';
import { Journey, type Step } from './grow/Setup';
import { IdeaTab } from './grow/Idea';
import { CampaignsTab } from './grow/Campaigns';
import { AtOnce } from '../components/AtOnce';
import { PANE_KEYS } from '../components/Panes';
import { NIGHT_ROOM } from './grow/Night';
import { StartTab } from './grow/Start';
import { CheckoutTab } from './grow/Checkout';
import { ConnectTab, FirstConnect } from './grow/Connect';
import { TRAFFIC_PARTS, growPlace } from './grow/nav';
import { PagesTab } from './grow/Sitemap';
import { TrafficTab } from './grow/Traffic';
import { WEEK_ROOM, WeekTab } from './grow/Week';
import { Dial, masterPrompt, trackLink, useCli } from './grow/shared';
import type { GrowData, GrowGoal, GrowTab, SectionId, TestJob } from './grow/types';

/**
 * Grow: get found on Google and in AI answers. One score you can trust (every point comes from something we
 * really checked), the one thing to do next, and a ready prompt for your own AI. When your agent works, you
 * watch it here, live.
 */

/** The one inverted card: your score, the six answers behind it, and the two things you can do. */
function Hero({
  data,
  job,
  onTest,
  onSection,
}: {
  data: GrowData;
  job: TestJob | null;
  onTest: () => void;
  onSection: (s: SectionId) => void;
}) {
  const { site, canEdit, isDemo } = useApp();
  const latest = data.latest;
  const r = latest?.report;
  const prev = data.tests.find((t, i) => i > 0 && !t.local && latest && t.id !== latest.id);
  const delta = r && prev && !r.local ? r.score - prev.score : null;
  const prompt = masterPrompt(site.domain, trackLink(site.id), useCli());
  const canRun = canEdit && !isDemo;
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  // Phones: one row that opens to the six answers and the buttons. Before the first test there's nothing to
  // fold.
  const folds = phone && Boolean(r || job);
  const folded = folds && !open;
  const ring = folds ? 64 : 148;
  const Top = folds ? 'button' : 'div';

  return (
    <section className={`card rise relative overflow-hidden ${folds ? 'p-4' : 'p-5 sm:p-6'}`}>
      <div className={`grid grid-cols-1 items-center lg:grid-cols-[auto_1fr_auto] lg:gap-8 ${folded ? '' : 'gap-6'}`}>
        <Top
          {...(folds ? { type: 'button' as const, onClick: () => setOpen(!open), 'aria-expanded': open } : {})}
          className={`flex w-full items-center text-left ${folds ? 'gap-4' : 'gap-5'}`}
        >
          {job ? (
            <div className="relative grid shrink-0 place-items-center" style={{ width: ring, height: ring }}>
              <svg viewBox="0 0 148 148" className="spin-slow absolute inset-0" aria-hidden>
                <circle cx="74" cy="74" r="69" fill="none" stroke="var(--s1-bar)" strokeWidth="9" />
                <circle
                  cx="74"
                  cy="74"
                  r="69"
                  fill="none"
                  stroke="var(--d1)"
                  strokeWidth="9"
                  strokeLinecap="round"
                  strokeDasharray="90 344"
                />
              </svg>
              <span className={`num ${folds ? 'text-[17px]' : 'text-[30px]'}`}>
                {job.of ? `${Math.round(((job.done ?? 0) / job.of) * 100)}%` : '…'}
              </span>
            </div>
          ) : (
            <Dial value={scoreOf(r)} size={ring} stroke={folds ? 5 : 9} big />
          )}
          <div className="min-w-0 flex-1 lg:hidden">
            <HeroMeta data={data} job={job} delta={delta} />
          </div>
          {folds && (
            <Icon
              name="chevronDown"
              size={20}
              className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
            />
          )}
        </Top>

        {!folded && (
          <>
            <div className="min-w-0">
              <div className="hidden lg:block">
                <HeroMeta data={data} job={job} delta={delta} />
              </div>
              {r && (
                <div className="grid grid-cols-3 gap-x-2 gap-y-8 pb-5 sm:grid-cols-6 lg:mt-5">
                  {SECTION_ORDER.map((id) => {
                    const s = r.sections.find((x) => x.id === id);
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSection(id)}
                        title={SECTIONS[id].question}
                        className="press flex justify-center rounded-xl py-1 hover:bg-hover"
                      >
                        <Dial value={s?.score ?? null} size={58} stroke={4.5} label={SECTIONS[id].title} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
              {canRun && (
                <button
                  type="button"
                  onClick={onTest}
                  disabled={Boolean(job)}
                  className="press inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-ink px-5 text-[16px] font-semibold text-[var(--surface)] disabled:opacity-40"
                >
                  <Icon name="refresh" size={15} /> {r ? 'Test again' : 'Test my site'}
                </button>
              )}
              <CopyPromptInvert text={prompt} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function HeroMeta({ data, job, delta }: { data: GrowData; job: TestJob | null; delta: number | null }) {
  const { site } = useApp();
  const r = data.latest?.report;
  if (job) {
    return (
      <div>
        <div className="text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">
          Testing {site.domain}
        </div>
        <div className="mt-1 truncate text-[16px] text-muted">
          {job.step}
          {job.of ? ` · ${job.done ?? 0} of ${job.of}` : ''}
        </div>
      </div>
    );
  }
  if (!r) {
    return (
      <div>
        <div className="text-[26px] font-semibold leading-tight tracking-tight">How findable is {site.domain}?</div>
        <div className="mt-1 text-[16px] text-muted">
          One test: Google, AI answers, your name, real searches, rivals, and a stranger's first five seconds.
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="text-[26px] font-semibold leading-tight tracking-tight max-lg:text-[22px]">
        {scoreOf(r) === null
          ? 'No score yet'
          : r.score >= 85
            ? 'Easy to find'
            : r.score >= 65
              ? 'Findable, with gaps'
              : 'Hard to find'}
      </span>
      {delta !== null && delta !== 0 && (
        <span className="num text-[20px]" style={{ color: delta > 0 ? 'var(--up-good)' : 'var(--down-bad)' }}>
          {delta > 0 ? '+' : ''}
          {delta}
        </span>
      )}
      <span className="w-full text-[15px] text-muted">
        {timeAgo(data.latest!.at)}
        {r.local ? ' · local build' : ''}
      </span>
      {data.shut && data.shut.at > data.latest!.at && (
        <span className="flex w-full items-center gap-2 text-[15px] text-muted">
          <i className="h-2 w-2 shrink-0 rounded-full bg-[var(--down-bad)]" aria-hidden /> {data.shut.why}{' '}
          {timeAgo(data.shut.at)}
        </span>
      )}
    </div>
  );
}

function CopyPromptInvert({ text }: { text: string }) {
  const [on, setOn] = useState(false);
  const { name, handOver } = useAgent();
  return (
    <button
      type="button"
      disabled={Boolean(name && on)}
      title={name ? `${name} does it the next time you talk to it` : undefined}
      onClick={() => {
        // With an AI connected the job goes onto its list; otherwise it's copied to paste in.
        if (name) return void handOver(text).then(() => setOn(true));
        void navigator.clipboard.writeText(text).then(() => {
          setOn(true);
          setTimeout(() => setOn(false), 1800);
        });
      }}
      className="press inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[color-mix(in_srgb,var(--on-invert)_10%,transparent)] px-5 text-[16px] font-medium hover:bg-[color-mix(in_srgb,var(--on-invert)_16%,transparent)]"
    >
      <Icon name={on ? 'check' : 'ai'} size={15} />{' '}
      {name ? (on ? `On ${name}'s list` : `Ask ${name}`) : on ? 'Copied. Paste it to your agent.' : 'Give it to my AI'}
    </button>
  );
}

function NeedsTest({ onTest, testing }: { onTest: () => void; testing: boolean }) {
  const { canEdit, isDemo } = useApp();
  return (
    <section className="card rise flex flex-col items-center gap-4 px-6 py-14 text-center">
      <div className="text-[22px] font-semibold tracking-tight">This needs the full test</div>
      <div className="flex flex-wrap justify-center gap-2">
        {canEdit && !isDemo && (
          <button
            type="button"
            disabled={testing}
            onClick={onTest}
            className="press inline-flex h-10 items-center gap-2 rounded-xl bg-s1 px-4 text-[16px] font-semibold text-on-s1 disabled:opacity-40"
          >
            <Icon name="play" size={14} /> Test from here
          </button>
        )}
        {!canEdit && <p className="text-sm text-muted">Ask a workspace admin to run it.</p>}
      </div>
    </section>
  );
}

/** What each page loads for itself, besides the report. */
/**
 * Back from Google after "Add to Google" (Get found), or from Vercel when it didn't connect. Both land on
 * Connect.
 */
const FOUND_BACK: Record<string, [string, 'good' | 'bad' | 'info']> = {
  found: ['Google has your site. Now let your AI add the proof.', 'good'],
  'found-permission': ['Google did not give both permissions. Press Add to Google and tick both boxes.', 'bad'],
  'found-retry': ["Google didn't give lasting access. Press Add to Google again.", 'bad'],
  'found-failed': ["Google didn't answer. Press Add to Google again in a minute.", 'bad'],
  'ga4-reading': ['Google Analytics is connected. Your past visits are coming in.', 'good'],
  'ga4-choose': ['One more tap: which Analytics property is this site?', 'info'],
  'ga4-none': ['This Google account has no Analytics in it. Try the account you use for Analytics.', 'info'],
  'ga4-unticked': ['Google did not share Analytics. Press Connect again and tick the Analytics box.', 'bad'],
  'ga4-retry': ["Google didn't give lasting access. Press Connect on Google Analytics again.", 'bad'],
  'ga4-failed': ["Google didn't answer. Press Connect on Google Analytics again in a minute.", 'bad'],
  'vercel-forbidden': [
    'Only an admin of this site, signed in here, can connect Vercel. Sign in and press Connect again.',
    'bad',
  ],
  'vercel-cancelled': ['Vercel was not connected.', 'info'],
  'vercel-failed': ["Vercel didn't answer. Press Connect again in a minute.", 'bad'],
  'app-start': ['Press Connect here to begin.', 'info'],
  'app-forbidden': ['Only an admin of this site, signed in here, can finish that. Press Connect again.', 'bad'],
  'app-cancelled': ['Nothing was connected.', 'info'],
  'app-failed': ["That didn't go through. Press Connect again in a minute.", 'bad'],
  'app-made': ['The GitHub app is made. Now press Connect on GitHub.', 'good'],
  'vercel-start': ['Vercel is installed. Press Connect on Vercel here to link it to your site.', 'info'],
};

const OWN_DATA: Partial<Record<GrowTab, string>> = {
  checkout: '/grow/checkout',
  rivals: '/grow/rivals',
  connect: '/connect',
  rankings: '/grow/rankings',
  look: '/grow/look',
  spots: '/grow/spots',
  rewind: '/rewind',
  domain: '/grow/domain',
  week: '/week',
};

export default function Grow() {
  useApp();
  return <All />;
}

/**
 * Back from Google after connecting Search Console, or from "Add to Google" (Get found, on the Connect page):
 * said once.
 */
function useBack(otherwise: GrowTab) {
  const { route } = useApp();
  useEffect(() => {
    const c = route.params.connect;
    if (!c) return;
    const found = FOUND_BACK[c];
    if (found) {
      toast(found[0], found[1]);
      return setParams({ connect: null, tab: 'connect' });
    }
    if (c === 'gsc') toast('Search Console is connected.');
    else if (c === 'gsc-choose') return navigate({ view: 'seo', params: { connect: c } });
    else toast('Search Console was not connected.', 'bad');
    setParams({ connect: null, tab: otherwise });
  }, [route.params.connect]);
}

function All() {
  const { base, site, route, canEdit, isDemo } = useApp();
  const runParam = route.params.run;
  const url = `${base}/grow${runParam ? `?run=${encodeURIComponent(runParam)}` : ''}`;
  const q = useData<GrowData>(url);
  const d = q.data;
  const [goals, setGoals] = useState<GrowGoal[] | null>(null);
  const [job, setJob] = useState<TestJob | null>(null);
  const reload = useRef(q.reload);
  reload.current = q.reload;
  /** The part of Grow they asked for when its first screen came up; null when it isn't up. */
  const firstAt = useRef<string | null>(null);

  useEffect(() => {
    if (d) setJob(d.job);
  }, [d]);

  // The page you came for starts loading its own numbers now, alongside the report, not after it.
  useEffect(() => {
    const first = growPlace('grow', route.params.tab, runParam, route.params.test, route.params.part) as GrowTab;
    const own = TRAFFIC_PARTS[first] ? '/grow/traffic' : OWN_DATA[first];
    if (own) warm(`${base}${own}`);
    if (first === 'rivals') warm(`${base}/grow/race`);
    if (first === 'setup') warm(`${base}/week`);
  }, [base]);

  // Live: the agent's steps, messages, tests and deploys show up as they happen.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useLiveEvent<{ type: string; step?: string; detail?: string; done?: number; of?: number; error?: string }>(
    base,
    'grow',
    (m) => {
      // The Traffic, Rankings, Connect, Checkout and Rivals pages listen for their own.
      if (
        m.type.startsWith('traffic') ||
        m.type === 'connect' ||
        m.type === 'checkout' ||
        m.type === 'rivals' ||
        m.type === 'rewind' ||
        m.type === 'domain' ||
        m.type === 'look' ||
        m.type === 'spots' ||
        m.type === 'linkmap' ||
        m.type === 'week'
      )
        return;
      if (m.type === 'progress') {
        setJob((j) => ({
          siteId: site.id,
          startedAt: j?.startedAt ?? Date.now(),
          step: m.step ?? '',
          detail: m.detail ?? '',
          done: m.done,
          of: m.of,
        }));
        return;
      }
      if (m.type === 'failed') {
        setJob(null);
        toast(m.error ?? 'The test could not finish.', 'bad');
      }
      if (m.type === 'test') setJob(null);
      clearTimeout(soon.current);
      soon.current = setTimeout(() => reload.current(), 300);
    },
  );

  useBack('google');

  const runTest = useCallback(async () => {
    try {
      setJob(await send<TestJob>('POST', `${base}/grow/test`));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'demo')) toast((e as Error).message, 'bad');
    }
  }, [base]);

  // Without the live stream (a proxy that buffers), still notice when the test is done.
  useEffect(() => {
    if (!job) return;
    const t = setInterval(() => reload.current(), 4000);
    return () => clearInterval(t);
  }, [job]);

  if (!d) {
    if (q.error) return <div className="grid h-60 place-items-center text-[17px] text-muted">{q.error}</div>;
    // The shape of the page, not a spinner: the big number's place, then its line.
    return (
      <section className="card p-5 sm:p-8" aria-busy="true">
        <div className="h-14 w-24 rounded-2xl bg-[var(--s1-bar)] motion-safe:animate-pulse sm:h-[88px] sm:w-36" />
        <div className="mt-3 h-6 w-52 max-w-full rounded-lg bg-[var(--s1-bar)] motion-safe:animate-pulse" />
      </section>
    );
  }

  const chosen = goals ?? d.goals;
  const askedFor = route.params.tab;
  // Rewind, the domain, See it live and Open spots need nothing connected and are full on the first day:
  // nobody waits at the door for them.
  const fresh =
    askedFor !== 'rewind' &&
    askedFor !== 'domain' &&
    askedFor !== 'look' &&
    askedFor !== 'spots' &&
    !chosen.length &&
    !d.tests.length &&
    !d.runs.length;
  // It stays until they press on or go elsewhere: the first test ends by itself half a minute after the
  // website was added, and it took this screen, with the form they were filling in, away from under their
  // hands.
  if (fresh) firstAt.current = askedFor ?? '';
  else if (goals || firstAt.current !== (askedFor ?? '')) firstAt.current = null;
  if (firstAt.current !== null) {
    return (
      <FirstConnect
        onDone={() => {
          const g: GrowGoal[] = ['google', 'ai'];
          setGoals(g);
          if (canEdit && !isDemo) void send('POST', `${base}/grow/setup`, { goals: g }).catch(() => {});
          // Someone who followed a link to one page still lands on it, and the link to Google's sign-in still
          // opens it.
          setParam('tab', askedFor && (askedFor !== 'connect' || route.params.found) ? askedFor : 'setup');
        }}
      />
    );
  }

  const report = d.latest?.report ?? null;
  const tab = growPlace('grow', route.params.tab, runParam, route.params.test, route.params.part) as GrowTab;
  const trafficPart = TRAFFIC_PARTS[tab];
  const section = (route.params.section as SectionId | undefined) ?? null;
  const goTab = (t: GrowTab) => setParams({ tab: t, section: null });

  const want = chosen.length ? chosen : (['google', 'ai'] as GrowGoal[]);
  // We came, and the site did not open: nothing was looked at, so nothing is ticked.
  const shut = Boolean(report) && scoreOf(report) === null;
  const steps: Step[] = [
    ...(want.includes('google')
      ? [
          {
            id: 'sitemap',
            label: 'Sitemap',
            done: d.sitemap?.state === 'done' && (d.sitemap.found || !d.sitemap.shut),
            go: () => goTab('google'),
          },
        ]
      : []),
    ...(want.includes('ai')
      ? [{ id: 'doors', label: 'AI doors', done: Boolean(d.doors) && !shut, go: () => goTab('ai') }]
      : []),
    { id: 'test', label: 'Full test', done: d.tests.length > 0 && !shut, go: () => goTab('fixes') },
    { id: 'agent', label: 'Your agent', done: d.runs.length > 0, go: () => goTab('agent') },
    { id: 'live', label: 'Go live', done: d.deploys.length > 0, go: () => goTab('compare') },
    { id: 'again', label: 'Test again', done: d.tests.filter((t) => !t.local).length >= 2, go: () => goTab('compare') },
  ];

  return (
    <div className="space-y-3">
      {tab === 'fixes' && steps.some((s) => !s.done) && <Journey steps={steps} />}
      {tab === 'fixes' && (
        <Hero
          data={d}
          job={job}
          onTest={() => void runTest()}
          onSection={(s) => setParams({ tab: 'fixes', section: s })}
        />
      )}

      <div key={tab}>
        {tab === 'setup' && (
          <AtOnce
            key={site.id}
            rooms={[
              [NIGHT_ROOM[0], NIGHT_ROOM[1] + PANE_KEYS],
              [WEEK_ROOM[0], 0],
              [296, 0],
            ]}
          >
            <StartTab d={d} onTest={() => void runTest()} testing={Boolean(job)} />
          </AtOnce>
        )}
        {tab === 'week' && <WeekTab />}
        {trafficPart && <TrafficTab report={report} part={trafficPart} />}
        {tab === 'look' && <LookTab />}
        {tab === 'spots' && <SpotsTab />}
        {tab === 'rankings' && <RankingsTab />}
        {tab === 'idea' && <IdeaTab />}
        {tab === 'campaigns' && <CampaignsTab />}
        {tab === 'report' && <ReportTab />}
        {tab === 'connect' && <ConnectTab />}
        {tab === 'checkout' && <CheckoutTab />}
        {tab === 'fixes' &&
          (report ? (
            <FixesTab report={report} section={section} onClear={() => setParam('section', null)} />
          ) : (
            <NeedsTest onTest={() => void runTest()} testing={Boolean(job)} />
          ))}
        {tab === 'google' && <PagesTab initial={d.sitemap} siteId={site.id} onChange={q.reload} />}
        {tab === 'ai' && <DoorsTab initial={d.doors} report={report} onChange={q.reload} />}
        {tab === 'name' &&
          (report ? <NameTab report={report} /> : <NeedsTest onTest={() => void runTest()} testing={Boolean(job)} />)}
        {tab === 'rivals' && (
          <RivalsTab
            report={report ?? null}
            job={job}
            onTest={() => void runTest()}
            needs={<NeedsTest onTest={() => void runTest()} testing={Boolean(job)} />}
          />
        )}
        {tab === 'rewind' && <Rewind />}
        {tab === 'domain' && <DomainTab linksFirst={route.params.part === 'links'} />}
        {tab === 'compare' && (
          <CompareTab
            tests={d.tests}
            deploys={d.deploys}
            focus={route.params.test}
            onTest={() => void runTest()}
            testing={Boolean(job)}
          />
        )}
        {tab === 'agent' && <AgentTab run={d.run} runs={d.runs} onReload={q.reload} />}
        {tab === 'launch' && <LaunchTab />}
      </div>
    </div>
  );
}
