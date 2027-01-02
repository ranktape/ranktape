import { useState } from 'react';
import { useData } from '../../api';
import { useApp } from '../../context';
import { compact, money, timeAgo } from '../../format';
import { Icon } from '../../components/icons';
import { Lines } from '../../components/Lines';
import { ReleasePictures } from '../../components/releasePictures';
import { InfoTip } from '../../components/ui';
import { Predicted, SeenGlance, SeenPages } from './Seen';
import type { ChangeResult, Deploy, Release, ResultCheckpoint, ResultTotals, Verdict } from './types';

/**
 * What each change did: one row per day something went live, with a 28-day track. Its dots at 7, 14 and 28
 * days fill in as each result comes in, coloured by what it showed, and the words beside it say the same
 * thing. The server looks every day (grow/proof.ts); when a change clears the line between the dots, a short
 * mark on the track shows the day it became clear, and that answer stands from then on.
 */

const DAY = 86_400_000;
const LONGEST = 28;
const dayMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
const shortDay = (key: string) =>
  new Date(dayMs(key)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** Today in the site's own time zone, as YYYY-MM-DD (the server judges by the same date). */
const todayIn = (tz: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
const pct = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x * 100))}%`;

const DOT: Record<Verdict, { fill: string; ring: string; label: string }> = {
  helped: { fill: 'var(--up-good)', ring: 'var(--up-good)', label: 'Helped' },
  hurt: { fill: 'var(--down-bad)', ring: 'var(--down-bad)', label: 'Hurt' },
  no_change: { fill: 'var(--muted)', ring: 'var(--muted)', label: 'No clear change' },
  too_few: { fill: 'transparent', ring: 'var(--muted)', label: 'Too small to tell' },
  too_early: { fill: 'transparent', ring: 'var(--border-strong)', label: 'Waiting' },
};

/** The newest result that is in, if any. */
const latest = (c: ChangeResult) => [...c.checkpoints].reverse().find((p) => p.verdict !== 'too_early');
/** Helped or hurt, as soon as a daily look crossed the line, even between the dots. */
const decided = (c: ChangeResult) =>
  c.so_far && (c.so_far.verdict === 'helped' || c.so_far.verdict === 'hurt') ? c.so_far : null;

const dotTitle = (p: ResultCheckpoint) => `${p.days} days: ${p.said}`;

function Track({ c, today, row }: { c: ChangeResult; today: string; row: number }) {
  // The day it went live counts on neither side, so day 1 is the day after.
  const passed = Math.max(0, Math.min(LONGEST, Math.round((dayMs(today) - dayMs(c.day)) / DAY) - 1));
  return (
    <span className="relative block h-3 px-[6px]" aria-hidden>
      <span className="absolute inset-x-[6px] top-1/2 h-1 -translate-y-1/2 rounded-full bg-s1-bar" />
      {passed > 0 && (
        <span
          className="t-grow absolute left-[6px] top-1/2 h-1 -translate-y-1/2 rounded-full bg-[var(--muted)] opacity-35"
          style={{ width: `calc((100% - 12px) * ${passed / LONGEST})`, '--i': row } as React.CSSProperties}
        />
      )}
      {(() => {
        // The day it became clear: a short upright mark in the verdict's colour.
        const clear = decided(c);
        if (!clear) return null;
        return (
          <span
            title={`Clear from day ${clear.day}`}
            className="t-dot absolute top-1/2 h-3 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={
              {
                left: `calc(6px + (100% - 12px) * ${clear.day / LONGEST})`,
                background: DOT[clear.verdict].fill,
                '--i': row * 6 + 4,
              } as React.CSSProperties
            }
          />
        );
      })()}
      {c.checkpoints.map((p, k) => {
        const d = DOT[p.verdict];
        return (
          <span
            key={p.days}
            title={dotTitle(p)}
            className="t-dot absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={
              {
                left: `calc(6px + (100% - 12px) * ${p.days / LONGEST})`,
                background: d.fill,
                boxShadow: `0 0 0 2px var(--surface), inset 0 0 0 2px ${d.ring}`,
                '--i': row * 6 + k * 5 + 8,
              } as React.CSSProperties
            }
          />
        );
      })}
    </span>
  );
}

/** The word beside the track: the newest result, or when the first one comes. */
function Said({ c, today }: { c: ChangeResult; today: string }) {
  const clear = decided(c);
  const p = latest(c);
  if (clear) {
    return (
      <b
        className="tnum whitespace-nowrap text-[16px] font-semibold"
        style={{ color: clear.verdict === 'helped' ? 'var(--up-good)' : 'var(--down-bad)' }}
        title={`${p?.control === 'pages' ? 'Visits on its pages' : 'Visits'}, clear by day ${clear.day}`}
      >
        {pct(clear.estimate)}
      </b>
    );
  }
  if (!p) {
    const first = c.checkpoints[0]!;
    const n = Math.max(0, Math.round((dayMs(first.ready_on) - dayMs(today)) / DAY));
    return (
      <span
        className="whitespace-nowrap text-[15px] text-muted"
        title={n <= 1 ? 'First result tomorrow' : `First result in ${n} days`}
      >
        {n <= 1 ? 'tomorrow' : `in ${n} days`}
      </span>
    );
  }
  return (
    <span className="whitespace-nowrap text-[15px] text-muted" title={`After ${p.days} days`}>
      {DOT[p.verdict].label}
    </span>
  );
}

function Cell({
  p,
  pick,
  isMoney,
  currency,
}: {
  p: ResultCheckpoint;
  pick: keyof ResultTotals;
  isMoney?: boolean;
  currency: string;
}) {
  if (p.verdict === 'too_early' || !p.before || !p.after)
    return <span className="text-muted">{p.verdict === 'too_early' ? shortDay(p.ready_on) : '–'}</span>;
  const f = (v: number) => (isMoney ? money(v, currency, { compact: true }) : compact(v));
  const a = p.before[pick];
  const b = p.after[pick];
  const change = a > 0 ? (b - a) / a : null;
  return (
    <span className="tnum whitespace-nowrap">
      <span className="text-muted">{f(a)} → </span>
      <b className="font-semibold text-ink">{f(b)}</b>
      {change !== null && Math.round(change * 100) !== 0 && <span className="ml-1.5 text-muted">{pct(change)}</span>}
    </span>
  );
}

function Details({ c, release, now }: { c: ChangeResult; release?: Release; now: number }) {
  const { site } = useApp();
  const rows: Array<{ label: string; pick: keyof ResultTotals; isMoney?: boolean }> = [
    { label: 'Visits', pick: 'visits' },
    { label: 'From Google', pick: 'google' },
    { label: 'From AI answers', pick: 'ai' },
    { label: 'Money', pick: 'money', isMoney: true },
  ];
  // The newest result that is in says it best: what it rests on, what could have shown, and whether Google
  // moved too.
  const p = latest(c);
  const pages = c.pages ?? [];
  return (
    <div className="mb-2 rounded-2xl bg-[var(--sunken)] px-3.5 py-3 sm:ml-9">
      {release?.predictions.map((p) => (
        <div key={p.id} className="mb-3">
          <Predicted p={p} />
        </div>
      ))}
      {c.what.length > 1 && (
        <ul className="mb-2 space-y-0.5 text-[15px] text-ink-2">
          {c.what.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-[15px]">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1 pr-4 font-normal" />
              {c.checkpoints.map((p) => (
                <th key={p.days} className="py-1 pr-4 font-normal">
                  {p.days} days
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.pick}>
                <td className="py-1 pr-4 text-muted">{r.label}</td>
                {c.checkpoints.map((p) => (
                  <td key={p.days} className="py-1 pr-4">
                    <Cell p={p} pick={r.pick} isMoney={r.isMoney} currency={site.currency} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 max-w-[70ch] text-[15px] text-ink-2">{p ? p.said : c.checkpoints[0]!.said}</p>
      {pages.length > 0 && p && p.control !== 'pages' && (
        <p className="mt-1 text-[15px] text-muted">
          Its pages had too few visits to measure alone, so this is the whole site.
        </p>
      )}
      {release && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <SeenPages pages={release.pages} blind={release.blind} now={now} />
        </div>
      )}
      <ReleasePictures ids={c.ids} />
    </div>
  );
}

const sourceIcon = (d?: Deploy) => (d?.source === 'tracker' ? 'eye' : d?.source === 'agent' ? 'ai' : 'code');

/**
 * The plain list of what went live, for when results can't be shown (a shared dashboard, or nothing in 90
 * days).
 */
function WentLive({ deploys }: { deploys: Deploy[] }) {
  return (
    <section className="card rise p-4 sm:p-6" aria-label="Went live">
      <h2 className="card-h mb-2">Went live</h2>
      <Lines
        rows={deploys}
        id={(d) => d.id}
        name={(d) =>
          d.message ||
          (d.source === 'tracker' ? `We noticed a new version${d.page ? ` of ${d.page}` : ''}` : 'New version')
        }
        title={(d) => (d.sha ? d.sha.slice(0, 7) : undefined)}
        icon={(d) => <Icon name={sourceIcon(d)} size={17} className="text-muted" />}
        cols={[{ key: 'at', w: 92, phone: 76, get: (d) => timeAgo(d.at) }]}
        first={8}
      />
    </section>
  );
}

export function ChangeResults({ deploys }: { deploys: Deploy[] }) {
  const { base, site, route } = useApp();
  const q = useData<{ changes: ChangeResult[] }>(deploys.length ? `${base}/grow/results` : null);
  // Which AIs have read each release's pages since, and its locked prediction: beside the results, never in
  // their way.
  const rel = useData<{ releases: Release[] }>(deploys.length ? `${base}/grow/releases` : null);
  // From the dashboard's chart: the release looked at there is the one already open here.
  const [open, setOpen] = useState<string | null>(route.params.day ?? null);
  if (!deploys.length) return null;
  const changes = q.data?.changes ?? [];
  if (!changes.length) return q.data || q.error ? <WentLive deploys={deploys} /> : <div className="card h-[120px]" />;
  const today = todayIn(site.timezone);
  const byId = new Map(deploys.map((d) => [d.id, d]));
  const releaseOf = new Map((rel.data?.releases ?? []).map((r) => [r.day, r]));
  const now = Date.now();
  return (
    <section className="card rise p-4 sm:p-6" aria-label="What each change did">
      <header className="mb-1 flex min-h-9 items-center gap-1">
        <h2 className="card-h">What each change did</h2>
        <InfoTip>
          Visits after it, held against before, next to what your site does by itself: looked at after 7, 14 and 28
          days. It isn’t proof of why.
          <span className="mt-2 grid gap-1">
            {(['helped', 'hurt', 'no_change', 'too_few', 'too_early'] as const).map((v) => (
              <span key={v} className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: DOT[v].fill, boxShadow: `inset 0 0 0 2px ${DOT[v].ring}` }}
                />
                {DOT[v].label}
              </span>
            ))}
          </span>
        </InfoTip>
      </header>
      <ul>
        {changes.map((c, row) => {
          const first = c.ids.map((id) => byId.get(id)).find(Boolean);
          const isOpen = open === c.day;
          const release = releaseOf.get(c.day);
          return (
            <li key={c.day}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : c.day)}
                title={c.what.join('\n')}
                className="release press line-press"
              >
                <Icon name={sourceIcon(first)} size={17} className="release-by text-muted" />
                <span className="release-name">
                  <span className="truncate text-[16px] font-medium">{c.what[0]}</span>
                  {c.what.length > 1 && <span className="shrink-0 text-[15px] text-muted">+{c.what.length - 1}</span>}
                </span>
                <span className="release-seen">{release && <SeenGlance pages={release.pages} now={now} />}</span>
                <span className="release-track">
                  <Track c={c} today={today} row={row} />
                </span>
                <span className="release-said">
                  <Said c={c} today={today} />
                </span>
                <span className="release-at tnum">{timeAgo(c.at)}</span>
              </button>
              {isOpen && <Details c={c} release={release} now={now} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
