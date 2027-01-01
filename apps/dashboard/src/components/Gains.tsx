import type { Timeseries } from '../api';
import { columnsOf, type Counted } from '../columns';
import { useApp } from '../context';
import { THAN } from '../dayline';
import { compact } from '../format';
import { chartStart } from '../newsite';
import { todayIn } from '../period';
import { Columns } from './Columns';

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
  name: string;
  height: number;
  hue?: string;
  format?: (n: number) => string;
  first?: number | null;
  onPickDay?: (day: string) => void;
}) {
  const { route, site } = useApp();
  const since = first ? todayIn(site.timezone, new Date(first)) : null;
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
