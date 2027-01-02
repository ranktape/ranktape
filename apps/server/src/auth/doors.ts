import type { Context } from 'hono';
import { config } from '../config';
import { db } from '../db/app';
import { normalizeEmail, peekInvite } from './accounts';

/**
 * Who may open an account here: the first person, who then owns the server, and after that whoever holds an invite to
 * their own email. `SIGNUP_OPEN=1` opens it to everybody.
 */

/** An owner never goes away again, so after the first yes the database isn't asked any more. */
let started = false;

export async function hasOwner(): Promise<boolean> {
  started ||= Boolean(await db.get('SELECT 1 AS x FROM users LIMIT 1'));
  return started;
}

export const doorsOpen = async (): Promise<boolean> => config.signupOpen || !(await hasOwner());

/** An invite opens the door only for the email it was sent to. */
export async function mayJoin(asking: {
  email: string;
  proven: boolean;
  invite?: string | null;
  c?: Context;
}): Promise<boolean> {
  if (await doorsOpen()) return true;
  if (!asking.invite) return false;
  const invite = await peekInvite(asking.invite);
  return Boolean(
    invite &&
      !invite.accepted_at &&
      invite.expires_at > Date.now() &&
      normalizeEmail(invite.email) === normalizeEmail(asking.email),
  );
}

export const NOT_YET = 'This server already has its owner. Ask them to invite you, or to set SIGNUP_OPEN=1.';
