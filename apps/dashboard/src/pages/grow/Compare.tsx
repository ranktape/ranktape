import { useEffect, useMemo, useRef, useState } from 'react';
import { SECTIONS, scoreOf } from '@ranktape/engine/types';
import { useData } from '../../api';
import { useApp } from '../../context';
import { compact, money, timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { RowBar } from '../../components/kit';
import { Lines } from '../../components/Lines';
import { BrandIcon, LogoTile, OrgIcon } from '../../components/logos';
import { Panes, type PaneDef } from '../../components/Panes';
import { Sign } from '../../components/Sign';
import { Cell } from '../../components/standing';
import { InfoTip } from '../../components/ui';
import { usePhone } from '../../media';
import { navigate } from '../../router';
import { ChangeResults } from './Results';
import type { Comparison, Deploy, Impact, SectionId, TestSummary } from './types';

const shortDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Every test on a line. Two handles choose which two to compare. Marks show when the site went live. */
function Timeline({
  tests,
  deploys,
  from,
  to,
  onChange,
}: {
  tests: TestSummary[];
  deploys: Deploy[];
  from: number;
  to: number;
  onChange: (from: number, to: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<'from' | 'to' | null>(null);
  const n = tests.length;
  const W = 1000;
  const H = 150;
  const pad = 28;
  // Placed by date, but never so close together that you can't grab one.
  const xs = (() => {
    if (n <= 1) return [W / 2];
    const t0 = tests[0]!.at;
    const span = Math.max(1, tests[n - 1]!.at - t0);
    const gap = Math.min(48, (W - pad * 2) / (n - 1));
    const raw = tests.map((t) => pad + ((t.at - t0) / span) * (W - pad * 2));
    for (let i = 1; i < n; i++) raw[i] = Math.max(raw[i]!, raw[i - 1]! + gap);
    for (let i = n - 2; i >= 0; i--) raw[i] = Math.min(raw[i]!, raw[i + 1]! - gap);
    return raw;
  })();
  const xOf = (i: number) => xs[i] ?? W / 2;
  const yOf = (s: number) => 16 + (1 - s / 100) * (H - 32);
  const line = tests.map((t, i) => `${i ? 'L' : 'M'}${xOf(i)} ${yOf(t.score)}`).join(' ');
  const area = `${line} L${xOf(n - 1)} ${H} L${xOf(0)} ${H} Z`;

  // Each deploy sits between the tests around it, in time.
  const marks = deploys
    .map((d) => {
      let i = tests.findIndex((t) => t.at > d.at);
      if (i === -1) i = n;
      if (i === 0) return null;
      const a = tests[i - 1]!;
      const b = tests[i];
      const frac = b ? (d.at - a.at) / Math.max(1, b.at - a.at) : 0.5;
      return { d, x: b ? xOf(i - 1) + (xOf(i) - xOf(i - 1)) * frac : Math.min(W - 6, xOf(n - 1) + 14) };
    })
    .filter((m): m is NonNullable<typeof m> => Boolean(m));

  const nearest = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 0; i < n; i++) if (Math.abs(xOf(i) - x) < Math.abs(xOf(best) - x)) best = i;
    return best;
  };
  const move = (clientX: number, which: 'from' | 'to') => {
    const i = nearest(clientX);
    if (which === 'from') onChange(Math.min(i, to - 1 < 0 ? 0 : to - 1), to);
    else onChange(from, Math.max(i, from + 1 > n - 1 ? n - 1 : from + 1));
  };
  const Handle = ({ which, i }: { which: 'from' | 'to'; i: number }) => (
    <button
      type="button"
      role="slider"
      aria-label={which === 'from' ? 'Before' : 'After'}
      aria-valuemin={0}
      aria-valuemax={n - 1}
      aria-valuenow={i}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const d = e.key === 'ArrowLeft' ? -1 : 1;
          if (which === 'from') onChange(Math.max(0, Math.min(from + d, to - 1)), to);
          else onChange(from, Math.min(n - 1, Math.max(to + d, from + 1)));
        }
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(which);
      }}
      onPointerMove={(e) => drag === which && move(e.clientX, which)}
      onPointerUp={() => setDrag(null)}
      className={`absolute top-0 flex h-full -translate-x-1/2 cursor-ew-resize touch-none flex-col items-center outline-none ${drag === which ? '' : 'transition-[left] duration-200'}`}
      style={{ left: `${(xOf(i) / W) * 100}%` }}
    >
      <span className="h-full w-[2px] bg-[var(--d1)]" />
      <span
        className={`absolute bottom-0 rounded-md bg-[var(--d1)] px-1.5 py-0.5 text-[15px] font-semibold text-white ${drag === which ? 'scale-105' : ''}`}
      >
        {which === 'from' ? 'Before' : 'After'}
      </span>
    </button>
  );

  return (
    <div ref={box} className="relative mt-4 h-[170px] select-none max-sm:mx-5">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="absolute inset-x-0 top-0 h-[150px] w-full"
        aria-hidden
      >
        <path d={area} fill="var(--s1-bar)" />
        <path
          d={line}
          fill="none"
          stroke="var(--d1)"
          strokeWidth="2.5"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
        />
      </svg>
      {tests.map((t, i) => (
        <span
          key={t.id}
          title={`${t.score} on ${shortDate(t.at)}${t.local ? ' (local build)' : ''}`}
          className={`absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${t.local ? 'border-[var(--d1)] bg-[var(--surface)]' : 'border-[var(--surface)] bg-[var(--d1)]'}`}
          style={{ left: `${(xOf(i) / W) * 100}%`, top: yOf(t.score) }}
        />
      ))}
      {marks.map((m) => (
        <span
          key={m.d.id}
          className="absolute top-1 -translate-x-1/2"
          style={{ left: `${(m.x / W) * 100}%` }}
          title={`Went live ${shortDate(m.d.at)}${m.d.message ? `: ${m.d.message}` : ''}`}
        >
          <span className="block h-[132px] w-px border-l border-dashed border-[var(--border-strong)]" />
        </span>
      ))}
      {n > 1 && <Handle which="from" i={from} />}
      {n > 1 && <Handle which="to" i={to} />}
    </div>
  );
}

/** How many came in the days after it went live, each held against as many days before. */
function People({ since }: { since: number }) {
  const { base, site } = useApp();
  const q = useData<Impact>(`${base}/grow/impact?since=${since}`);
  const d = q.data;
  if (!d) return <div className="card h-[230px]" aria-busy="true" />;
  const than = `in the ${d.days === 1 ? 'day' : `${d.days} days`} before`;
  const cash = (v: number) => money(v, site.currency, { compact: true });
  const cells: Array<{ name: string; icon: React.ReactNode; a: number; b: number; cash?: boolean; title?: string }> = [
    { name: 'Everyone', icon: <Icon name="visitors" size={16} />, a: d.before.visitors, b: d.after.visitors },
    { name: 'Google', icon: <OrgIcon org="Google" size={16} />, a: d.before.google, b: d.after.google },
    { name: 'AI answers', icon: <Icon name="ai" size={16} />, a: d.before.aiAnswers, b: d.after.aiAnswers },
    { name: 'Money', icon: <Icon name="money" size={16} />, a: d.before.revenue, b: d.after.revenue, cash: true },
  ];
  return (
    <section
      className="card rise overflow-hidden"
      style={{ '--i': 3 } as React.CSSProperties}
      aria-label="People since it went live"
    >
      <header className="flex min-h-9 items-center gap-1 p-4 pb-3 sm:px-6 sm:pt-5">
        <h2 className="card-h">Since it went live</h2>
        <InfoTip>
          The {d.days === 1 ? 'day' : `${d.days} days`} after, held against as many before. They happened together: that
          isn’t proof of why.
          {d.hasSearchConsole && !d.tooEarly && (
            <>
              {' '}
              In Google: {compact(d.before.clicks)} → {compact(d.after.clicks)} clicks, shown{' '}
              {compact(d.before.impressions)} → {compact(d.after.impressions)} times
              {d.searchDays < d.days
                ? `, over the ${d.searchDays} ${d.searchDays === 1 ? 'day' : 'days'} each side it has finished counting`
                : ''}
              .
            </>
          )}
        </InfoTip>
        <span className="flex-1" />
        {d.tooEarly && (
          <span
            className="rounded-full bg-hover px-3 py-0.5 text-[15px] font-medium text-muted"
            title="Search takes time to react: the first week says little"
          >
            Day {d.days} of 7
          </span>
        )}
      </header>
      <div className={`platforms ${d.tooEarly ? 'opacity-45' : ''}`} style={{ '--cells': 2 } as React.CSSProperties}>
        {cells.map((c) => (
          <Cell
            key={c.name}
            name={c.name}
            icon={c.icon}
            value={c.cash ? cash(c.b) : compact(c.b)}
            sign={d.tooEarly ? <></> : <Sign now={c.b} before={c.a} than={than} format={c.cash ? cash : compact} />}
          />
        ))}
      </div>
    </section>
  );
}

/** No release has reached us: the one press that makes each of them arrive by itself. */
function NoReleases() {
  const { canEdit, isDemo } = useApp();
  return (
    <section className="card rise flex items-center gap-4 p-4 sm:px-6 sm:py-5">
      <span className="flex -space-x-1.5" aria-hidden>
        <LogoTile size={40}>
          <BrandIcon name="Vercel" size={18} />
        </LogoTile>
        <LogoTile size={40}>
          <BrandIcon name="GitHub" size={20} />
        </LogoTile>
      </span>
      <h2 className="card-h min-w-0 flex-1" title="The days before it, beside the days after">
        See what each release did
      </h2>
      {canEdit && !isDemo && (
        <button
          type="button"
          onClick={() => navigate({ view: 'grow', params: { tab: 'connect' } })}
          className="press inline-flex h-10 items-center rounded-xl bg-s1 px-4 text-[16px] font-semibold text-on-s1"
        >
          Connect
        </button>
      )}
    </section>
  );
}

/** What the newer test found better or worse than the older one. */
function Changed({ c }: { c: Comparison }) {
  const [side, setSide] = useState<'better' | 'worse'>('better');
  const better = [
    ...c.fixed.map((x) => ({ id: x.id, name: x.title, partly: x.to !== 'pass' })),
    ...c.pagesAdded.map((p) => ({ id: p.page, name: `New page for “${p.keyword}”`, partly: false })),
    ...c.spellingsWon.map((w) => ({ id: w, name: `“${w}” now reaches you`, partly: false })),
  ];
  const worse = c.worse.map((x) => ({ id: x.id, name: x.title, partly: false }));
  const good = side === 'better';
  return (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 2 } as React.CSSProperties} aria-label="What changed">
      <h2 className="card-h">What changed</h2>
      <div className="heaps !grid-cols-2 sm:max-w-[300px]" role="tablist" aria-label="What changed">
        {(
          [
            ['better', better.length, 'Better', 'var(--gained)'],
            ['worse', worse.length, 'Worse', 'var(--ring-bad)'],
          ] as const
        ).map(([key, n, label, color]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={side === key}
            onClick={() => setSide(key)}
            className="heap press"
          >
            <b className="num">{n}</b>
            <span className="flex items-center gap-1.5">
              <i className="h-2 w-2 rounded-full" style={{ background: n ? color : 'var(--border-strong)' }} /> {label}
            </span>
          </button>
        ))}
      </div>
      <Lines
        rows={good ? better : worse}
        id={(x) => x.id}
        name={(x) => x.name}
        title={(x) => (x.partly ? `${x.name}: partly` : x.name)}
        icon={(x) =>
          good ? (
            <Icon name="check" size={16} strokeWidth={2.4} className={x.partly ? 'text-muted' : 'text-up-good'} />
          ) : (
            <Icon name="x" size={16} strokeWidth={2.4} className="text-[var(--down-bad)]" />
          )
        }
        cols={[]}
        wrap
        first={6}
        empty={good ? 'Nothing yet.' : 'Nothing got worse.'}
      />
    </section>
  );
}

export function CompareTab({
  tests,
  deploys,
  focus,
  onTest,
  testing,
}: {
  tests: TestSummary[];
  deploys: Deploy[];
  focus?: string;
  onTest: () => void;
  testing: boolean;
}) {
  const { base, canEdit, isDemo } = useApp();
  const phone = usePhone();
  // Oldest first, for the line.
  const ordered = useMemo(() => [...tests].reverse(), [tests]);
  const n = ordered.length;
  const focusAt = focus ? ordered.findIndex((t) => t.id === focus) : -1;
  const [range, setRange] = useState<{ from: number; to: number }>({ from: 0, to: Math.max(n - 1, 0) });
  useEffect(
    () => setRange({ from: focusAt > 0 ? focusAt - 1 : 0, to: focusAt > 0 ? focusAt : Math.max(n - 1, 0) }),
    [n, focusAt],
  );
  const a = ordered[range.from];
  const b = ordered[range.to];
  const cmp = useData<Comparison>(a && b && a.id !== b.id ? `${base}/grow/compare?from=${a.id}&to=${b.id}` : null);
  const c = cmp.data;
  // What people come here for stands first: each release, and what it did. The page's own test scores follow.
  const releases = deploys.length ? <ChangeResults deploys={deploys} /> : <NoReleases />;

  if (n < 2) {
    return (
      <div className="space-y-4">
        {releases}
        <section className="card rise flex flex-col items-center gap-3 px-6 py-12 text-center">
          <div className="num text-[52px]">{scoreOf(ordered[0]) ?? '–'}</div>
          <h2 className="text-[20px] font-semibold tracking-tight">
            {!ordered[0]
              ? 'Run your first test'
              : scoreOf(ordered[0]) === null
                ? 'Your before starts when your page opens'
                : 'This is your before'}
          </h2>
          <p className="text-[16px] text-muted">
            {!ordered[0]
              ? 'That will be your before.'
              : scoreOf(ordered[0]) === null
                ? `We tried ${timeAgo(ordered[0].at)}.`
                : 'Change something, go live, test again.'}
          </p>
          {canEdit && !isDemo && (
            <button
              type="button"
              disabled={testing}
              onClick={onTest}
              className="press mt-1 inline-flex h-11 items-center gap-2 rounded-xl bg-s1 px-5 text-[16px] font-semibold text-on-s1 disabled:opacity-40"
            >
              <Icon name="refresh" size={15} /> {testing ? 'Testing…' : 'Test now'}
            </button>
          )}
        </section>
      </div>
    );
  }

  const score = (
    <section className="card rise p-4 sm:p-6" style={{ '--i': 1 } as React.CSSProperties} aria-label="Site score">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">Site score</h2>
        {(a?.local || b?.local) && <InfoTip>One of these two is a build on your computer, not your live site.</InfoTip>}
        <span className="flex-1" />
        <span className="tnum whitespace-nowrap text-[15px] text-muted">
          {a && shortDate(a.at)} – {b && shortDate(b.at)}
        </span>
      </header>
      <div className="stand one">
        <span className="stand-now">
          <span className="num">{b?.score}</span>
          {a && b && (
            <Sign now={b.score} before={a.score} as={b.score - a.score} than={`${a.score} on ${shortDate(a.at)}`} />
          )}
        </span>
      </div>
      <Timeline
        tests={ordered}
        deploys={deploys}
        from={range.from}
        to={range.to}
        onChange={(from, to) => setRange({ from, to })}
      />
      {c && (
        <ul className="mt-5 grid grid-cols-2 gap-x-5 gap-y-5 lg:gap-x-8">
          {c.sections.map((s) => {
            const title = SECTIONS[s.id as SectionId].title;
            return (
              <li
                key={s.id}
                className="relative pb-2.5"
                title={s.from === null ? undefined : `${title}: ${s.from} → ${s.to ?? '–'}`}
              >
                <span className="flex items-center gap-2 text-[15px] leading-[26px]">
                  <span className="min-w-0 flex-1 truncate text-muted">{title}</span>
                  <b className="tnum font-semibold text-ink">{s.to ?? '–'}</b>
                  {s.delta ? <Sign now={s.to ?? 0} before={s.from ?? 0} as={s.delta} small /> : null}
                </span>
                <RowBar under w={s.to ?? 0} was={s.from} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
  const live =
    a && !a.local && b && !b.local ? (
      <People since={deploys.filter((d) => d.at > a.at && d.at <= b.at).sort((x, y) => x.at - y.at)[0]?.at ?? b.at} />
    ) : null;
  const panes: Array<PaneDef | null> = [
    { key: 'releases', label: 'Releases', icon: 'bolt', body: releases },
    { key: 'score', label: 'Score', icon: 'lineChart', body: score },
    c ? { key: 'changed', label: 'Changed', icon: 'check', body: <Changed c={c} /> } : null,
    live ? { key: 'people', label: 'People', icon: 'visitors', body: live } : null,
  ];
  if (phone) return <Panes id="compare" panes={panes} />;
  return (
    <div className="space-y-4">
      {releases}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {score}
        <div className="space-y-4">
          {c && <Changed c={c} />}
          {live}
        </div>
      </div>
    </div>
  );
}
