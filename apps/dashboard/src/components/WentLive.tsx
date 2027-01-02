import { useData, type ReleaseMark } from '../api';
import { useApp } from '../context';
import { timeAgo } from '../format';
import type { ChangeResult, Verdict } from '../pages/grow/types';
import { aDay, type Around } from '../release';
import { navigate } from '../router';
import { Icon } from './icons';
import { Sign } from './Sign';
import { BrandIcon } from './logos';

/**
 * The foot of the main chart: the last release, and people a day before it and after it. Pressed, both levels
 * are drawn on the chart and the verdict comes (grow/results.ts: judged on day 7, 14 and 28 against the
 * site's own ups and downs). Until there is one the sign has no colour: the two happened together, which
 * isn't proof.
 */
const SAYS: Record<Verdict, { say: string; tone?: string }> = {
  helped: { say: 'Helped', tone: 'var(--up-good)' },
  hurt: { say: 'Hurt', tone: 'var(--down-bad)' },
  no_change: { say: 'No clear change' },
  too_few: { say: 'Too small to tell' },
  too_early: { say: 'Too early to tell' },
};

function ReleaseIcon({ source, size = 14 }: { source: ReleaseMark['source']; size?: number }) {
  if (source === 'vercel') return <BrandIcon name="Vercel" size={size} />;
  if (source === 'github') return <BrandIcon name="GitHub" size={size + 2} />;
  return <Icon name={source === 'agent' ? 'ai' : 'code'} size={size + 1} />;
}

export function WentLive({
  day,
  list,
  split,
  open,
  onToggle,
}: {
  day: string;
  list: ReleaseMark[];
  split: Around | null;
  open: boolean;
  onToggle: () => void;
}) {
  const { base } = useApp();
  const results = useData<{ changes: ChangeResult[] }>(open ? `${base}/grow/results` : null).data;
  const last = list.at(-1);
  if (!last) return null;
  const c = results?.changes.find((x) => x.day === day);
  const newest = c && [...c.checkpoints].reverse().find((p) => p.verdict !== 'too_early');
  const verdict: Verdict | null = !results
    ? null
    : c?.so_far && (c.so_far.verdict === 'helped' || c.so_far.verdict === 'hurt')
      ? c.so_far.verdict
      : (newest?.verdict ?? 'too_early');
  const judged = verdict === 'helped' || verdict === 'hurt';
  return (
    <div className="went-row">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="went-main press"
        title={list.map((r) => r.message).join('\n')}
      >
        <span className="went-pic">
          <ReleaseIcon source={last.source} />
        </span>
        <span className="min-w-0 truncate text-[16px] font-medium">{last.message}</span>
        <span className="shrink-0 text-[15px] text-muted max-sm:hidden">
          {list.length > 1 ? `+${list.length - 1} · ` : ''}
          {timeAgo(last.at)}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-3">
          {split ? (
            <>
              <span className="tnum text-[16px] text-muted max-sm:hidden">{aDay(split.before)}</span>
              <Icon name="arrowRight" size={14} className="text-muted max-sm:hidden" />
              <b className="tnum text-[18px] font-semibold">{aDay(split.after)}</b>
              <Sign
                now={split.after}
                before={split.before}
                sure={judged}
                tone={judged ? undefined : 'same'}
                format={aDay}
              />
            </>
          ) : (
            <span className="text-[15px] text-muted">Compared from tomorrow</span>
          )}
          <Icon
            name="chevronDown"
            size={16}
            className={`text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>
      {open && (
        <div className="went-more open-in">
          <span className="text-[15px] text-muted">
            {split
              ? `${split.days} ${split.days === 1 ? 'day' : 'days'} before, ${split.days} after`
              : 'One full day after it comes first'}
          </span>
          {verdict && (
            <span className="text-[15px] font-semibold" style={{ color: SAYS[verdict].tone }}>
              {SAYS[verdict].say}
            </span>
          )}
          <button
            type="button"
            onClick={() => navigate({ view: 'grow', params: { tab: 'compare', day } })}
            className="press ml-auto inline-flex h-9 items-center gap-1.5 rounded-[10px] px-2.5 text-[15px] font-medium hover:bg-hover"
          >
            Every release <Icon name="arrowRight" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
