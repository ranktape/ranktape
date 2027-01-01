import type { Context, MiddlewareHandler } from 'hono';
import { checkGuest, shareChoices, type ShareChoices } from './guest';
import { getCookie } from 'hono/cookie';
import { config } from '../config';
import { getSite, type Site } from '../db/app';
import { clientIp, HttpError } from '../lib/http';
import { safeEqual } from '../lib/crypto';
import { limits } from '../lib/ratelimit';
import {
  authApiKey,
  checkPassword,
  roleIn,
  ROLE_RANK,
  sessionStartedAt,
  sessionUser,
  type ApiKey,
  type Role,
  type User,
} from './accounts';
import { authOAuthToken, type OAuthGrant } from './oauth-store';

export type Principal =
  | { kind: 'user'; user: User; token: string }
  | { kind: 'key'; key: ApiKey }
  | { kind: 'oauth'; grant: OAuthGrant };

export type AppEnv = {
  Variables: {
    principal: Principal | null;
    guest?: ShareChoices;
    aiNote?: string;
  };
};
export type Ctx = Context<AppEnv>;

export const SESSION_COOKIE = 'omh_s';

function allowedOrigin(origin: string): boolean {
  return origin === config.appOrigin || config.devOrigins.includes(origin);
}

export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  let p: Principal | null = null;
  const authz = c.req.header('authorization') || '';
  const bearer = /^bearer\s+/i.test(authz) ? authz.replace(/^bearer\s+/i, '').trim() : '';
  if (bearer) {
    if (bearer.startsWith('omh_')) {
      const key = await authApiKey(bearer);
      if (!key) throw new HttpError(401, 'This API key is not valid (it may have been revoked).', 'invalid_key');
      p = { kind: 'key', key };
    } else if (bearer.startsWith('omhat_')) {
      const grant = await authOAuthToken(bearer);
      if (!grant || !(await roleIn(grant.teamId, grant.userId)))
        throw new HttpError(401, 'This access token has expired or was revoked.', 'invalid_token');
      p = { kind: 'oauth', grant };
    } else {
      throw new HttpError(401, 'Unknown token type.', 'invalid_token');
    }
  } else {
    const token = getCookie(c, SESSION_COOKIE);
    const user = token ? await sessionUser(token) : null;
    if (user && token) p = { kind: 'user', user, token };
  }
  c.set('principal', p);

  if (p?.kind === 'user' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    if (!(origin && allowedOrigin(origin)) && site !== 'same-origin') {
      throw new HttpError(403, 'Blocked a cross-site request. Reload the page and try again.', 'csrf');
    }
  }
  await next();
};

export function principal(c: Ctx): Principal {
  const p = c.get('principal');
  if (!p) throw new HttpError(401, 'Please log in.', 'unauthenticated');
  return p;
}

export function currentUser(c: Ctx): User {
  const p = principal(c);
  if (p.kind !== 'user') throw new HttpError(403, 'This needs a logged-in user, not an API key.', 'user_required');
  return p.user;
}

export function personOnly(c: Ctx, what: string): User {
  const p = principal(c);
  if (p.kind !== 'user')
    throw new HttpError(
      403,
      `Only a signed-in person can ${what}. Ask the owner to do it in RankTape: ${config.appUrl}`,
      'user_required',
    );
  return p.user;
}

const RECENT_SIGN_IN_MS = 10 * 60_000;

export async function provePerson(c: Ctx, user: User, password: string | undefined): Promise<void> {
  if (user.has_password) {
    if (!limits.login.take(clientIp(c))) throw new HttpError(429, 'Too many tries. Wait a minute, then try again.');
    if (!(await checkPassword(user.email, String(password || ''))))
      throw new HttpError(400, 'Your password is not right.', 'password');
    return;
  }
  const p = c.get('principal');
  const started = p?.kind === 'user' ? await sessionStartedAt(p.token) : null;
  if (!started || Date.now() - started > RECENT_SIGN_IN_MS) {
    throw new HttpError(
      403,
      'To be sure it is you, log out and sign in again, then delete within 10 minutes.',
      'reauth',
    );
  }
}

export async function roleForTeam(p: Principal, teamId: string): Promise<Role | null> {
  if (p.kind === 'user') return roleIn(teamId, p.user.id);
  const has =
    p.kind === 'key'
      ? { team: p.key.team_id, by: p.key.created_by, scope: p.key.scope }
      : { team: p.grant.teamId, by: p.grant.userId, scope: p.grant.scope };
  if (has.team !== teamId) return null;
  const scopeRole: Role = has.scope === 'write' ? 'admin' : 'viewer';
  if (!has.by) return p.kind === 'key' ? scopeRole : null;
  const userRole = await roleIn(teamId, has.by);
  if (!userRole) return null;
  return ROLE_RANK[userRole] < ROLE_RANK[scopeRole] ? userRole : scopeRole;
}

export async function teamAccess(c: Ctx, teamId: string, min: Role): Promise<Role> {
  const role = await roleForTeam(principal(c), teamId);
  if (!role) throw new HttpError(404, 'Workspace not found', 'not_found');
  if (ROLE_RANK[role] < ROLE_RANK[min]) throw new HttpError(403, `This needs the ${min} role.`, 'forbidden');
  return role;
}

export async function siteAccess(c: Ctx, idOrDomain: string, min: Role): Promise<{ site: Site; role: Role }> {
  const site = getSite(idOrDomain);
  const p = c.get('principal');
  if (!site) throw new HttpError(404, 'Site not found', 'not_found');
  if (!p) {
    const share = c.req.query('share');
    const readOnly = c.req.method === 'GET' && min === 'viewer';
    if (readOnly && ((share && site.share_token && safeEqual(share, site.share_token)) || site.settings.public))
      return asGuest(c, site);
    throw new HttpError(401, 'Please log in.', 'unauthenticated');
  }
  if (p.kind === 'key' && p.key.site_id && p.key.site_id !== site.id)
    throw new HttpError(404, 'Site not found', 'not_found');
  const role = site.team_id ? await roleForTeam(p, site.team_id) : null;
  if (!role) {
    if (c.req.method === 'GET' && min === 'viewer' && site.settings.public) return asGuest(c, site);
    throw new HttpError(404, 'Site not found', 'not_found');
  }
  if (ROLE_RANK[role] < ROLE_RANK[min]) throw new HttpError(403, `This needs the ${min} role.`, 'forbidden');
  return { site, role };
}

function asGuest(c: Ctx, site: Site): { site: Site; role: Role } {
  const choices = shareChoices(site);
  checkGuest(c.req.path, choices, (k) => c.req.query(k));
  c.set('guest', choices);
  return { site, role: 'viewer' };
}

export async function callerTeamIds(
  p: Principal,
  teams: (userId: string) => Promise<Array<{ id: string }>>,
): Promise<string[]> {
  if (p.kind === 'user') return (await teams(p.user.id)).map((t) => t.id);
  if (p.kind === 'key') return [p.key.team_id];
  return (await roleIn(p.grant.teamId, p.grant.userId)) ? [p.grant.teamId] : [];
}
