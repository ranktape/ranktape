import type { CSSProperties } from 'react';
import { Lines } from '../../components/Lines';
import { Sign } from '../../components/Sign';
import { InfoTip } from '../../components/ui';

/**
 * What ChatGPT searched before answering (server: atlas/atlas.ts). Three meters, each a 0–100% track: the dot
 * is the share seen, and the shaded part opens out from it to where the same questions will likely sit in
 * later weeks (a 95% band with a day as its unit). Before a second day there is no honest band, so the track
 * says so instead. "Up from" shows only when the last 7 days moved by more than day-to-day noise.
 */

interface Share {
  answers: number;
  yes: number;
  questions: number;
  days: number;
  rate: number | null;
  low: number | null;
  high: number | null;
  /** about how many more answers would narrow the band to ±15 points; a suggestion, never a purchase */
  more_answers: number | null;
}

interface Change {
  before: number | null;
  now: number | null;
  clear: 'up' | 'down' | null;
}

export interface AtlasData {
  days: number;
  answers: number;
  measured: number;
  found: Share;
  picked: Share;
  knew: Share;
  lately: { found: Change; picked: Change; knew: Change };
  missed: Array<{ label: string; searches: string[]; times: number; days: number; returning: boolean }>;
  /** the chance ChatGPT's next search for these questions is one already seen; null under 40 searches */
  coverage: number | null;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** "in about 5 days" or "in about 2 weeks": the band's suggestion as time at today's pace of answers */
function narrowsIn(share: Share): string | null {
  if (share.more_answers === null || !share.days) return null;
  const days = Math.ceil(share.more_answers / (share.answers / share.days));
  return days < 7
    ? `in about ${days} ${days === 1 ? 'day' : 'days'}`
    : `in about ${Math.round(days / 7)} ${Math.round(days / 7) === 1 ? 'week' : 'weeks'}`;
}

function Meter({
  label,
  why,
  share,
  change,
  i,
}: {
  label: string;
  why: string;
  share: Share;
  change: Change;
  i: number;
}) {
  const { rate, low, high } = share;
  const banded = rate !== null && low !== null && high !== null;
  const said =
    rate === null
      ? `${label}: no answers yet`
      : banded
        ? `${label}: ${pct(rate)} of ${share.answers} answers, likely between ${pct(low)} and ${pct(high)}`
        : `${label}: ${pct(rate)} of ${share.answers} answers, a range after the second day`;
  return (
    <div
      className="flex h-12 items-center gap-3.5 px-1.5 sm:px-2.5"
      title={`${why}. ${said}`}
      aria-label={said}
      role="img"
    >
      <span className="w-[84px] shrink-0 text-[16px] font-medium">{label}</span>
      <span className="relative h-[14px] min-w-0 flex-1 rounded-[4px] bg-hover">
        {banded && (
          <span
            className="atlas-band absolute inset-y-0 rounded-[4px]"
            style={
              {
                left: `${low * 100}%`,
                width: `${Math.max(1, (high - low) * 100)}%`,
                transformOrigin: `${high > low ? ((rate - low) / (high - low)) * 100 : 50}% center`,
                '--i': i,
              } as CSSProperties
            }
          />
        )}
        {rate !== null && (
          <span
            className="atlas-dot absolute top-1/2 h-[18px] w-[4px] -translate-x-1/2 -translate-y-1/2 rounded-[2px]"
            style={{ left: `${rate * 100}%`, '--i': i } as CSSProperties}
          />
        )}
      </span>
      {change.clear && change.before !== null && change.now !== null && (
        <Sign
          now={change.now * 100}
          before={change.before * 100}
          as={Math.round((change.now - change.before) * 100)}
          than={`points: the last 7 days against ${pct(change.before)} in the days before, on the same questions`}
          small
        />
      )}
      <b className="tnum w-11 shrink-0 text-right text-[18px] font-semibold">{rate === null ? '–' : pct(rate)}</b>
    </div>
  );
}

export function AiSearches({ atlas }: { atlas: AtlasData }) {
  if (!atlas.measured) return null;
  return (
    <section
      className="card rise min-w-0 p-4 sm:p-6"
      style={{ '--i': 1 } as CSSProperties}
      aria-label="What ChatGPT searched"
    >
      <header className="mb-1 flex h-9 items-center gap-1">
        <h2 className="card-h">ChatGPT searched</h2>
        <InfoTip>
          ChatGPT searches the web before it answers: {atlas.measured} answers in {atlas.days} days. Found: a page of
          yours came back. Picked: it then used that page. Knew: it named you without one. The shade is where each share
          likely sits.
          {narrowsIn(atlas.found) && ` It narrows ${narrowsIn(atlas.found)}.`}
          {atlas.coverage !== null &&
            ` We've seen about ${Math.round(atlas.coverage * 20) * 5}% of what it searches for these questions.`}
        </InfoTip>
      </header>
      <Meter
        i={0}
        label="Found you"
        why="One of your pages came back from ChatGPT's own searches"
        share={atlas.found}
        change={atlas.lately.found}
      />
      <Meter
        i={1}
        label="Picked you"
        why="Once found, ChatGPT cited your page"
        share={atlas.picked}
        change={atlas.lately.picked}
      />
      <Meter
        i={2}
        label="Knew you"
        why="Named you, though none of your pages came back"
        share={atlas.knew}
        change={atlas.lately.knew}
      />
      {atlas.missed.length > 0 && (
        <>
          <h3 className="mb-1 mt-4 px-1.5 text-[15px] text-muted sm:px-2.5">Didn't find you</h3>
          <Lines
            rows={atlas.missed}
            id={(g) => g.label}
            name={(g) => g.label}
            title={(g) => (g.searches.length > 1 ? `Also: ${g.searches.slice(1).join(', ')}` : undefined)}
            cols={[
              {
                key: 'days',
                w: 58,
                get: (g) => (g.days > 1 ? `${g.days} days` : '1 day'),
                title: (g) => (g.returning ? 'It keeps searching this' : undefined),
              },
            ]}
            first={4}
          />
        </>
      )}
    </section>
  );
}
