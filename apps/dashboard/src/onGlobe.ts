export type By = 'source' | 'country' | 'page' | 'device';
export interface Kept {
  by: By;
  value: string;
}
interface Person {
  source: string;
  country: string;
  path: string;
  device: string;
}

export function valueOf(v: Person, by: By): string {
  if (by === 'source') return v.source || 'Direct';
  if (by === 'country') return v.country || '??';
  if (by === 'page') return v.path;
  return v.device;
}

export const isKept = (v: Person, kept: Kept | null): boolean => !kept || valueOf(v, kept.by) === kept.value;

export function rowOf(people: Person[], by: By): Array<{ value: string; n: number }> {
  const m = new Map<string, number>();
  for (const v of people) m.set(valueOf(v, by), (m.get(valueOf(v, by)) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
}
