/** Who is on the live globe, sorted into the card's rows, and what happens when one of them is pressed. */

export type By = 'source' | 'country' | 'page' | 'device';
/** One thing kept on the globe: only the people it is true of stay. */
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

/**
 * What a person is in one row. Nobody is left out: with no source they came straight to the site, an unknown
 * country says so.
 */
export function valueOf(v: Person, by: By): string {
  if (by === 'source') return v.source || 'Direct';
  if (by === 'country') return v.country || '??';
  if (by === 'page') return v.path;
  return v.device;
}

export const isKept = (v: Person, kept: Kept | null): boolean => !kept || valueOf(v, kept.by) === kept.value;

/**
 * One row of the card, counted from the people themselves, so a number is always the length of the list it
 * opens.
 */
export function rowOf(people: Person[], by: By): Array<{ value: string; n: number }> {
  const m = new Map<string, number>();
  for (const v of people) m.set(valueOf(v, by), (m.get(valueOf(v, by)) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
}
