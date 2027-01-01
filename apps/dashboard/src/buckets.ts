export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function bucketLabel(b: string, interval: 'hour' | 'day', long = false): string {
  if (!b) return '';
  const [date, time] = b.split(' ');
  const [, m, d] = date!.split('-').map(Number);
  const day = `${MONTHS[(m ?? 1) - 1]} ${d}`;
  if (interval === 'hour') return long ? `${day}, ${time}` : time!;
  return day;
}

export function bucketKeyFor(ts: number, interval: 'hour' | 'day', tz: string): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ts));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '00';
  const day = `${g('year')}-${g('month')}-${g('day')}`;
  return interval === 'hour' ? `${day} ${g('hour')}:00` : day;
}
