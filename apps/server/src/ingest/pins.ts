import { createHash } from 'node:crypto';
import { db } from '../db/app';

/**
 * Pinned trackers: every build of rt.js gets its own address, named by its content, and a published
 * fingerprint, so a site can load exactly that file with `integrity` and the browser refuses any other
 * (Subresource Integrity, https://www.w3.org/TR/SRI/). The plain /js/rt.js stays the newest build; a pinned
 * one never changes, so it is kept in Postgres and every server can serve it after later deploys.
 */

export interface Pin {
  /** the first 16 hex of the build's sha256: its address is /js/rt-<id>.js */
  id: string;
  /** what goes in the tag's integrity attribute */
  integrity: string;
  /** when this build was first served */
  at: number;
}

const ID_RE = /^[0-9a-f]{16}$/;

/** A build's name and fingerprint, from its bytes alone. */
export function pinOf(body: string): { id: string; integrity: string } {
  return {
    id: createHash('sha256').update(body).digest('hex').slice(0, 16),
    integrity: `sha384-${createHash('sha384').update(body).digest('base64')}`,
  };
}

/** The tag that loads exactly this build: the browser refuses it if one byte differs. */
export function pinnedTag(origin: string, pin: { id: string; integrity: string }, domain: string): string {
  return `<script defer src="${origin}/js/rt-${pin.id}.js" integrity="${pin.integrity}" crossorigin="anonymous" data-site="${domain}"></script>`;
}

/** Builds read lately, by id (a page load asks for one file, so a few dozen cover every version still in use). */
const bodies = new Map<string, string>();
/**
 * Ids asked for that we don't have, for a few minutes: a stranger guessing names can't make every guess a
 * lookup.
 */
const missing = new Map<string, number>();
const MISSING_MS = 5 * 60_000;
let current: (Pin & { body: string }) | null = null;

function remember(id: string, body: string): void {
  bodies.delete(id);
  bodies.set(id, body);
  if (bodies.size > 40) bodies.delete(bodies.keys().next().value!);
}

/**
 * The build this server serves as /js/rt.js, written down once so its address keeps working after later
 * deploys.
 */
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

/** The newest build, once this server has written it down. */
export const currentPin = (): Pin | null =>
  current ? { id: current.id, integrity: current.integrity, at: current.at } : null;

/** A pinned build's exact bytes, or null for a name we never served. */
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

/** The published fingerprints, newest first. */
export async function pins(limit = 20): Promise<Pin[]> {
  const rows = await db.all<{ id: string; integrity: string; at: number }>(
    'SELECT id, integrity, at FROM tracker_builds ORDER BY at DESC LIMIT ?',
    limit,
  );
  return rows.map((r) => ({ id: r.id, integrity: r.integrity, at: Number(r.at) }));
}

/** For tests: forget what this server read. */
export function forgetPins(): void {
  bodies.clear();
  missing.clear();
  current = null;
}
