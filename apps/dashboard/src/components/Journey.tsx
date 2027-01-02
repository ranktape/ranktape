import { useData } from '../api';
import { useApp } from '../context';
import { shortDate } from '../format';
import { navigate } from '../router';
import { useOnscreen } from '../onscreen';
import { GO, stageFill, type StageId } from '../journeyGo';
import { Icon } from './icons';
import { ErrorNote, Tip } from './ui';

/** What GET /:site/journey answers (apps/server/src/journey/journey.ts). */
interface Milestone {
  id: string;
  stage: StageId;
  label: string;
  how: string;
  at: number | null;
}
interface JourneyData {
  startedAt: number;
  /** whole days since the start: 0 on the first day (the card says "Day 1") */
  day: number;
  stage: StageId;
  stages: Array<{ id: StageId; label: string; fromDay: number; done: number; of: number; current: boolean }>;
  milestones: Milestone[];
  next: Milestone | null;
  sentence: string;
}

/**
 * The growth journey: five stretches of time from the first day to the first year, each with the milestones a
 * site usually meets there. A dot fills only when the thing really happened (its date is in the tip). One
 * line below says the next step and where it is done. Nothing moves after the first look: the track grows
 * once, the dots arrive once.
 */
export function JourneyCard() {
  const { base } = useApp();
  const near = useOnscreen<HTMLElement>('journey');
  const j = useData<JourneyData>(`${base}/journey`, undefined, near.where);
  const d = j.data;
  const reached = d ? d.milestones.filter((m) => m.at !== null).length : 0;
  const next = d?.next ?? null;
  const go = next ? GO[next.id] : undefined;
  return (
    <section
      ref={near.ref}
      className="card rise flex flex-col gap-5 p-5 lg:col-span-2"
      aria-label={d?.sentence ?? 'Your journey'}
      aria-busy={!d && !j.error}
    >
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Your journey</h2>
        {d && (
          <span className="tnum text-[15px] text-muted">
            Day {(d.day + 1).toLocaleString('en-US')} · {reached} of {d.milestones.length}
          </span>
        )}
      </header>

      {j.error && !d ? (
        <ErrorNote error={j.error} onRetry={j.reload} />
      ) : (
        <div>
          <div className="flex gap-1.5">
            {(d?.stages ?? SKELETON).map((s, i) => {
              const fill = d ? stageFill(s, d.day) : 0;
              const dots = d ? d.milestones.filter((m) => m.stage === s.id) : [];
              const late = i >= 3;
              return (
                <div key={s.id} className="relative h-6 flex-1">
                  <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--grid)]">
                    {fill > 0 && (
                      <div
                        className="t-grow h-full rounded-full bg-bar"
                        style={{ width: `${fill * 100}%`, ['--i' as string]: i }}
                      />
                    )}
                  </div>
                  {dots.map((m, k) => {
                    const isNext = next?.id === m.id;
                    const tip =
                      m.at !== null
                        ? `${m.label} · ${shortDate(m.at)}`
                        : isNext
                          ? `Next: ${m.label}`
                          : `Not yet: ${m.label}`;
                    return (
                      <span
                        key={m.id}
                        className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                        style={{ left: `${((k + 1) / (dots.length + 1)) * 100}%` }}
                      >
                        <Tip tip={tip} end={late} className="rounded-full">
                          <span
                            className={`t-dot grid h-[18px] w-[18px] place-items-center rounded-full ${
                              m.at !== null
                                ? 'bg-[var(--d1)] text-page'
                                : isNext
                                  ? 'border-2 border-[var(--ink)] bg-[var(--surface)]'
                                  : 'border-2 border-[var(--border-strong)] bg-[var(--surface)]'
                            }`}
                            style={{ ['--i' as string]: i * 6 + k + 20 }}
                          >
                            {m.at !== null && <Icon name="check" size={11} strokeWidth={3} />}
                          </span>
                        </Tip>
                      </span>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex gap-1.5">
            {(d?.stages ?? SKELETON).map((s) => (
              <span
                key={s.id}
                className={`flex-1 whitespace-nowrap text-[15px] ${s.current ? 'font-semibold text-ink' : 'text-muted'}`}
              >
                {s.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {d &&
        (next && next.id !== 'year' ? (
          <button
            type="button"
            disabled={!go}
            onClick={() => go && navigate({ view: go.view, params: go.tab ? { tab: go.tab } : {} })}
            className="press group -mx-2 -mb-2 flex items-center gap-3 rounded-[12px] px-2 py-2 text-left enabled:hover:bg-hover"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] font-semibold tracking-[-0.01em]">
                <span className="text-muted">Next · </span>
                {next.label}
              </span>
              <span className="mt-0.5 block text-[15px] text-muted">{next.how}</span>
            </span>
            {go && (
              <Icon
                name="chevronRight"
                size={16}
                className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
              />
            )}
          </button>
        ) : (
          <p className="text-[16px] text-muted">{next ? next.how : 'Every milestone reached.'}</p>
        ))}
    </section>
  );
}

/** Before the answer comes: the bare track, so the card keeps its shape and only fills in. */
const SKELETON: Array<{ id: StageId; label: string; fromDay: number; current: boolean }> = [
  { id: 'day', label: 'Day 1', fromDay: 0, current: false },
  { id: 'week', label: 'Week 1', fromDay: 7, current: false },
  { id: 'month', label: 'Month 1', fromDay: 30, current: false },
  { id: 'quarter', label: 'Month 3', fromDay: 90, current: false },
  { id: 'year', label: 'Year 1', fromDay: 365, current: false },
];
