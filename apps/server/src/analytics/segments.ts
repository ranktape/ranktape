import { db, type Site } from '../db/app';
import { randomId } from '../lib/crypto';
import { BEHAVIOR_FILTERS, SESSION_DIMS, type Filters } from '../api/stats';

export interface Segment {
  id: string;
  site_id: string;
  name: string;
  filters: Filters;
  created_at: number;
}

function cleanFilters(raw: unknown): Filters {
  const out: Filters = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of [...SESSION_DIMS, ...BEHAVIOR_FILTERS]) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.length <= 300) out[k] = v;
  }
  return out;
}

export async function listSegments(siteId: string): Promise<Segment[]> {
  return (
    await db.all<Segment & { filters: string }>('SELECT * FROM segments WHERE site_id = ? ORDER BY created_at', siteId)
  ).map((r) => ({ ...r, filters: JSON.parse(r.filters as unknown as string) }));
}

export async function saveSegment(
  site: Site,
  input: { name?: string; filters?: unknown },
  by: string | null = null,
): Promise<Segment> {
  const filters = cleanFilters(input.filters);
  if (!Object.keys(filters).length) throw new Error('A segment needs at least one filter.');
  const id = randomId(10);
  await db.run(
    'INSERT INTO segments (id, site_id, name, filters, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    String(input.name || Object.values(filters).join(' · ')).slice(0, 80),
    JSON.stringify(filters),
    by,
    Date.now(),
  );
  return (await listSegments(site.id)).find((s) => s.id === id)!;
}

export async function deleteSegment(siteId: string, id: string): Promise<void> {
  await db.run('DELETE FROM segments WHERE site_id = ? AND id = ?', siteId, id);
}
