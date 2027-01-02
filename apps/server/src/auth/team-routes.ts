import { Hono } from 'hono';
import { config } from '../config';
import { sitesForTeams } from '../db/app';
import { canEmail, sendEmail } from '../lib/email';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { deleteTeam, EraseBlocked } from './erase';
import {
  createApiKey,
  createInvite,
  createTeam,
  getTeam,
  listApiKeys,
  listInvites,
  listMembers,
  normalizeEmail,
  removeMember,
  renameTeam,
  revokeApiKey,
  revokeInvite,
  roleIn,
  setRole,
  teamsForUser,
  clearKeyCache,
  type KeyScope,
  type Role,
} from './accounts';
import { listGrants, revokeGrant } from './oauth-store';
import { aiOfKey } from './ai-apps';
import { currentUser, personOnly, provePerson, teamAccess, type AppEnv } from './middleware';

export const teamRoutes = new Hono<AppEnv>();

teamRoutes.get('/', async (c) => {
  const user = currentUser(c);
  const teams = await teamsForUser(user.id);
  return c.json(teams);
});

teamRoutes.post('/', async (c) => {
  const user = currentUser(c);
  const body = await readJson<{ name: string }>(c);
  if ((await teamsForUser(user.id)).filter((t) => t.role === 'owner').length >= 10)
    throw new HttpError(400, 'You can own up to 10 workspaces.');
  return c.json(await createTeam(body?.name || 'New workspace', user.id), 201);
});

teamRoutes.patch('/:team', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  personOnly(c, 'rename a workspace');
  const body = await readJson<{ name: string }>(c);
  return c.json(await renameTeam(id, body?.name || ''));
});

// members & invites
teamRoutes.get('/:team/members', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'viewer');
  return c.json({ members: await listMembers(id), invites: await listInvites(id) });
});

teamRoutes.post('/:team/invites', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  const user = currentUser(c);
  // Confirming first keeps strangers from using us to send email. With no email to send, it would only be a
  // dead end.
  const emailed = canEmail();
  if (emailed && !user.email_verified_at)
    throw new HttpError(403, 'Confirm your email address first (check your inbox), then invite people.');
  const team = (await getTeam(id))!;
  const body = await readJson<{ email: string; role: Role }>(c);
  if (
    emailed &&
    (!limits.invites.take(id) || !limits.emailPerAddress.take(`invite:${normalizeEmail(body?.email ?? '')}`))
  )
    throw new HttpError(429, 'Many invitations just now. Try again in an hour.');
  let invite: { token: string; id: string };
  try {
    invite = await createInvite(id, body?.email || '', body?.role || 'member', user.id);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  // The link only lets in the address it was made for, so the person inviting can also hand it over
  // themselves.
  const url = `${config.appUrl}/?invite=${invite.token}`;
  if (emailed) {
    await sendEmail({
      to: body!.email,
      subject: `${user.name || user.email} invited you to ${team.name} on RankTape`,
      title: `${user.name || user.email} invited you`,
      text: `See the numbers of ${team.name} together.`,
      action: { label: 'Accept the invite', url },
      note: 'The invite works for 7 days.',
      why: 'You get this because someone typed your address to invite you. Not you? Ignore it.',
    });
  }
  return c.json({ ok: true, id: invite.id, url, emailed }, 201);
});

teamRoutes.delete('/:team/invites/:id', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  personOnly(c, 'take back an invite');
  await revokeInvite(id, c.req.param('id'));
  return c.json({ ok: true });
});

teamRoutes.patch('/:team/members/:user', async (c) => {
  const id = c.req.param('team');
  const myRole = await teamAccess(c, id, 'admin');
  personOnly(c, "change someone's role");
  const body = await readJson<{ role: Role }>(c);
  const target = c.req.param('user');
  const targetRole = await roleIn(id, target);
  // Only owners can create or demote owners.
  if ((body?.role === 'owner' || targetRole === 'owner') && myRole !== 'owner')
    throw new HttpError(403, 'Only an owner can change owners.');
  try {
    await setRole(id, target, body?.role as Role);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  return c.json({ ok: true });
});

teamRoutes.delete('/:team/members/:user', async (c) => {
  const id = c.req.param('team');
  const target = c.req.param('user');
  const me = currentUser(c);
  // Anyone can leave; admins can remove others; only owners can remove owners.
  if (target !== me.id) {
    const myRole = await teamAccess(c, id, 'admin');
    if ((await roleIn(id, target)) === 'owner' && myRole !== 'owner')
      throw new HttpError(403, 'Only an owner can remove an owner.');
  }
  try {
    await removeMember(id, target);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  clearKeyCache();
  return c.json({ ok: true });
});

// API keys (for scripts, CI and local AI tools)
teamRoutes.get('/:team/keys', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  const [keys, apps] = await Promise.all([listApiKeys(id), listGrants(id)]);
  return c.json({ keys: keys.map((k) => ({ ...k, ai: aiOfKey(k.name) })), apps });
});

teamRoutes.post('/:team/keys', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  const user = currentUser(c);
  const body = await readJson<{ name: string; scope: KeyScope; siteId?: string }>(c);
  if (body?.siteId && !sitesForTeams([id]).some((s) => s.id === body.siteId))
    throw new HttpError(400, 'That site is not in this workspace.');
  const { key, apiKey } = await createApiKey(
    id,
    body?.name || 'API key',
    body?.scope === 'write' ? 'write' : 'read',
    user.id,
    body?.siteId ?? null,
  );
  return c.json({ key, apiKey, note: 'Copy this key now. For your security we never show it again.' }, 201);
});

teamRoutes.delete('/:team/keys/:key', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  personOnly(c, 'end a key');
  await revokeApiKey(id, c.req.param('key'));
  clearKeyCache();
  return c.json({ ok: true });
});

teamRoutes.delete('/:team/apps/:family', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'admin');
  personOnly(c, 'disconnect an AI app');
  await revokeGrant(id, c.req.param('family'));
  return c.json({ ok: true });
});

/** Delete a workspace, its sites and all their data (owner only). */
teamRoutes.delete('/:team', async (c) => {
  const id = c.req.param('team');
  await teamAccess(c, id, 'owner');
  const body = await readJson<{ confirm: string; password?: string }>(c);
  const team = (await getTeam(id))!;
  if ((body?.confirm || '').trim() !== team.name) throw new HttpError(400, 'Type the workspace name to confirm.');
  await provePerson(c, currentUser(c), body?.password);
  try {
    await deleteTeam(id);
  } catch (e) {
    if (e instanceof EraseBlocked) throw new HttpError(409, e.message);
    throw e;
  }
  return c.json({ ok: true });
});
