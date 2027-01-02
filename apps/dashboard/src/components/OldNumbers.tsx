import { Suspense, useState, type CSSProperties } from 'react';
import { OLD_TOOLS, type OldLine } from '@ranktape/shared/src/old/days';
import { useData } from '../api';
import { useApp } from '../context';
import { useLiveEvent } from '../live';
import { usePhone } from '../media';
import { page } from '../motion';
import { inDates, whereTheyShow } from '../old';
import { statsQuery } from '../router';
import { BrandIcon } from './logos';

const PulseChart = page(() => import('./PulseChart'));
const BringOld = page(() => import('./BringOld'));

/**
 * A line, the tool's logo and its name: the chart's key for a line that isn't ours. Press it to take the line
 * off, or put it on.
 */
export function OldKey({ lines, on, onPick }: { lines: OldLine[]; on: OldLine | null; onPick?: (id: string) => void }) {
  const here = inDates(lines);
  return (
    <>
      {here.map((l) => {
        const lit = l === on;
        const n = l.days.reduce((s, d) => s + d[2], 0);
        const says = `${n.toLocaleString('en-US')} visits in these dates, as ${l.name} counted them. Not added to yours.${l.clock ? ` Its days follow ${l.clock} time.` : ''}`;
        return (
          <button
            key={l.id}
            type="button"
            aria-pressed={lit}
            aria-label={l.name}
            title={says}
            disabled={!onPick}
            onClick={() => onPick?.(lit ? 'off' : l.id)}
            className={`press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full ${here.length > 1 ? 'px-3 max-sm:px-2' : 'px-3'} text-[15px] font-medium ${lit ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}
          >
            {lit && <span className="h-0.5 w-3 shrink-0 rounded-full bg-[var(--faint)]" aria-hidden />}
            <BrandIcon name={l.name} size={16} />
            {(lit || here.length === 1) && <span className={here.length > 1 ? 'max-sm:hidden' : ''}>{l.name}</span>}
          </button>
        );
      })}
    </>
  );
}

/**
 * A site that brought its old numbers before anybody was counted here: its past year is on the first screen
 * at once, under what we read of the site.
 */
export function OldYear() {
  const { base, site } = useApp();
  const phone = usePhone();
  const old = useData<{ old: OldLine[] }>(`${base}/old?period=12m`);
  useLiveEvent<{ type: string }>(base, 'grow', (m) => m.type === 'connect' && old.reload());
  // Numbers that ended longer ago than that: their own newest year.
  const all = old.data?.old ?? [];
  const far = all.length && !inDates(all).length ? all[0]! : null;
  const older = useData<{ old: OldLine[] }>(
    far ? `${base}/old?${statsQuery({ ...whereTheyShow(far.from, far.to, site.timezone), filters: {} })}` : null,
  );
  const line = inDates(far ? (older.data?.old ?? []) : all)[0];
  if (!line) return null;
  const days: string[] = [];
  for (let t = Date.parse(line.days[0]![0]); t <= Date.parse(line.days[line.days.length - 1]![0]); t += 86_400_000)
    days.push(new Date(t).toISOString().slice(0, 10));
  const none = { visitors: 0, pageviews: 0, revenue: 0 };
  return (
    <section className="card rise overflow-hidden" style={{ '--i': 3 } as CSSProperties}>
      <div className="flex items-center justify-between gap-3 px-6 pt-5">
        <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Before RankTape</h2>
        <OldKey lines={[line]} on={line} />
      </div>
      <div className="-mt-7 px-2 pb-2">
        <Suspense fallback={<div style={{ height: phone ? 250 : 320 }} />}>
          <PulseChart
            data={{ interval: 'day', points: days.map((bucket) => ({ bucket, ...none })) }}
            show={{ visitors: true, revenue: false }}
            currency={site.currency}
            tz={site.timezone}
            since={null}
            old={line}
            height={phone ? 250 : 320}
          />
        </Suspense>
      </div>
    </section>
  );
}

/** The way in for somebody who comes from another tool: its logo, and the one thing to press. */
export function OldDoor({ line = false }: { line?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {line && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          onPointerEnter={() => void BringOld.warm().catch(() => undefined)}
          className="line-row line-press press min-h-[58px]"
          title="From Plausible, Umami, Fathom or Matomo"
        >
          <span className="grid w-8 shrink-0 place-items-center">
            <BrandIcon name={OLD_TOOLS[0]!.name} size={24} />
          </span>
          <span className="min-w-0 flex-1 truncate text-[16px] font-medium">Your old numbers</span>
          <span className="shrink-0 rounded-xl bg-hover px-3.5 py-2 text-[15px] font-semibold">Bring</span>
        </button>
      )}
      {!line && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          onPointerEnter={() => void BringOld.warm().catch(() => undefined)}
          className="card press flex min-h-[84px] w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-hover"
        >
          <span className="flex shrink-0 -space-x-2.5">
            {OLD_TOOLS.slice(0, 3).map((t) => (
              <span
                key={t.id}
                className="grid h-9 w-9 place-items-center rounded-full bg-surface ring-1 ring-[var(--border)]"
              >
                <BrandIcon name={t.name} size={19} />
              </span>
            ))}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[20px] font-semibold leading-tight tracking-[-0.012em]">Your old numbers</span>
            <span className="mt-0.5 block text-[15px] leading-snug text-muted">
              From Plausible, Umami, Fathom or Matomo
            </span>
          </span>
          <span className="shrink-0 text-[17px] font-semibold">Bring</span>
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <BringOld open onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

/** The same door on a new site's first screen, until something came through it. */
export function NewDoor() {
  const { base } = useApp();
  const old = useData<{ old: OldLine[] }>(`${base}/old?period=12m`);
  return old.data && old.data.old.length === 0 ? <OldDoor /> : null;
}
