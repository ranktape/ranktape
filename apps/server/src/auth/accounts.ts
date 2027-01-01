import { db } from '../db/app';
import { randomId, randomToken, sha256Hex } from '../lib/crypto';
import { markAi } from '../lib/presence';
import { orElse } from '../lib/fellback';
import { timesLeaked } from './leaked';

export const DEMO_EMAIL = 'demo@ranktape.local';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 1, member: 2, admin: 3, owner: 4 };
const ROLES = Object.keys(ROLE_RANK) as Role[];

const DAY = 86_400_000;
const SESSION_DAYS = 30;

export interface User {
  id: string;
  email: string;
  name: string;
  email_verified_at: number | null;
  created_at: number;
  last_login_at: number | null;
  has_password: boolean;
  google: boolean;
  suspended_at: number | null;
  pro: boolean;
  proOnPhone: boolean;
  toured: boolean;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  email_verified_at: number | null;
  google_sub: string | null;
  created_at: number;
  last_login_at: number | null;
  suspended_at?: number | null;
  simple_on_pc_at?: number | null;
  pro_on_phone_at?: number | null;
  tour_at?: number | null;
}

export interface Team {
  id: string;
  name: string;
  plan: string;
  billing_status: string;
  trial_ends_at: number | null;
  current_period_end: number | null;
  billing_provider: string | null;
  billing_customer_id: string | null;
  billing_subscription_id: string | null;
  created_at: number;
  plan_events: number | null;
  billing_every: 'month' | 'year' | null;
  billing_currency: 'USD' | 'INR' | null;
  billing_next: string | null;
  over_at: number | null;
  plan_extras: string | null;
  plan_gift: string | null;
  trial_started_at: number | null;
  starts_with?: 'hobby' | 'trial' | null;
  kept_sites: string | null;
  hobby_sites?: number | null;
  billing_event_at: number | null;
}

function toUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    email_verified_at: r.email_verified_at,
    created_at: r.created_at,
    last_login_at: r.last_login_at,
    has_password: Boolean(r.password_hash),
    google: Boolean(r.google_sub),
    suspended_at: r.suspended_at === null || r.suspended_at === undefined ? null : Number(r.suspended_at),
    pro: !r.simple_on_pc_at,
    proOnPhone: Boolean(r.pro_on_phone_at),
    toured: Boolean(r.tour_at),
  };
}

export function normalizeEmail(email: string): string {
  return String(email || '')
    .trim()
    .toLowerCase();
}

export function validEmail(email: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

export const PASSWORD_LEAST = 12;

const COMMON = new Set([
  'password',
  'password1',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'iloveyou',
  'admin123',
  'welcome1',
  'letmein1',
  '11111111',
  'abcd1234',
  'password123',
]);

function passwordProblem(pw: string): string | null {
  if (typeof pw !== 'string' || pw.length < PASSWORD_LEAST)
    return `Use at least ${PASSWORD_LEAST} characters. Three words work well.`;
  if (pw.length > 200) return 'That password is too long.';
  if (COMMON.has(pw.toLowerCase())) return 'That password is too common. Pick something less guessable.';
  return null;
}

const LEAKED = 'That password is in a list of stolen ones, so people will try it here. Pick another.';

export const passwordRefused = async (pw: string): Promise<string | null> =>
  passwordProblem(pw) ?? ((await timesLeaked(pw)) ? LEAKED : null);

const TAKEN_EMAIL = 'An account with this email already exists. Log in instead.';

export async function createUser(input: {
  email: string;
  name?: string;
  password?: string;
  googleSub?: string;
  verified?: boolean;
}): Promise<User> {
  const email = normalizeEmail(input.email);
  if (!validEmail(email)) throw new Error('Please enter a valid email address.');
  if (input.password !== undefined) {
    const problem = passwordProblem(input.password);
    if (problem) throw new Error((await findUserByEmail(email)) ? TAKEN_EMAIL : problem);
    if (await timesLeaked(input.password)) throw new Error(LEAKED);
  }
  const hash = input.password ? await Bun.password.hash(input.password, { algorithm: 'argon2id' }) : null;
  const now = Date.now();
  const r = await db.get<UserRow>(
    'INSERT INTO users (id, email, name, password_hash, email_verified_at, google_sub, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING *',
    randomId(14),
    email,
    (input.name || '').trim().slice(0, 80),
    hash,
    input.verified ? now : null,
    input.googleSub ?? null,
    now,
  );
  if (!r) throw new Error(TAKEN_EMAIL);
  return toUser(r);
}

export async function getUser(id: string): Promise<User | null> {
  const r = await db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  return r ? toUser(r) : null;
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const r = await db.get<UserRow>('SELECT * FROM users WHERE email = ?', normalizeEmail(email));
  return r ? toUser(r) : null;
}

export async function findUserByGoogle(sub: string): Promise<User | null> {
  const r = await db.get<UserRow>('SELECT * FROM users WHERE google_sub = ?', sub);
  return r ? toUser(r) : null;
}

export async function linkGoogle(userId: string, sub: string): Promise<void> {
  await db.run(
    'UPDATE users SET google_sub = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?',
    sub,
    Date.now(),
    userId,
  );
  forgetSessions(userId);
}

const DUMMY_HASH = await Bun.password.hash('ranktape-timing-dummy', { algorithm: 'argon2id' });

export async function checkPassword(email: string, password: string): Promise<User | null> {
  const r = await db.get<UserRow>('SELECT * FROM users WHERE email = ?', normalizeEmail(email));
  const ok = await Bun.password
    .verify(String(password || ''), r?.password_hash || DUMMY_HASH)
    .catch(orElse(false, '[auth] reading a stored password', r?.id ?? 'no account'));
  return r && r.password_hash && ok ? toUser(r) : null;
}

export async function setPassword(userId: string, password: string): Promise<void> {
  const problem = await passwordRefused(password);
  if (problem) throw new Error(problem);
  const hash = await Bun.password.hash(password, { algorithm: 'argon2id' });
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, userId);
  forgetSessions(userId);
}

export async function updateUser(
  userId: string,
  patch: { name?: string; pro?: boolean; proOnPhone?: boolean; toured?: true },
): Promise<User> {
  if (patch.pro !== undefined)
    await db.run('UPDATE users SET simple_on_pc_at = ? WHERE id = ?', patch.pro ? null : Date.now(), userId);
  if (patch.proOnPhone !== undefined)
    await db.run('UPDATE users SET pro_on_phone_at = ? WHERE id = ?', patch.proOnPhone ? Date.now() : null, userId);
  if (patch.toured) await db.run('UPDATE users SET tour_at = COALESCE(tour_at, ?) WHERE id = ?', Date.now(), userId);
  if (patch.name !== undefined)
    await db.run('UPDATE users SET name = ? WHERE id = ?', patch.name.trim().slice(0, 80), userId);
  forgetSessions(userId);
  return (await getUser(userId))!;
}

export async function markVerified(userId: string): Promise<void> {
  await db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', Date.now(), userId);
  forgetSessions(userId);
}

export async function claimUnproven(user: User): Promise<boolean> {
  if (user.email_verified_at) return false;
  const row = await db.get<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = ?', user.id);
  if (!row?.password_hash) return false;
  await db.run('UPDATE users SET password_hash = NULL WHERE id = ?', user.id);
  await db.run('DELETE FROM auth_sessions WHERE user_id = ?', user.id);
  await db.run('UPDATE api_keys SET revoked_at = ? WHERE created_by = ? AND revoked_at IS NULL', Date.now(), user.id);
  forgetSessions(user.id);
  clearKeyCache();
  return true;
}

export async function createTeam(name: string, ownerId: string, now = Date.now()): Promise<Team> {
  const id = randomId(12);
  const team = await db.get<Team>(
    `WITH t AS (INSERT INTO teams (id, name, plan, billing_status, trial_ends_at, created_at) VALUES (?, ?, 'hobby', 'trialing', NULL, ?) RETURNING *),
       m AS (INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?))
     SELECT * FROM t`,
    id,
    name.trim().slice(0, 80) || 'My workspace',
    now,
    id,
    ownerId,
    now,
  );
  forgetRoles(id, ownerId);
  return team!;
}

export async function getTeam(id: string): Promise<Team | null> {
  return await db.get<Team>('SELECT * FROM teams WHERE id = ?', id);
}

export async function renameTeam(id: string, name: string): Promise<Team> {
  await db.run('UPDATE teams SET name = ? WHERE id = ?', name.trim().slice(0, 80) || 'My workspace', id);
  forgetTeams();
  return (await getTeam(id))!;
}

const CACHE_MS = 30_000;
const MAX_KEPT = 20_000;
type MyTeam = Team & { role: Role };
const roleCache = new Map<string, { role: Role | null; at: number }>();
const teamsCache = new Map<string, { teams: MyTeam[]; at: number }>();
const teamCache = new Map<string, { team: Team | null; at: number }>();
let teamsGen = 0;

function keepTeams(userId: string, teams: MyTeam[], at: number): void {
  if (teamsCache.size > MAX_KEPT) teamsCache.clear();
  teamsCache.set(userId, { teams: teams.map((t) => ({ ...t })), at });
  if (roleCache.size > MAX_KEPT) roleCache.clear();
  if (teamCache.size > MAX_KEPT) teamCache.clear();
  for (const { role, ...team } of teams) {
    roleCache.set(`${team.id}:${userId}`, { role, at });
    teamCache.set(team.id, { team, at });
  }
}

export async function teamsForUser(userId: string): Promise<MyTeam[]> {
  const hit = teamsCache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.teams.map((t) => ({ ...t }));
  const gen = teamsGen;
  const teams = await db.all<MyTeam>(
    'SELECT t.*, m.role FROM teams t JOIN memberships m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.created_at',
    userId,
  );
  if (gen === teamsGen) keepTeams(userId, teams, Date.now());
  return teams;
}

export async function roleIn(teamId: string, userId: string): Promise<Role | null> {
  const k = `${teamId}:${userId}`;
  const hit = roleCache.get(k);
  const now = Date.now();
  if (hit && now - hit.at < CACHE_MS) return hit.role;
  const gen = teamsGen;
  const role =
    (await db.get<{ role: Role }>('SELECT role FROM memberships WHERE team_id = ? AND user_id = ?', teamId, userId))
      ?.role ?? null;
  if (gen === teamsGen) {
    if (roleCache.size > MAX_KEPT) roleCache.clear();
    roleCache.set(k, { role, at: now });
  }
  return role;
}

export function forgetRoles(teamId?: string, userId?: string): void {
  teamsGen++;
  if (teamId && userId) {
    roleCache.delete(`${teamId}:${userId}`);
    teamsCache.delete(userId);
  } else {
    roleCache.clear();
    teamsCache.clear();
    teamCache.clear();
  }
}

export function forgetTeams(): void {
  teamsGen++;
  teamsCache.clear();
  teamCache.clear();
}

export async function listMembers(teamId: string) {
  return await db.all<{
    id: string;
    email: string;
    name: string;
    role: Role;
    joined_at: number;
    last_login_at: number | null;
  }>(
    `SELECT u.id, u.email, u.name, m.role, m.created_at AS joined_at, u.last_login_at
       FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.team_id = ? ORDER BY m.created_at`,
    teamId,
  );
}

export async function setRole(teamId: string, userId: string, role: Role): Promise<void> {
  if (!ROLES.includes(role)) throw new Error('Unknown role');
  const current = await roleIn(teamId, userId);
  if (!current) throw new Error('Not a member');
  if (current === 'owner' && role !== 'owner' && (await ownerCount(teamId)) <= 1)
    throw new Error('A workspace needs at least one owner.');
  await db.run('UPDATE memberships SET role = ? WHERE team_id = ? AND user_id = ?', role, teamId, userId);
  forgetRoles(teamId, userId);
}

export async function removeMember(teamId: string, userId: string): Promise<void> {
  if ((await roleIn(teamId, userId)) === 'owner' && (await ownerCount(teamId)) <= 1)
    throw new Error('A workspace needs at least one owner.');
  await db.run('DELETE FROM memberships WHERE team_id = ? AND user_id = ?', teamId, userId);
  forgetRoles(teamId, userId);
  await db.run(
    'UPDATE api_keys SET revoked_at = ? WHERE team_id = ? AND created_by = ? AND revoked_at IS NULL',
    Date.now(),
    teamId,
    userId,
  );
  clearKeyCache();
  await db.run(
    'DELETE FROM key_shares WHERE user_id = ? AND site_id IN (SELECT id FROM sites WHERE team_id = ?)',
    userId,
    teamId,
  );
}

async function ownerCount(teamId: string): Promise<number> {
  return (
    (await db.get<{ n: number }>("SELECT count(*) AS n FROM memberships WHERE team_id = ? AND role = 'owner'", teamId))
      ?.n ?? 0
  );
}

export async function createInvite(
  teamId: string,
  email: string,
  role: Role,
  invitedBy: string,
): Promise<{ token: string; id: string }> {
  const e = normalizeEmail(email);
  if (!validEmail(e)) throw new Error('Please enter a valid email address.');
  if (role === 'owner' || !ROLES.includes(role)) throw new Error('Invite as admin, member or viewer.');
  const token = randomToken(24);
  const id = randomId(12);
  await db.run('DELETE FROM invites WHERE team_id = ? AND email = ? AND accepted_at IS NULL', teamId, e);
  await db.run(
    'INSERT INTO invites (id, team_id, email, role, token_hash, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    teamId,
    e,
    role,
    sha256Hex(token),
    invitedBy,
    Date.now(),
    Date.now() + 7 * DAY,
  );
  return { token, id };
}

export async function listInvites(teamId: string) {
  return await db.all<{ id: string; email: string; role: Role; created_at: number; expires_at: number }>(
    'SELECT id, email, role, created_at, expires_at FROM invites WHERE team_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC',
    teamId,
    Date.now(),
  );
}

export async function revokeInvite(teamId: string, id: string): Promise<void> {
  await db.run('DELETE FROM invites WHERE team_id = ? AND id = ?', teamId, id);
}

export async function peekInvite(token: string) {
  return await db.get<{
    id: string;
    team_id: string;
    email: string;
    role: Role;
    expires_at: number;
    accepted_at: number | null;
  }>('SELECT id, team_id, email, role, expires_at, accepted_at FROM invites WHERE token_hash = ?', sha256Hex(token));
}

export async function acceptInvite(token: string, user: User): Promise<string> {
  const inv = await peekInvite(token);
  if (!inv || inv.accepted_at || inv.expires_at < Date.now())
    throw new Error('This invite link has expired. Ask for a new one.');
  if (normalizeEmail(inv.email) !== normalizeEmail(user.email))
    throw new Error(`This invite was sent to ${inv.email}. Log in with that email to accept it.`);
  await db.tx(async () => {
    if (!(await roleIn(inv.team_id, user.id))) {
      await db.run(
        'INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        inv.team_id,
        user.id,
        inv.role,
        Date.now(),
      );
    }
    await db.run('UPDATE invites SET accepted_at = ? WHERE id = ?', Date.now(), inv.id);
  });
  forgetRoles(inv.team_id, user.id);
  await markVerified(user.id);
  return inv.team_id;
}

export async function createSession(
  userId: string,
  ip = '',
  ua = '',
  place: { country?: string; city?: string } = {},
  browser?: string,
): Promise<string> {
  const token = randomToken(32);
  const now = Date.now();
  await db.together([
    ['DELETE FROM auth_sessions WHERE user_id = ? AND browser = ?', userId, browser ?? ''],
    [
      'INSERT INTO auth_sessions (id_hash, user_id, created_at, expires_at, last_seen_at, ip, ua, country, city, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      sha256Hex(token),
      userId,
      now,
      now + SESSION_DAYS * DAY,
      now,
      ip.slice(0, 64),
      ua.slice(0, 300),
      place.country || null,
      (place.city || '').slice(0, 80) || null,
      browser ?? null,
    ],
    ['UPDATE users SET last_login_at = ? WHERE id = ?', now, userId],
  ]);
  if (browser) forgetSessions(userId);
  return token;
}

export async function sessionStartedAt(token: string): Promise<number | null> {
  const r = await db.get<{ created_at: number }>(
    'SELECT created_at FROM auth_sessions WHERE id_hash = ?',
    sha256Hex(token),
  );
  return r ? Number(r.created_at) : null;
}

type SessionRow = { user: User; expires_at: number; last_seen_at: number; at: number };
const sessionCache = new Map<string, SessionRow>();
const sessionAsks = new Map<string, Promise<SessionRow | null>>();
let sessionGen = 0;

export async function sessionUser(token: string): Promise<User | null> {
  if (!token || token.length > 100) return null;
  const hash = sha256Hex(token);
  const now = Date.now();
  const hit = sessionCache.get(hash);
  const row = hit && now - hit.at < CACHE_MS ? hit : await findSession(hash);
  if (!row || row.expires_at < now || row.user.suspended_at) return null;
  if (now - row.last_seen_at > 3_600_000) {
    row.last_seen_at = now;
    row.expires_at = now + SESSION_DAYS * DAY;
    void db
      .run('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?', now, row.expires_at, hash)
      .catch((e) => console.error('[session] could not extend a session', (e as Error).message));
  }
  return row.user;
}

function findSession(hash: string): Promise<SessionRow | null> {
  const going = sessionAsks.get(hash);
  if (going) return going;
  const gen = sessionGen;
  const tGen = teamsGen;
  const ask = (async (): Promise<SessionRow | null> => {
    const [r, teams] = await Promise.all([
      db.get<UserRow & { s_expires_at: number; s_last_seen_at: number }>(
        'SELECT u.*, s.expires_at AS s_expires_at, s.last_seen_at AS s_last_seen_at FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?',
        hash,
      ),
      db
        .all<MyTeam>(
          'SELECT t.*, m.role FROM auth_sessions s JOIN memberships m ON m.user_id = s.user_id JOIN teams t ON t.id = m.team_id WHERE s.id_hash = ? ORDER BY t.created_at',
          hash,
        )
        .catch(orElse(null, '[auth] the head start on teams', 'a session')),
    ]);
    const at = Date.now();
    if (!r) {
      if (gen === sessionGen) sessionCache.delete(hash);
      return null;
    }
    const row: SessionRow = { user: toUser(r), expires_at: r.s_expires_at, last_seen_at: r.s_last_seen_at, at };
    if (gen === sessionGen) {
      if (sessionCache.size > MAX_KEPT) sessionCache.clear();
      sessionCache.set(hash, row);
    }
    if (teams && tGen === teamsGen && row.expires_at >= at && !row.user.suspended_at) keepTeams(row.user.id, teams, at);
    return row;
  })();
  sessionAsks.set(hash, ask);
  const done = () => {
    if (sessionAsks.get(hash) === ask) sessionAsks.delete(hash);
  };
  ask.then(done, done);
  return ask;
}

export function forgetSessions(userId?: string): void {
  sessionGen++;
  sessionAsks.clear();
  if (!userId) return sessionCache.clear();
  for (const [k, v] of sessionCache) if (v.user.id === userId) sessionCache.delete(k);
}

export async function deleteSession(token: string): Promise<void> {
  const hash = sha256Hex(token);
  await db.run('DELETE FROM auth_sessions WHERE id_hash = ?', hash);
  sessionGen++;
  sessionAsks.delete(hash);
  sessionCache.delete(hash);
}

export async function deleteUserSessions(userId: string, exceptToken?: string): Promise<void> {
  if (exceptToken)
    await db.run('DELETE FROM auth_sessions WHERE user_id = ? AND id_hash <> ?', userId, sha256Hex(exceptToken));
  else await db.run('DELETE FROM auth_sessions WHERE user_id = ?', userId);
  forgetSessions(userId);
}

type TokenKind = 'verify' | 'magic' | 'reset' | 'oauth_state' | 'demo' | 'wc_auth' | 'passkey' | 'not_me';

export async function createToken(
  kind: TokenKind,
  ttlMs: number,
  opts: { userId?: string; email?: string; data?: unknown } = {},
): Promise<string> {
  const token = randomToken(32);
  await db.run(
    'INSERT INTO auth_tokens (token_hash, kind, user_id, email, data, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    sha256Hex(token),
    kind,
    opts.userId ?? null,
    opts.email ? normalizeEmail(opts.email) : null,
    opts.data === undefined ? null : JSON.stringify(opts.data),
    Date.now(),
    Date.now() + ttlMs,
  );
  return token;
}

export async function consumeToken<T = unknown>(
  kind: TokenKind,
  token: string,
): Promise<{ userId: string | null; email: string | null; data: T | null } | null> {
  if (!token || token.length > 200) return null;
  const hash = sha256Hex(token);
  const row = await db.get<{
    kind: string;
    user_id: string | null;
    email: string | null;
    data: string | null;
    expires_at: number;
    used_at: number | null;
  }>('SELECT kind, user_id, email, data, expires_at, used_at FROM auth_tokens WHERE token_hash = ?', hash);
  if (!row || row.kind !== kind || row.used_at || row.expires_at < Date.now()) return null;
  const res = await db.run(
    'UPDATE auth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
    Date.now(),
    hash,
  );
  if (res.changes !== 1) return null;
  return { userId: row.user_id, email: row.email, data: row.data ? (JSON.parse(row.data) as T) : null };
}

export async function purgeExpired(now = Date.now()): Promise<void> {
  await db.run('DELETE FROM auth_tokens WHERE expires_at < ?', now - DAY);
  await db.run('DELETE FROM auth_sessions WHERE expires_at < ?', now);
  await db.run('DELETE FROM invites WHERE accepted_at IS NULL AND expires_at < ?', now - 30 * DAY);
}

export type KeyScope = 'read' | 'write';

export interface ApiKey {
  id: string;
  team_id: string;
  name: string;
  prefix: string;
  scope: KeyScope;
  site_id: string | null;
  created_by: string | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export async function createApiKey(
  teamId: string,
  name: string,
  scope: KeyScope,
  createdBy: string | null,
  siteId: string | null = null,
): Promise<{ key: string; apiKey: ApiKey }> {
  if (scope !== 'read' && scope !== 'write') throw new Error('Scope must be read or write');
  const secret = randomToken(24);
  const key = `omh_${secret}`;
  const id = randomId(12);
  await db.run(
    'INSERT INTO api_keys (id, team_id, name, prefix, key_hash, scope, site_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    teamId,
    name.trim().slice(0, 60) || 'API key',
    key.slice(0, 12),
    sha256Hex(key),
    scope,
    siteId,
    createdBy,
    Date.now(),
  );
  return { key, apiKey: (await db.get<ApiKey>('SELECT * FROM api_keys WHERE id = ?', id))! };
}

export async function listApiKeys(teamId: string): Promise<ApiKey[]> {
  return await db.all<ApiKey>(
    'SELECT id, team_id, name, prefix, scope, site_id, created_by, created_at, last_used_at, revoked_at FROM api_keys WHERE team_id = ? AND revoked_at IS NULL ORDER BY created_at DESC',
    teamId,
  );
}

export async function revokeApiKey(teamId: string, id: string): Promise<void> {
  await db.run(
    'UPDATE api_keys SET revoked_at = ? WHERE team_id = ? AND id = ? AND revoked_at IS NULL',
    Date.now(),
    teamId,
    id,
  );
}

const keyCache = new Map<string, { key: ApiKey | null; at: number }>();

export async function authApiKey(raw: string): Promise<ApiKey | null> {
  if (!raw.startsWith('omh_') || raw.length > 80) return null;
  const hash = sha256Hex(raw);
  const hit = keyCache.get(hash);
  const now = Date.now();
  let key: ApiKey | null;
  if (hit && now - hit.at < 30_000) key = hit.key;
  else {
    key =
      (await db.get<ApiKey>(
        'SELECT k.* FROM api_keys k LEFT JOIN users u ON u.id = k.created_by WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.suspended_at IS NULL',
        hash,
      )) ?? null;
    if (key && (!key.last_used_at || now - key.last_used_at > 60_000)) {
      await db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now, key.id);
    }
    keyCache.set(hash, { key, at: now });
    if (keyCache.size > 5000) keyCache.clear();
  }
  if (key?.created_by && !(await roleIn(key.team_id, key.created_by))) return null;
  if (key) markAi(key.team_id, { at: now, userId: key.created_by, via: key.name, kind: 'key' });
  return key;
}

export function clearKeyCache(): void {
  keyCache.clear();
}
