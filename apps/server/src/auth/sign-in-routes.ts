import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { whereFrom } from './where';
import { config } from '../config';
import { passkeyLetter, safeLetter } from '../letters/door';
import { sendEmail } from '../lib/email';
import { orElse } from '../lib/fellback';
import { clientIp, HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import {
  acceptInvite,
  claimUnproven,
  createToken,
  createUser,
  DEMO_EMAIL,
  deleteUserSessions,
  findUserByEmail,
  markVerified,
  type User,
} from './accounts';
import { googleToday } from '../google/updates';
import { mayJoin, NOT_YET } from './doors';
import { lockToInbox, notMeToken, signedIn, signOut } from './browsers';
import { checkCode, CODE_MINUTES, peekLink, useLink, type Proven } from './code';
import { currentUser, type AppEnv, type Ctx } from './middleware';
import {
  countPasskeys,
  finishAdding,
  finishSigningIn,
  listPasskeys,
  removePasskey,
  startAdding,
  startSigningIn,
} from './passkeys';
import { askOf, forgetAsk, login, onboard, PAUSED, redirectTo, type How } from './routes';

/**
 * The doors that don't need a password: a code or a button from the inbox, a face or a finger. And who came
 * through them.
 */
export const signInRoutes = new Hono<AppEnv>();

const TRIES = 'Too many tries. Wait a minute, then try again.';
const GONE = 'That code has run out. We can send a new one.';

/** Someone proved an inbox is theirs. Signs them in, makes their account, or lets them choose a new password. */
async function comeIn(c: Ctx, who: Proven, how: How) {
  let user = await findUserByEmail(who.email);
  const isNew = !user;
  if (user?.suspended_at) throw new HttpError(403, PAUSED, 'paused');
  if (user) {
    await claimUnproven(user);
    await markVerified(user.id);
    if (who.purpose === 'reset')
      return { choose: await createToken('reset', CODE_MINUTES * 60_000, { userId: user.id }), email: user.email };
    // An expired or used invite still signs them in, just without joining the team.
    if (who.invite)
      await acceptInvite(who.invite, user).catch(orElse(undefined, '[auth] accepting an invite', user.id));
  } else {
    // The doors may have shut since the code was sent.
    if (!(await mayJoin({ email: who.email, invite: who.invite, proven: true, c })))
      throw new HttpError(403, NOT_YET, 'not_open');
    user = await createUser({ email: who.email, verified: true });
    await onboard(user, who.invite);
  }
  const me = await login(c, user, isNew ? 'new account' : how);
  return { ...me, isNew, next: redirectTo(who.next || '/'), passkeys: await countPasskeys(user.id) };
}

signInRoutes.post('/code', async (c) => {
  if (!limits.login.take(clientIp(c))) throw new HttpError(429, TRIES);
  const body = await readJson<{ code: string }>(c);
  const r = await checkCode(askOf(c), body?.code ?? '');
  if (r.state === 'gone') throw new HttpError(410, GONE, 'gone');
  if (r.state === 'wrong')
    throw new HttpError(400, r.left === 1 ? 'Not that one. One more try.' : 'Not that one. Look again?', 'wrong');
  forgetAsk(c);
  return c.json(await comeIn(c, r.who, 'email code'));
});

/** What a mail's button is for. Asking uses nothing up, so a virus scanner that opens every link does no harm. */
signInRoutes.get('/link', async (c) => {
  const seen = await peekLink(c.req.query('in') || '', askOf(c));
  if (!seen) throw new HttpError(410, 'That link has run out, or was used already.', 'gone');
  return c.json({ email: seen.email, purpose: seen.purpose, here: seen.here });
});

signInRoutes.post('/link', async (c) => {
  if (!limits.login.take(clientIp(c))) throw new HttpError(429, TRIES);
  const body = await readJson<{ in: string }>(c);
  const who = await useLink(body?.in ?? '');
  if (!who) throw new HttpError(410, 'That link has run out, or was used already.', 'gone');
  forgetAsk(c);
  return c.json(await comeIn(c, who, 'email link'));
});

// passkeys
const PK_COOKIE = 'rt_pk';
const holdAsk = (c: Ctx, ask: string) =>
  setCookie(c, PK_COOKIE, ask, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: config.appUrl.startsWith('https://'),
    path: '/api/auth',
    maxAge: 300,
  });
const takeAsk = (c: Ctx): string | undefined => {
  const v = getCookie(c, PK_COOKIE);
  deleteCookie(c, PK_COOKIE, { path: '/api/auth' });
  return v;
};
const asPerson = (c: Ctx): User => {
  const user = currentUser(c);
  if (user.email === DEMO_EMAIL) throw new HttpError(403, 'The demo account is shared, so its sign-in stays as it is.');
  return user;
};

signInRoutes.post('/passkey/start', async (c) => {
  if (!limits.passkeyIp.take(clientIp(c))) throw new HttpError(429, TRIES);
  const { options, ask } = await startSigningIn();
  holdAsk(c, ask);
  return c.json(options);
});

signInRoutes.post('/passkey', async (c) => {
  if (!limits.login.take(clientIp(c))) throw new HttpError(429, TRIES);
  const answer = await readJson<AuthenticationResponseJSON>(c);
  const user = answer ? await finishSigningIn(takeAsk(c), answer) : null;
  if (!user) throw new HttpError(401, "That passkey didn't open an account here. Use your email instead.", 'passkey');
  return c.json(await login(c, user, 'passkey'));
});

signInRoutes.post('/passkeys/start', async (c) => {
  const user = asPerson(c);
  if (!user.email_verified_at)
    throw new HttpError(403, 'Confirm your email first, then this device can open your account.', 'unverified');
  try {
    const { options, ask } = await startAdding(user);
    holdAsk(c, ask);
    return c.json(options);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

signInRoutes.post('/passkeys', async (c) => {
  const user = asPerson(c);
  const where = whereFrom(c);
  const body = await readJson<{ answer: RegistrationResponseJSON; name?: string }>(c);
  const name = (body?.name ?? '').trim() || where.device || 'This device';
  if (!body?.answer) throw new HttpError(400, 'Bad request');
  let made;
  try {
    made = await finishAdding(user, takeAsk(c) ?? '', body.answer, name);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  void notMeToken(user, made.created_at)
    .then((token) => sendEmail(passkeyLetter({ to: user.email, from: where, token, name })))
    .catch(orElse(false, '[auth] telling them about a passkey', user.id));
  return c.json(made, 201);
});

signInRoutes.delete('/passkeys/:id', async (c) => {
  const user = asPerson(c);
  if (!(await removePasskey(user.id, c.req.param('id')))) throw new HttpError(404, 'That passkey is gone already.');
  return c.json({ ok: true });
});

// where someone is signed in
signInRoutes.get('/doors', async (c) => {
  const user = asPerson(c);
  const p = c.get('principal');
  const [browsers, passkeys] = await Promise.all([
    signedIn(user.id, p?.kind === 'user' ? p.token : ''),
    listPasskeys(user.id),
  ]);
  return c.json({ browsers, passkeys });
});

signInRoutes.delete('/doors/:id', async (c) => {
  const user = asPerson(c);
  if (!(await signOut(user.id, c.req.param('id')))) throw new HttpError(404, 'That browser is signed out already.');
  return c.json({ ok: true });
});

/** Every browser but this one. */
signInRoutes.delete('/doors', async (c) => {
  const user = asPerson(c);
  const p = c.get('principal');
  await deleteUserSessions(user.id, p?.kind === 'user' ? p.token : undefined);
  return c.json({ ok: true });
});

/** "It wasn't me", from a letter: everyone out, and only the inbox gets in (browsers.ts). */
signInRoutes.post('/not-me', async (c) => {
  if (!limits.login.take(clientIp(c))) throw new HttpError(429, TRIES);
  const body = await readJson<{ token: string }>(c);
  const done = await lockToInbox(body?.token ?? '');
  if (!done)
    throw new HttpError(
      410,
      'This button was used already, or is more than a week old. Ask for a code, and your account is yours.',
      'gone',
    );
  void sendEmail(safeLetter({ to: done.email })).catch(orElse(false, '[auth] saying it is safe again', done.userId));
  return c.json({ ok: true, email: done.email });
});

/** Beside the sign-in form: what Google Search is doing today. Public facts, the same for everyone. */
signInRoutes.get('/today', async (c) => {
  c.header('Cache-Control', 'public, max-age=600');
  return c.json({ google: await googleToday() });
});
