import { createHash } from 'node:crypto';
import { db } from '../db/app';

export interface Pin {
  id: string;
  integrity: string;
  at: number;
}

const ID_RE = /^[0-9a-f]{16}$/;

export function pinOf(body: string): { id: string; integrity: string } {
  return {
    id: createHash('sha256').update(body).digest('hex').slice(0, 16),
    integrity: `sha384-${createHash('sha384').update(body).digest('base64')}`,
  };
}

export function pinnedTag(origin: string, pin: { id: string; integrity: string }, domain: string): string {
  return `<script defer src="${origin}/js/omh-${pin.id}.js" integrity="${pin.integrity}" crossorigin="anonymous" data-site="${domain}"></script>`;
}

const bodies = new Map<string, string>();
const missing = new Map<string, number>();
const MISSING_MS = 5 * 60_000;
let current: (Pin & { body: string }) | null = null;

function remember(id: string, body: string): void {
  bodies.delete(id);
  bodies.set(id, body);
  if (bodies.size > 40) bodies.delete(bodies.keys().next().value!);
}

export async function keepBuild(body: string, now = Date.now()): Promise<Pin> {
  const p = pinOf(body);
  remember(p.id, body);
  missing.delete(p.id);
  await db.run(
    'INSERT INTO tracker_builds (id, integrity, body, at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
    p.id,
    p.integrity,
    body,
    now,
  );
  const r = await db.get<{ at: number }>('SELECT at FROM tracker_builds WHERE id = ?', p.id);
  current = { ...p, at: Number(r?.at ?? now), body };
  return { id: current.id, integrity: current.integrity, at: current.at };
}

export const currentPin = (): Pin | null =>
  current ? { id: current.id, integrity: current.integrity, at: current.at } : null;

export async function pinnedBody(id: string, now = Date.now()): Promise<string | null> {
  if (!ID_RE.test(id)) return null;
  const had = bodies.get(id);
  if (had !== undefined) return had;
  const gone = missing.get(id);
  if (gone !== undefined && now - gone < MISSING_MS) return null;
  const r = await db.get<{ body: string }>('SELECT body FROM tracker_builds WHERE id = ?', id);
  if (!r) {
    if (missing.size > 1000) missing.clear();
    missing.set(id, now);
    return null;
  }
  remember(id, r.body);
  return r.body;
}

export async function pins(limit = 20): Promise<Pin[]> {
  const rows = await db.all<{ id: string; integrity: string; at: number }>(
    'SELECT id, integrity, at FROM tracker_builds ORDER BY at DESC LIMIT ?',
    limit,
  );
  return rows.map((r) => ({ id: r.id, integrity: r.integrity, at: Number(r.at) }));
}

export function forgetPins(): void {
  bodies.clear();
  missing.clear();
  current = null;
}
