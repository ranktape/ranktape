import type { Timeseries } from '../api';
import { columnsOf, type Counted } from '../columns';
import { useApp } from '../context';
import { THAN } from '../dayline';
import { compact } from '../format';
import { chartStart } from '../newsite';
import { todayIn } from '../period';
import { Columns } from './Columns';

/**
 * Then and now of anything that is counted by the day, as the dashboard draws it (Columns.tsx): green was
 * gained, an empty red outline was lost.
 */
export function Gains({
  data,
  what,
  name,
  height,
  hue,
  format = compact,
  first,
  onPickDay,
}: {
  data: Timeseries & { spikes?: Array<{ bucket: string; source: string; extra: number }> };
  what: Counted;
  /** what is counted, for a screen reader */
  name: string;
  height: number;
  hue?: string;
  format?: (n: number) => string;
  /** the site's first visit: days before it are not days with nobody */
  first?: number | null;
  onPickDay?: (day: string) => void;
}) {
  const { route, site } = useApp();
  const since = first ? todayIn(site.timezone, new Date(first)) : null;
  // A new site starts at its first day, not at weeks of nothing from before anybody counted.
  const from =
    data.interval === 'day'
      ? chartStart(
          data.points.map((p) => p.bucket),
          first,
          site.timezone,
        )
      : 0;
  const { each, columns } = columnsOf(data.points.slice(from), data.previous?.slice(from), data.interval, what, {
    since,
    today: todayIn(site.timezone),
  });
  return (
    <Columns
      columns={columns}
      each={each}
      hue={hue}
      height={height}
      format={format}
      name={name}
      than={THAN[route.period]}
      marks={what === 'visitors' ? new Map((data.spikes ?? []).map((s) => [s.bucket, s])) : undefined}
      onPick={each === 'day' ? onPickDay : undefined}
    />
  );
}
