import { Icon } from '../../components/icons';
import { OrgIcon } from '../../components/logos';
import { shortDate } from '../../format';
import type { PageSeen, ReleasePrediction, SeenMark } from './types';

/**
 * The Seen-It Clock and the release's prediction, on a release in Before / after.
 *
 * Each engine's logo sits in a ring. While the engine hasn't read the new page, the ring fills as its usual
 * wait passes (the days in which it re-reads half of pages), so "not yet" on day 3 of ChatGPT's usual 28
 * looks as normal as it is. A dashed ring: RankTape can't see that engine on this site.
 */

const DAY = 86_400_000;

/** How far round the ring goes: closed once read, else the share of the usual wait that has passed. */
function share(m: SeenMark, since: number, now: number): number {
  if (m.state === 'seen') return 1;
  if (m.state === 'unknown' || !m.usual) return 0;
  return Math.min(1, Math.max(0.05, (now - since) / DAY / m.usual.days));
}

function markTitle(m: SeenMark, since: number, now: number): string {
  if (m.state === 'seen')
    return `${m.name}: ${m.label.toLowerCase()}, ${m.by === 'live' ? "opened live for someone's question" : 'by its search crawler'}`;
  if (m.state === 'unknown') return `${m.name}: RankTape can't see its reads on this site yet`;
  const day = Math.max(0, Math.floor((now - since) / DAY));
  if (!m.usual) return `${m.name}: not yet, day ${day}`;
  return `${m.name}: not yet, day ${day}. It re-reads half of pages ${m.usual.over ? 'after more than' : 'within'} ${m.usual.days} days.`;
}

function Ring({ m, since, now, size, i }: { m: SeenMark; since: number; now: number; size: number; i: number }) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  const f = share(m, since, now);
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="absolute inset-0 -rotate-90"
        aria-hidden
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--border-strong)"
          strokeWidth="2"
          strokeDasharray={m.state === 'unknown' ? '2 3' : undefined}
        />
        {f > 0 && (
          <circle
            className="t-ring"
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={m.state === 'seen' ? 'var(--up-good)' : 'var(--muted)'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - f)}
            style={{ '--ring-c': c, '--i': i } as React.CSSProperties}
          />
        )}
      </svg>
      <span className={m.state === 'unknown' ? 'opacity-40' : ''}>
        <OrgIcon org={m.org} size={size - 12} />
      </span>
    </span>
  );
}

/** For the release's row: one ring per engine, over every page the release changed. */
export function SeenGlance({ pages, now }: { pages: PageSeen[]; now: number }) {
  if (!pages.length) return null;
  const since = Math.min(...pages.map((p) => p.since));
  const engines = pages[0]!.marks.map((m, k) => {
    const all = pages.map((p) => p.marks[k]!);
    const read = all.filter((x) => x.state === 'seen').length;
    const state = read === all.length ? 'seen' : all.some((x) => x.state !== 'unknown') ? 'not_yet' : 'unknown';
    const title =
      state === 'unknown'
        ? markTitle({ ...m, state }, since, now)
        : pages.length === 1
          ? markTitle(all[0]!, since, now)
          : `${m.name}: read ${read} of ${pages.length} changed pages since`;
    return { mark: { ...m, state } as SeenMark, title };
  });
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={engines.map((e) => e.title).join('. ')}>
      {engines.map((e, k) => (
        <span key={e.mark.engine} title={e.title}>
          <Ring m={e.mark} since={since} now={now} size={22} i={k} />
        </span>
      ))}
    </span>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * For the open release: each page it changed, with one mark per engine in words. The page's sentence shows
 * only while an engine hasn't read it (that is when it needs explaining); engines RankTape can't see are said
 * once, at the end.
 */
export function SeenPages({ pages, blind, now }: { pages: PageSeen[]; blind: string; now: number }) {
  return (
    <div>
      <h4 className="mb-2 text-[15px] font-semibold">Read by AI since it went live</h4>
      {!pages.length && (
        <p className="text-[15px] text-muted">Name the pages a release changes, and you see when each AI reads them.</p>
      )}
      <ul className="space-y-3.5">
        {pages.map((p) => (
          <li key={p.page}>
            <div className="mb-1.5 truncate text-[15px] font-medium">{p.page === '/' ? '/ (home)' : p.page}</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
              {p.marks.map((m, k) => (
                <div
                  key={m.engine}
                  title={markTitle(m, p.since, now)}
                  className="flex min-w-0 items-center gap-2 text-[15px] leading-tight"
                >
                  <Ring m={m} since={p.since} now={now} size={28} i={k} />
                  <span className="min-w-0">
                    <span className="block font-medium text-ink">{m.name}</span>
                    <span className={`block ${m.state === 'seen' ? 'text-ink-2' : 'text-muted'}`}>
                      {lower(m.label)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
            {p.marks.some((m) => m.state === 'not_yet') && <p className="mt-1.5 text-[15px] text-muted">{p.say}</p>}
          </li>
        ))}
      </ul>
      {blind && <p className="mt-3 text-[15px] text-muted">{blind}</p>}
    </div>
  );
}

const GRADE: Record<ReleasePrediction['grade'], { label: string; icon: string; tone: string | null }> = {
  right: { label: 'Right', icon: 'check', tone: 'var(--up-good)' },
  wrong: { label: 'Wrong', icon: 'x', tone: 'var(--down-bad)' },
  cant_tell: { label: "Can't tell yet", icon: 'history', tone: null },
};

/**
 * The prediction locked when the release went live, and its grade. Graded first: it is the one thing that was
 * said.
 */
export function Predicted({ p }: { p: ReleasePrediction }) {
  const g = GRADE[p.grade];
  return (
    <div className="flex items-start gap-3">
      <span
        className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full"
        style={
          g.tone
            ? { background: g.tone, color: 'var(--surface)' }
            : { background: 'var(--hover)', color: 'var(--muted)' }
        }
      >
        <Icon name={g.icon} size={14} />
      </span>
      <div className="min-w-0">
        <div className="text-[15px]">
          <b className="font-semibold" style={g.tone ? { color: g.tone } : undefined}>
            {g.label}.
          </b>{' '}
          <span className="text-ink">Predicted: {lower(p.words)}</span>
        </div>
        <div className="text-[15px] text-muted">{p.why}</div>
        <div className="mt-0.5 text-xs text-muted" title={`SHA-256 ${p.hash}`}>
          Locked {shortDate(p.at)} by {p.author === 'owner' ? 'you' : 'your AI'}, can't be changed ·{' '}
          <span className="tnum">{p.hash.slice(0, 10)}</span>
        </div>
      </div>
    </div>
  );
}
