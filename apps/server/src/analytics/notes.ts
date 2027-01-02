import { db, type Site } from '../db/app';
import { randomId } from '../lib/crypto';

export interface Note {
  id: string;
  site_id: string;
  ts: number;
  text: string;
  /** note (by a person) · link (a tracked link was created) · auto (detected by RankTape) */
  kind: 'note' | 'link' | 'auto';
  ref: string | null;
  created_by: string | null;
  created_at: number;
}

export async function listNotes(siteId: string, from: number, to: number): Promise<Note[]> {
  return await db.all<Note>(
    'SELECT * FROM notes WHERE site_id = ? AND ts >= ? AND ts < ? ORDER BY ts',
    siteId,
    from,
    to,
  );
}

export async function addNote(
  site: Site,
  input: { text: string; ts?: number; kind?: Note['kind']; ref?: string },
  by: string | null = null,
): Promise<Note> {
  const text = String(input.text || '')
    .trim()
    .slice(0, 280);
  if (!text) throw new Error('Write something for the note');
  const id = randomId(10);
  const ts = Number.isFinite(input.ts) ? Number(input.ts) : Date.now();
  await db.run(
    'INSERT INTO notes (id, site_id, ts, text, kind, ref, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    site.id,
    ts,
    text,
    input.kind ?? 'note',
    input.ref ?? null,
    by,
    Date.now(),
  );
  return (await db.get<Note>('SELECT * FROM notes WHERE id = ?', id))!;
}

export async function updateNote(siteId: string, id: string, input: { text?: string; ts?: number }): Promise<Note> {
  const n = await db.get<Note>('SELECT * FROM notes WHERE site_id = ? AND id = ?', siteId, id);
  if (!n) throw new Error('Note not found');
  await db.run(
    'UPDATE notes SET text = ?, ts = ? WHERE id = ?',
    (input.text ?? n.text).trim().slice(0, 280) || n.text,
    input.ts ?? n.ts,
    id,
  );
  return (await db.get<Note>('SELECT * FROM notes WHERE id = ?', id))!;
}

export async function deleteNote(siteId: string, id: string): Promise<void> {
  await db.run('DELETE FROM notes WHERE site_id = ? AND id = ?', siteId, id);
}
