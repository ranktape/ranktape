import { Hono } from 'hono';
import { cliCommand } from '../lib/cli';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from '../config';
import { canEmail, sendEmail } from '../lib/email';
import {
  googleAuthUrl,
  googleEnabled,
  googleExchange,
  googleUser,
  pkcePair,
  type GoogleTokens,
  serviceAccountEmail,
} from '../lib/google';
import { composioOn } from '../connect/composio';
import { isOwner } from '../ops/keys';
import { clientIp, HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import {
  acceptInvite,
  checkPassword,
  claimUnproven,
  consumeToken,
  createSession,
  createTeam,
  createToken,
  createUser,
  deleteSession,
  deleteUserSessions,
  findUserByEmail,
  findUserByGoogle,
  getTeam,
  getUser,
  linkGoogle,
  markVerified,
  normalizeEmail,
  passwordRefused,
  peekInvite,
  setPassword,
  teamsForUser,
  updateUser,
  validEmail,
  type User,
  DEMO_EMAIL,
} from './accounts';
import { doorsOpen, hasOwner, mayJoin, NOT_YET } from './doors';
import { currentUser, provePerson, SESSION_COOKIE, type AppEnv, type Ctx } from './middleware';
import { deleteAccount, EraseBlocked } from './erase';
import { removeSessionDevices } from '../push/devices';
import { sha256Hex } from '../lib/crypto';
import { whereFrom } from './where';
import { orElse } from '../lib/fellback';
import { askCode, peekLink, type Purpose } from './code';
import { meetBrowser, nameOf, notMeToken, printOf } from './browsers';
import { notYetLetter, codeLetter, newBrowserLetter, passwordLetter } from '../letters/door';

const HOUR = 3_600_000;

function setSessionCookie(c: Ctx, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: config.appUrl.startsWith('https://'),
    path: '/',
    maxAge: 30 * 86_400,
  });
}

async function publicFeatures() {
  return {
    google: googleEnabled(),
    /** Google is still checking this app: the buttons that lead there say so first */
    googleChecking: googleEnabled() && !config.google.checked,
    /** Google Search can be connected on this server, by sign-in or by adding its address */
    googleSearch: googleEnabled() || Boolean(serviceAccountEmail()) || composioOn(),
    /** this server can send email (without it, asking people to confirm theirs leads nowhere) */
    email: canEmail(),
    /** an address of ours people can write to, when there is one */
    contact: config.contactEmail || null,
    demo: config.demoLogin,
    signup: await doorsOpen(),
    first: !(await hasOwner()),
    appUrl: config.appUrl,
    local: /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(config.appUrl),
    cli: cliCommand(),
  };
}

/** What the dashboard needs to know about the logged-in person. */
async function meResponse(user: User) {
  // Whether an account is paused isn't said here (a paused account can't be signed in anyway).
  const { suspended_at: _paused, ...shown } = user;
  return {
    user: shown,
    teams: (await teamsForUser(user.id)).map(({ id, name, role }) => ({ id, name, role })),
    features: await publicFeatures(),
    owner: isOwner(user.email),
  };
}

/** How someone got in: some ways are worth a mail when the browser is new. */
export type How =
  | 'password'
  | 'email code'
  | 'email link'
  | 'google'
  | 'passkey'
  | 'new password'
  | 'new account'
  | 'demo';

export const PAUSED = 'This account is paused. Ask whoever runs this server.';

/** Ways in that don't pass through the person's inbox: a stranger using one would leave no other trace there. */
const WORTH_A_LETTER: readonly How[] = ['password', 'google', 'passkey'];

export async function login(c: Ctx, user: User, how: How) {
  if (user.suspended_at) throw new HttpError(403, PAUSED, 'paused');
  const where = whereFrom(c);
  // The demo's one account is everybody's: its browsers aren't told apart.
  const browser = user.email === DEMO_EMAIL ? undefined : nameOf(c);
  const token = await createSession(
    user.id,
    where.ip,
    c.req.header('user-agent') || '',
    where,
    browser && printOf(browser),
  );
  setSessionCookie(c, token);
  // A brand-new account's first sign-in is its sign-up, already written down.
  if (browser) {
    const met = await meetBrowser(c, browser, user.id).catch(
      orElse({ first: true, known: true }, '[auth] is this browser known', user.id),
    );
    // After the answer: signing in never waits for a letter.
    if (!met.first && !met.known && WORTH_A_LETTER.includes(how) && user.email_verified_at)
      void notMeToken(user)
        .then((token) => sendEmail(newBrowserLetter({ to: user.email, from: where, token })))
        .catch(orElse(false, '[auth] telling them about a new browser', user.id));
  }
  return meResponse((await getUser(user.id))!);
}

async function sendVerification(user: User) {
  if (user.email_verified_at) return;
  const token = await createToken('verify', 7 * 24 * HOUR, { userId: user.id, email: user.email });
  await sendEmail({
    to: user.email,
    subject: 'Confirm your email',
    text: 'Then your reports and alerts can reach you.',
    action: { label: 'Confirm my email', url: `${config.appUrl}/api/auth/verify?token=${token}` },
    note: "Didn't sign up? Ignore this, and nothing happens.",
  });
}

export async function onboard(user: User, invite?: string): Promise<void> {
  if (invite) {
    await acceptInvite(invite, user);
    return;
  }
  await createTeam(user.name ? `${user.name.split(' ')[0]}'s workspace` : 'My workspace', user.id);
}

export function redirectTo(path: string): string {
  return path.startsWith('/') && !path.startsWith('//') ? `${config.appUrl}${path}` : `${config.appUrl}/`;
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/me', async (c) => {
  const p = c.get('principal');
  if (!p || p.kind !== 'user') return c.json({ user: null, features: await publicFeatures() });
  return c.json(await meResponse(p.user));
});

authRoutes.post('/signup', async (c) => {
  const ip = clientIp(c);
  if (!limits.signup.take(ip)) throw new HttpError(429, 'Too many sign-ups from your network. Try again in a while.');
  const body = await readJson<{ email: string; password: string; name?: string; invite?: string }>(c);
  if (!body) throw new HttpError(400, 'Bad request');
  if (!(await mayJoin({ email: String(body.email ?? ''), invite: body.invite, proven: false, c })))
    throw new HttpError(403, NOT_YET, 'not_open');
  if (body.invite) {
    const inv = await peekInvite(body.invite);
    if (!inv || normalizeEmail(inv.email) !== normalizeEmail(body.email))
      throw new HttpError(400, 'Use the email address the invite was sent to.');
  }
  let user: User;
  try {
    user = await createUser({
      email: body.email,
      password: body.password,
      name: body.name,
      verified: Boolean(body.invite),
    });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  await onboard(user, body.invite);
  // After the answer: the new owner shouldn't wait for an email to be written.
  void getUser(user.id)
    .then((u) => u && sendVerification(u))
    .catch((e) => console.error('[auth] confirm email', (e as Error).message));
  return c.json(await login(c, user, 'new account'), 201);
});

authRoutes.post('/login', async (c) => {
  const body = await readJson<{ email: string; password: string; invite?: string }>(c);
  if (!body) throw new HttpError(400, 'Bad request');
  const ip = clientIp(c);
  const email = normalizeEmail(body.email);
  if (!limits.login.take(ip) || !limits.loginEmail.take(email)) {
    throw new HttpError(
      429,
      canEmail()
        ? 'Too many attempts. Wait a minute and try again, or get a code by email instead.'
        : 'Too many attempts. Wait a minute and try again.',
    );
  }
  const user = await checkPassword(email, body.password);
  if (!user) {
    throw new HttpError(401, 'Wrong email or password.', 'bad_credentials');
  }
  if (body.invite) {
    try {
      await acceptInvite(body.invite, user);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }
  return c.json(await login(c, user, 'password'));
});

authRoutes.post('/logout', async (c) => {
  const p = c.get('principal');
  if (p?.kind === 'user') {
    // Signing out of a browser switches its notifications off.
    await removeSessionDevices(sha256Hex(p.token)).catch(
      orElse(undefined, '[auth] switching notifications off at sign-out', p.user.id),
    );
    await deleteSession(p.token);
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

authRoutes.patch('/me', async (c) => {
  const user = currentUser(c);
  const body = await readJson<{ name?: string; pro?: unknown; proOnPhone?: unknown; toured?: unknown }>(c);
  // The demo is one account for everybody who looks at it: what one of them chooses stays in their own
  // browser.
  const own = user.email !== DEMO_EMAIL;
  const patch = {
    ...(typeof body?.name === 'string' ? { name: body.name } : {}),
    ...(own && typeof body?.pro === 'boolean' ? { pro: body.pro } : {}),
    ...(own && typeof body?.proOnPhone === 'boolean' ? { proOnPhone: body.proOnPhone } : {}),
    ...(own && body?.toured === true ? { toured: true as const } : {}),
  };
  return c.json(await meResponse(await updateUser(user.id, patch)));
});

/** After the answer: "your password was changed", with the way to undo it. */
function tellPassword(c: Ctx, user: User, first: boolean): void {
  if (!user.email_verified_at || !canEmail()) return;
  const from = whereFrom(c);
  void notMeToken(user)
    .then((token) => sendEmail(passwordLetter({ to: user.email, from, token, first })))
    .catch(orElse(false, '[auth] telling them about a password', user.id));
}

/** Change password while logged in (current password needed if one is set). Logs out other devices. */
authRoutes.post('/password', async (c) => {
  const user = currentUser(c);
  const body = await readJson<{ current?: string; password: string }>(c);
  if (!body) throw new HttpError(400, 'Bad request');
  if (user.has_password && !(await checkPassword(user.email, body.current || '')))
    throw new HttpError(400, 'Your current password is not right.');
  try {
    await setPassword(user.id, body.password);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  const p = c.get('principal');
  await deleteUserSessions(user.id, p?.kind === 'user' ? p.token : undefined);
  tellPassword(c, user, !user.has_password);
  return c.json({ ok: true });
});

// a code by email (sign in, sign up, or choose a new password; auth/code.ts)
const ASK_COOKIE = 'rt_ask';
export const askOf = (c: Ctx): string | undefined => getCookie(c, ASK_COOKIE);
export const forgetAsk = (c: Ctx): void => void deleteCookie(c, ASK_COOKIE, { path: '/api/auth' });

/** Writes the mail. The answer is the same for every address, so nobody can learn here who has an account. */
async function sendCode(c: Ctx, o: { email: string; purpose: Purpose; invite?: string; next?: string }): Promise<void> {
  const email = normalizeEmail(o.email);
  if (!validEmail(email)) throw new HttpError(400, 'Please enter a valid email address.');
  if (!canEmail())
    throw new HttpError(503, "This server can't send email yet. Sign in with your password.", 'no_email');
  if (!limits.emailPerAddress.take('magic:' + email))
    throw new HttpError(429, 'We sent this address a few codes already. The newest one still works.', 'sent_already');
  if (!limits.mailIp.take(clientIp(c)))
    throw new HttpError(429, 'Too many codes asked for from your network. Try again in a few minutes.');
  const user = await findUserByEmail(email);
  // No account behind a forgotten password: the same code opens a new one, instead of silence.
  const purpose: Purpose = user ? o.purpose : 'sign_in';
  const { ask, code, link } = await askCode({ email, ask: askOf(c), purpose, invite: o.invite, next: o.next });
  setCookie(c, ASK_COOKIE, ask, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: config.appUrl.startsWith('https://'),
    path: '/api/auth',
    maxAge: 30 * 60,
  });
  if (!user && !(await mayJoin({ email, invite: o.invite, proven: true, c }))) {
    // Silence would leave them waiting for a code that never comes. Only the inbox itself learns there is no
    // account.
    await sendEmail(notYetLetter({ to: email }));
    return;
  }
  await sendEmail(
    codeLetter({
      to: email,
      code,
      link,
      from: whereFrom(c),
      kind: user ? (purpose === 'reset' ? 'reset' : 'known') : 'new',
    }),
  );
}

authRoutes.post('/magic', async (c) => {
  const body = await readJson<{ email: string; invite?: string; next?: string }>(c);
  await sendCode(c, { email: body?.email || '', purpose: 'sign_in', invite: body?.invite, next: body?.next });
  return c.json({ ok: true, message: 'Check your inbox for your code.' });
});

/** Links in mails sent before the page below existed. Opening one uses nothing up: the page asks first. */
authRoutes.get('/magic', async (c) => {
  const link = c.req.query('token') || '';
  return c.redirect(
    redirectTo((await peekLink(link, undefined)) ? `/?in=${encodeURIComponent(link)}` : '/?auth=expired'),
  );
});

// email verification
authRoutes.get('/verify', async (c) => {
  const t = await consumeToken('verify', c.req.query('token') || '');
  if (t?.userId) {
    await markVerified(t.userId);
  }
  return c.redirect(redirectTo(t ? '/?verified=1' : '/?auth=expired'));
});

authRoutes.post('/verify/resend', async (c) => {
  const user = currentUser(c);
  if (!limits.emailPerAddress.take('verify:' + user.email))
    throw new HttpError(429, 'We just sent one. Check your inbox.');
  await sendVerification(user);
  return c.json({ ok: true });
});

// password reset
authRoutes.post('/forgot', async (c) => {
  const body = await readJson<{ email: string; next?: string }>(c);
  await sendCode(c, { email: body?.email || '', purpose: 'reset', next: body?.next });
  return c.json({ ok: true, message: 'Check your inbox for your code.' });
});

authRoutes.post('/reset', async (c) => {
  const body = await readJson<{ token: string; password: string }>(c);
  // The password first: a short one must not use up the way in.
  const refused = await passwordRefused(body?.password ?? '');
  if (refused) throw new HttpError(400, refused, 'password');
  const t = await consumeToken('reset', body?.token || '');
  if (!t?.userId) throw new HttpError(410, 'That took too long, so the code ran out. Ask for a new one.', 'gone');
  await setPassword(t.userId, body!.password);
  await deleteUserSessions(t.userId);
  await markVerified(t.userId);
  const user = (await getUser(t.userId))!;
  tellPassword(c, user, false);
  return c.json(await login(c, user, 'new password'));
});

// invites
authRoutes.get('/invite', async (c) => {
  const inv = await peekInvite(c.req.query('token') || '');
  if (!inv || inv.accepted_at || inv.expires_at < Date.now())
    throw new HttpError(404, 'This invite has expired. Ask for a new one.');
  return c.json({
    email: inv.email,
    role: inv.role,
    team: (await getTeam(inv.team_id))?.name ?? 'a workspace',
    hasAccount: Boolean(await findUserByEmail(inv.email)),
  });
});

authRoutes.post('/invite/accept', async (c) => {
  const user = currentUser(c);
  const body = await readJson<{ token: string }>(c);
  try {
    const teamId = await acceptInvite(body?.token || '', user);
    return c.json({ ...(await meResponse((await getUser(user.id))!)), teamId });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

// Sign in with Google
/** Other features (Search Console) reuse the Google callback with their own "mode". */
export const googleModes = new Map<
  string,
  (c: Ctx, tokens: GoogleTokens, data: Record<string, unknown>) => Promise<Response>
>();

/**
 * More that Google can do in the same trip as a sign-in (bring every site from Search Console), registered by
 * the feature itself. `run` gets the person who ends up signed in and answers with the address to land on.
 */
interface GoogleExtra {
  scopes: string[];
  run: (user: User, tokens: GoogleTokens, data: Record<string, unknown>) => Promise<string>;
}
export const googleExtras = new Map<string, GoogleExtra>();

/** The person's time zone from their browser, so the sites made for them count days in their own time. */
const timeZoneOf = (tz: string | undefined) => {
  if (!tz || tz.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
};

authRoutes.get('/google', async (c) => {
  if (!googleEnabled()) throw new HttpError(404, 'Google sign-in is not set up on this server.');
  const { verifier, challenge } = pkcePair();
  // `with` asks for one more thing in the same consent screen; an unknown name asks for nothing more.
  const name = c.req.query('with') ?? '';
  const extra = googleExtras.get(name);
  const data = {
    mode: 'login',
    verifier,
    invite: c.req.query('invite'),
    next: c.req.query('next'),
    with: extra ? name : undefined,
    tz: timeZoneOf(c.req.query('tz')),
  };
  const state = await createToken('oauth_state', 10 * 60_000, { data });
  return c.redirect(googleAuthUrl({ state, challenge, scopes: extra?.scopes ?? [], offline: Boolean(extra) }));
});

/**
 * The same "more" for someone already signed in, without changing who is signed in: the Google account they
 * pick may not be the one they signed up with, and that must never sign them in as someone else.
 */
authRoutes.get('/google/more', async (c) => {
  const user = currentUser(c);
  if (!googleEnabled()) throw new HttpError(404, 'Google is not set up on this server.');
  const name = c.req.query('with') ?? '';
  const extra = googleExtras.get(name);
  if (!extra) throw new HttpError(404, 'Not found');
  const { verifier, challenge } = pkcePair();
  const state = await createToken('oauth_state', 10 * 60_000, {
    data: { mode: 'more', verifier, with: name, userId: user.id, tz: timeZoneOf(c.req.query('tz')) },
  });
  return c.redirect(googleAuthUrl({ state, challenge, scopes: extra.scopes, offline: true, loginHint: user.email }));
});

/**
 * Runs the extra and lands where it says; a failure lands on the screen with a code, never in a blank error
 * page.
 */
async function runExtra(user: User, tokens: GoogleTokens, data: Record<string, unknown>): Promise<string> {
  const name = String(data.with ?? '');
  const extra = googleExtras.get(name);
  if (!extra) return '/';
  return extra
    .run(user, tokens, data)
    .catch(orElse('/?brought=failed', `[auth] Google's "${name}" after sign-in`, user.id));
}

authRoutes.get('/google/callback', async (c) => {
  const st = await consumeToken<Record<string, string>>('oauth_state', c.req.query('state') || '');
  if (!st?.data) return c.redirect(redirectTo('/?auth=expired'));
  const code = c.req.query('code');
  if (!code) return c.redirect(redirectTo(st.data.mode === 'login' ? '/?auth=cancelled' : '/?connect=cancelled'));
  const tokens = await googleExchange(code, st.data.verifier!);
  if (st.data.mode === 'more') {
    // Only for the same person who asked, still signed in on this browser.
    const p = c.get('principal');
    const user = p?.kind === 'user' && p.user.id === st.data.userId ? p.user : null;
    if (!user) return c.redirect(redirectTo('/?brought=forbidden'));
    return c.redirect(redirectTo(await runExtra(user, tokens, st.data)));
  }
  if (st.data.mode !== 'login') {
    const handler = googleModes.get(st.data.mode!);
    if (!handler) return c.redirect(redirectTo('/'));
    return handler(c, tokens, st.data);
  }
  const g = await googleUser(tokens.access_token);
  if (!g.email_verified) return c.redirect(redirectTo('/?auth=unverified'));
  let user = (await findUserByGoogle(g.sub)) ?? (await findUserByEmail(g.email));
  if (user) {
    if (user.suspended_at) return c.redirect(redirectTo('/?auth=paused'));
    if (!user.google) {
      await claimUnproven(user);
      await linkGoogle(user.id, g.sub);
    }
  } else {
    if (!(await mayJoin({ email: g.email, invite: st.data.invite, proven: true, c })))
      return c.redirect(redirectTo('/?auth=closed'));
    user = await createUser({ email: g.email, name: g.name, googleSub: g.sub, verified: true });
    await onboard(user, st.data.invite);
  }
  if (st.data.invite) {
    // An expired or used invite still signs them in, just without joining the team.
    await acceptInvite(st.data.invite, user).catch(orElse(undefined, '[auth] accepting an invite', user.id));
  }
  await await login(c, user, 'google');
  if (st.data.with) return c.redirect(redirectTo(await runExtra(user, tokens, st.data)));
  return c.redirect(redirectTo(st.data.next || '/'));
});

// one-click demo (read-only)
export { DEMO_EMAIL };
authRoutes.post('/demo', async (c) => {
  if (!config.demoLogin) throw new HttpError(404, 'Not found');
  const user = await findUserByEmail(DEMO_EMAIL);
  if (!user) throw new HttpError(404, 'The demo is not set up. Start it with ./demo.sh');
  return c.json(await login(c, user, 'demo'));
});

/** Delete one's own account, and the workspaces where they are the only member. */
authRoutes.delete('/me', async (c) => {
  const user = currentUser(c);
  const body = await readJson<{ confirm: string; password?: string }>(c);
  if (normalizeEmail(body?.confirm || '') !== user.email)
    throw new HttpError(400, 'Type your email address to confirm.');
  await provePerson(c, user, body?.password);
  try {
    await deleteAccount(user);
  } catch (e) {
    if (e instanceof EraseBlocked) throw new HttpError(409, e.message);
    throw e;
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});
