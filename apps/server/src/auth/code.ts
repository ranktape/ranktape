import { randomInt } from 'node:crypto';
import { db } from '../db/app';
import { randomToken, safeEqual, sha256Hex } from '../lib/crypto';

/**
 * One mail, two ways in: six numbers to type where you are, and a button for people who read the mail on the
 * same computer. Whichever comes first uses up both.
 *
 * The numbers only work in the browser that asked for them: it holds a secret of its own (the "ask", in a
 * cookie no script can read), and the numbers are kept only as a fingerprint made with that secret. So a copy
 * of our database opens nothing, and nobody can guess numbers from another computer. Five wrong tries end a
 * code.
 *
 * The button never signs anyone in by being opened. Virus scanners in company inboxes open every link before
 * the person does, and a link that works by being opened is used up by them. The page it opens asks, and then
 * it is used.
 */

export type Purpose = 'sign_in' | 'reset';
export interface AskData {
  purpose: Purpose;
  invite?: string;
  next?: string;
}
export const CODE_MINUTES = 15;
const CODE_TRIES = 5;

const codePrint = (ask: string, code: string): string => sha256Hex(`${ask}:${code}`);
const parse = (data: string | null): AskData => ({
  purpose: 'sign_in',
  ...(data ? (JSON.parse(data) as Partial<AskData>) : {}),
});

/**
 * `ask`: the browser's secret from an earlier press. Asking again for the same address keeps it, so an older
 * mail's numbers still work.
 */
export async function askCode(
  o: { email: string; ask?: string } & AskData,
): Promise<{ ask: string; code: string; link: string }> {
  const now = Date.now();
  const same = o.ask
    ? await db.get<{ n: number }>(
        "SELECT count(*) AS n FROM auth_tokens WHERE ask_hash = ? AND kind = 'magic' AND email = ? AND used_at IS NULL AND expires_at > ?",
        sha256Hex(o.ask),
        o.email,
        now,
      )
    : null;
  const ask = o.ask && Number(same?.n) > 0 ? o.ask : randomToken(24);
  const link = randomToken(32);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const data: AskData = { purpose: o.purpose, invite: o.invite, next: o.next };
  await db.run(
    "INSERT INTO auth_tokens (token_hash, kind, user_id, email, data, created_at, expires_at, ask_hash, code_hash) VALUES (?, 'magic', NULL, ?, ?, ?, ?, ?, ?)",
    sha256Hex(link),
    o.email,
    JSON.stringify(data),
    now,
    now + CODE_MINUTES * 60_000,
    sha256Hex(ask),
    codePrint(ask, code),
  );
  return { ask, code, link };
}

/** Who this browser asked a code for, and when it last did. */
export async function askedFor(ask: string | undefined): Promise<{ email: string; at: number } | null> {
  if (!ask) return null;
  const r = await db.get<{ email: string; created_at: number }>(
    "SELECT email, created_at FROM auth_tokens WHERE ask_hash = ? AND kind = 'magic' AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
    sha256Hex(ask),
    Date.now(),
  );
  return r ? { email: r.email, at: Number(r.created_at) } : null;
}

export interface Proven extends AskData {
  email: string;
}
/** `gone`: asked too long ago, used already, tried too often, or asked in another browser. */
export type Checked = { state: 'right'; who: Proven } | { state: 'wrong'; left: number } | { state: 'gone' };

/** All the codes one browser asked for end together. True for the one caller that got there first. */
async function useUp(tokenHash: string, askHash: string | null): Promise<boolean> {
  const now = Date.now();
  const mine = await db.run(
    'UPDATE auth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
    now,
    tokenHash,
  );
  if (mine.changes !== 1) return false;
  if (askHash) await db.run('UPDATE auth_tokens SET used_at = ? WHERE ask_hash = ? AND used_at IS NULL', now, askHash);
  return true;
}

export async function checkCode(ask: string | undefined, typed: string): Promise<Checked> {
  const code = String(typed ?? '').replace(/\D/g, '');
  if (!ask) return { state: 'gone' };
  // The try is counted in the same step that reads the code, so a hundred at once are still five.
  const rows = await db.all<{
    token_hash: string;
    code_hash: string;
    email: string;
    data: string | null;
    tries: number;
  }>(
    "UPDATE auth_tokens SET tries = tries + 1 WHERE ask_hash = ? AND kind = 'magic' AND used_at IS NULL AND expires_at > ? AND tries < ? RETURNING token_hash, code_hash, email, data, tries",
    sha256Hex(ask),
    Date.now(),
    CODE_TRIES,
  );
  if (!rows.length) return { state: 'gone' };
  const hit = code.length === 6 ? rows.find((r) => safeEqual(r.code_hash, codePrint(ask, code))) : undefined;
  if (!hit) {
    const left = Math.max(...rows.map((r) => CODE_TRIES - Number(r.tries)));
    return left > 0 ? { state: 'wrong', left } : { state: 'gone' };
  }
  if (!(await useUp(hit.token_hash, sha256Hex(ask)))) return { state: 'gone' };
  return { state: 'right', who: { email: hit.email, ...parse(hit.data) } };
}

interface LinkRow {
  token_hash: string;
  email: string;
  data: string | null;
  ask_hash: string | null;
}
const linkRow = (link: string) =>
  db.get<LinkRow>(
    "SELECT token_hash, email, data, ask_hash FROM auth_tokens WHERE token_hash = ? AND kind = 'magic' AND used_at IS NULL AND expires_at > ?",
    sha256Hex(link || ''),
    Date.now(),
  );

/**
 * What a mail's button is for, without using it. `here`: this is the browser that asked, so there is nothing
 * to ask again.
 */
export async function peekLink(link: string, ask: string | undefined): Promise<(Proven & { here: boolean }) | null> {
  const r = await linkRow(link);
  if (!r) return null;
  return {
    email: r.email,
    ...parse(r.data),
    here: Boolean(ask && r.ask_hash && safeEqual(r.ask_hash, sha256Hex(ask))),
  };
}

export async function useLink(link: string): Promise<Proven | null> {
  const r = await linkRow(link);
  if (!r || !(await useUp(r.token_hash, r.ask_hash))) return null;
  return { email: r.email, ...parse(r.data) };
}
