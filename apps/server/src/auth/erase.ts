import { db, reloadSites } from '../db/app';
import { purgeAnalytics, purgeAppData } from '../sites/purge';
import { clearKeyCache, forgetRoles, forgetSessions, getTeam, listMembers, teamsForUser, type User } from './accounts';

export class EraseBlocked extends Error {}

export async function deleteTeam(teamId: string): Promise<void> {
  const team = await getTeam(teamId);
  if (!team) return;
  const sites = await db.all<{ id: string }>('SELECT id FROM sites WHERE team_id = ?', teamId);
  await db.together([
    ['UPDATE sites SET deleted_at = ? WHERE team_id = ? AND deleted_at IS NULL', Date.now(), teamId],
    ['DELETE FROM oauth_tokens WHERE team_id = ?', teamId],
    ['DELETE FROM oauth_codes WHERE team_id = ?', teamId],
    ['DELETE FROM usage WHERE team_id = ?', teamId],
    ['DELETE FROM teams WHERE id = ?', teamId],
  ]);
  forgetRoles();
  await reloadSites();
  clearKeyCache();
  await Promise.all(sites.map((s) => purgeAppData(s.id)));
  for (const s of sites)
    void purgeAnalytics(s.id).catch((e) => console.error('[erase] analytics purge', s.id, (e as Error).message));
}

export async function deleteAccount(user: User): Promise<void> {
  const teams = await Promise.all(
    (await teamsForUser(user.id)).map(async (t) => ({ ...t, members: await listMembers(t.id) })),
  );
  for (const t of teams) {
    const owners = t.members.filter((m) => m.role === 'owner').length;
    if (t.role === 'owner' && owners === 1 && t.members.length > 1) {
      throw new EraseBlocked(
        `You are the only owner of "${t.name}". Make another member an owner, or delete that workspace first.`,
      );
    }
  }
  for (const t of teams) if (t.members.length === 1) await deleteTeam(t.id);
  await db.together([
    ['DELETE FROM auth_tokens WHERE user_id = ? OR email = ?', user.id, user.email],
    ['DELETE FROM oauth_tokens WHERE user_id = ?', user.id],
    ['DELETE FROM oauth_codes WHERE user_id = ?', user.id],
    ['UPDATE api_keys SET revoked_at = ? WHERE created_by = ? AND revoked_at IS NULL', Date.now(), user.id],
    ['DELETE FROM invites WHERE email = ? AND accepted_at IS NULL', user.email],
    ['DELETE FROM site_looks WHERE user_id = ?', user.id],
    ['DELETE FROM push_devices WHERE user_id = ?', user.id],
    ['DELETE FROM user_days WHERE user_id = ?', user.id],
    ['DELETE FROM user_screens WHERE user_id = ?', user.id],
    ['DELETE FROM user_feel WHERE user_id = ?', user.id],
    ['DELETE FROM key_shares WHERE user_id = ?', user.id],
    ['DELETE FROM passkey_keys WHERE user_id = ?', user.id],
    ['DELETE FROM users WHERE id = ?', user.id],
  ]);
  forgetSessions(user.id);
  forgetRoles();
  clearKeyCache();
}
