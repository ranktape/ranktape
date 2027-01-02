import { pool } from '@ranktape/engine';
import { db } from '../db/app';
import { randomId } from '../lib/crypto';
import { isPushService, sendPush, unb64u, type PushSender } from './webpush';

/**
 * The phones and computers a person switched notifications on for. A device belongs to one sign-in: when that
 * sign-in ends, however it ends (signing out there, "sign out everywhere", the account paused or erased),
 * nothing more is sent to it. So a lost or lent device stops hearing about a business the moment its sign-in
 * is ended.
 */

export interface Device {
  id: string;
  user_id: string;
  /** the sign-in it was switched on from */
  session: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  created_at: number;
  last_ok_at: number | null;
  fails: number;
}

const MOST_PER_PERSON = 10;
/** A device that could not be reached this many times in a row is forgotten. */
const GIVE_UP_AFTER = 8;

/** Plain words for the device, worked out from what the browser calls itself. Never shown to anyone else. */
export function deviceLabel(ua: string): string {
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /CrOS/.test(ua)
              ? 'Chromebook'
              : /Linux/.test(ua)
                ? 'Linux'
                : '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : '';
  return [browser, os].filter(Boolean).join(' on ') || 'A browser';
}

/** What a browser sends when notifications are switched on. Checked before anything is kept. */
export function readSubscription(input: unknown): { endpoint: string; p256dh: string; auth: string } | null {
  const o = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (!isPushService(o.endpoint) || typeof o.keys?.p256dh !== 'string' || typeof o.keys.auth !== 'string') return null;
  const key = unb64u(o.keys.p256dh);
  const auth = unb64u(o.keys.auth);
  if (key.length !== 65 || key[0] !== 4 || auth.length !== 16) return null;
  return { endpoint: o.endpoint, p256dh: o.keys.p256dh, auth: o.keys.auth };
}

/** Switch notifications on for this browser, or keep them on. The same browser sent twice stays one device. */
export async function saveDevice(
  userId: string,
  session: string,
  sub: { endpoint: string; p256dh: string; auth: string },
  label: string,
  now = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO push_devices (id, user_id, session, endpoint, p256dh, auth, label, created_at, fails) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session = excluded.session, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, fails = 0`,
    randomId(14),
    userId,
    session,
    sub.endpoint,
    sub.p256dh,
    sub.auth,
    label.slice(0, 60),
    now,
  );
  // Tidy up in the same trip: devices whose sign-in has ended can never be reached again, and nobody has
  // dozens of phones, so the oldest make room.
  await db.run(
    `DELETE FROM push_devices WHERE user_id = ? AND (
       session NOT IN (SELECT id_hash FROM auth_sessions WHERE user_id = ? AND expires_at > ?)
       OR id NOT IN (SELECT id FROM push_devices WHERE user_id = ? ORDER BY created_at DESC, id LIMIT ?)
     )`,
    userId,
    userId,
    now,
    userId,
    MOST_PER_PERSON,
  );
}

/** A person's devices that can still be reached: their sign-in is alive. Never the addresses or keys. */
export async function listDevices(
  userId: string,
  now = Date.now(),
): Promise<Array<{ id: string; label: string; created_at: number; last_ok_at: number | null }>> {
  return await db.all(
    'SELECT d.id, d.label, d.created_at, d.last_ok_at FROM push_devices d JOIN auth_sessions s ON s.id_hash = d.session AND s.user_id = d.user_id WHERE d.user_id = ? AND s.expires_at > ? ORDER BY d.created_at DESC',
    userId,
    now,
  );
}

export async function removeDevice(userId: string, endpoint: string): Promise<boolean> {
  return (await db.run('DELETE FROM push_devices WHERE user_id = ? AND endpoint = ?', userId, endpoint)).changes > 0;
}

/** Signing out of a browser switches its notifications off. */
export async function removeSessionDevices(session: string): Promise<void> {
  await db.run('DELETE FROM push_devices WHERE session = ?', session);
}

export async function deviceFor(userId: string, endpoint: string, now = Date.now()): Promise<Device | null> {
  return await db.get<Device>(
    'SELECT d.* FROM push_devices d JOIN auth_sessions s ON s.id_hash = d.session AND s.user_id = d.user_id WHERE d.user_id = ? AND d.endpoint = ? AND s.expires_at > ?',
    userId,
    endpoint,
    now,
  );
}

export interface Note {
  title: string;
  body: string;
  url: string;
  /** a newer notification with the same tag takes the place of the older one on the device */
  tag?: string;
  urgent?: boolean;
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * The message as browsers read it. This is the standard "declarative" shape: Safari shows it by itself, and
 * our own small worker shows the same thing in Chrome, Edge and Firefox. A few lines, never the whole report.
 */
export function notePayload(n: Note): string {
  const lines = n.body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((l) => oneLine(l, 140));
  return JSON.stringify({
    web_push: 8030,
    notification: {
      title: oneLine(n.title, 110) || 'RankTape',
      body: lines.join('\n').slice(0, 420),
      navigate: n.url,
      lang: 'en',
      dir: 'ltr',
      ...(n.tag ? { tag: n.tag.slice(0, 60) } : {}),
    },
  });
}

/** Sends to each device, and keeps the list honest: reached, not reached this time, or gone for good. */
export async function sendToDevices(
  devices: Device[],
  n: Note,
  sender?: PushSender,
  now = Date.now(),
): Promise<number> {
  if (!devices.length) return 0;
  const payload = notePayload(n);
  const results = await pool(devices, 4, async (d) => {
    const r = await sendPush(d, payload, { urgent: n.urgent }, sender, now);
    try {
      if (r === 'ok') await db.run('UPDATE push_devices SET last_ok_at = ?, fails = 0 WHERE id = ?', now, d.id);
      else if (r === 'gone' || d.fails + 1 >= GIVE_UP_AFTER)
        await db.run('DELETE FROM push_devices WHERE id = ?', d.id);
      else await db.run('UPDATE push_devices SET fails = fails + 1 WHERE id = ?', d.id);
    } catch (e) {
      console.error('[push] could not note a delivery', (e as Error).message);
    }
    return r;
  });
  return results.filter((r) => r === 'ok').length;
}

/**
 * Tells people of one workspace, by their email addresses, on every device where they switched notifications
 * on and are still signed in. Someone who has left the workspace is not told. Returns how many devices were
 * reached.
 */
export async function notifyPeople(
  teamId: string | null | undefined,
  emails: string[],
  n: Note,
  sender?: PushSender,
  now = Date.now(),
): Promise<number> {
  const who = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  if (!teamId || !who.length) return 0;
  const devices = await db.all<Device>(
    `SELECT d.* FROM push_devices d
     JOIN users u ON u.id = d.user_id
     JOIN memberships m ON m.user_id = d.user_id AND m.team_id = ?
     JOIN auth_sessions s ON s.id_hash = d.session AND s.user_id = d.user_id
     WHERE s.expires_at > ? AND u.suspended_at IS NULL AND lower(u.email) IN (${who.map(() => '?').join(', ')})`,
    teamId,
    now,
    ...who,
  );
  return sendToDevices(devices, n, sender, now);
}
