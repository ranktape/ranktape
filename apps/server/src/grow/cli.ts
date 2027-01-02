import { Hono } from 'hono';
import { z } from 'zod';
import { createApiKey, ROLE_RANK, roleIn, teamsForUser } from '../auth/accounts';
import { isOurCli } from '../auth/ai-apps';
import { currentUser, principal, type AppEnv } from '../auth/middleware';
import { addSiteFor } from '../setup/routes';
import { parseDomain } from '../setup/check';
import { config } from '../config';
import { db, getSite } from '../db/app';
import { randomId, randomToken, sha256Hex } from '../lib/crypto';
import { clientIp, HttpError, readGeo, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { providerById } from '../revenue/providers';
import {
  applyChange,
  cleanPlan,
  OptionsBody,
  saveOptions,
  startingOptions,
  type Plan,
  type SetupOptions,
} from '../setup/options';
const TTL_MS = 10 * 60_000;
// No letters people confuse with each other.
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';

interface DeviceRow {
  device_hash: string;
  user_code: string;
  name: string;
  domain: string;
  status: 'pending' | 'approved' | 'denied';
  site_id: string | null;
  user_id: string | null;
  created_at: number;
  expires_at: number;
  plan: string;
  options: string;
  place: string;
}

const parse = <T>(text: string): T | null => {
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
};

/** "Sams-MacBook · Claude Code" → the computer, and the AI on it. */
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (code: string): string => {
  try {
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
};

function whoAsks(name: string): { computer: string; agent: string | null } {
  const [computer = name, agent] = name.split(' · ');
  return { computer, agent: agent && !isOurCli(agent) ? agent : null };
}

const cleanCode = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
const pretty = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

async function byCode(raw: string): Promise<DeviceRow | null> {
  const row = await db.get<DeviceRow>(
    'SELECT * FROM cli_devices WHERE user_code = ? AND expires_at > ?',
    cleanCode(raw),
    Date.now(),
  );
  return row ?? null;
}

export const cliRoutes = new Hono<AppEnv>();

/** Step 1: the CLI asks to be signed in. */
cliRoutes.post('/device', async (c) => {
  if (!limits.cliDevice.take(clientIp(c) || 'unknown'))
    throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const body = await readJson<{ name?: string; domain?: string; plan?: unknown }>(c);
  const device = `rtd_${randomToken(32)}`;
  const code = randomId(8, CODE_ALPHABET);
  const now = Date.now();
  const plan = cleanPlan(body?.plan);
  // Shown on the approval screen, the way Vercel and GitHub do: a request from a city you're not in is a
  // warning sign.
  const geo = readGeo(c.req.raw.headers, clientIp(c));
  const place = [geo.city, geo.country ? countryName(geo.country) : ''].filter(Boolean).join(', ');
  await db.run('DELETE FROM cli_devices WHERE expires_at < ?', now);
  await db.run(
    'INSERT INTO cli_devices (device_hash, user_code, name, domain, created_at, expires_at, plan, place) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    sha256Hex(device),
    code,
    String(body?.name ?? 'A computer')
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .slice(0, 80),
    String(body?.domain ?? '').slice(0, 200),
    now,
    now + TTL_MS,
    plan ? JSON.stringify(plan) : '',
    place.slice(0, 120),
  );
  return c.json({
    deviceCode: device,
    userCode: pretty(code),
    url: `${config.appUrl}/?connect-cli=${pretty(code)}`,
    interval: 2,
    expiresIn: TTL_MS / 1000,
  });
});

/**
 * Step 3: the CLI keeps asking. Once approved it gets a key, once. The key is only made at this moment, so
 * it's never stored in the clear.
 */
cliRoutes.post('/token', async (c) => {
  const ip = clientIp(c) || 'unknown';
  if (!limits.cliPoll.take(ip)) throw new HttpError(429, 'Slow down.');
  const body = await readJson<{ deviceCode?: string }>(c);
  const row = await db.get<DeviceRow>(
    'SELECT * FROM cli_devices WHERE device_hash = ?',
    sha256Hex(String(body?.deviceCode ?? '')),
  );
  if (!row || row.expires_at < Date.now() || row.status === 'denied') {
    if (row) await db.run('DELETE FROM cli_devices WHERE device_hash = ?', row.device_hash);
    return c.json({ error: 'This request was declined or has expired.' }, 410);
  }
  if (row.status !== 'approved' || !row.site_id || !row.user_id) return c.json({ status: 'pending' });
  await db.run('DELETE FROM cli_devices WHERE device_hash = ?', row.device_hash);
  const site = getSite(row.site_id);
  const role = site?.team_id ? await roleIn(site.team_id, row.user_id) : null;
  if (!site?.team_id || !role) return c.json({ error: 'You no longer have access to this site.' }, 410);
  const scope = ROLE_RANK[role] >= ROLE_RANK.admin ? 'write' : 'read';
  const { key } = await createApiKey(site.team_id, row.name, scope, row.user_id, site.id);
  return c.json({
    status: 'approved',
    token: key,
    site: { id: site.id, domain: site.domain },
    options: parse<SetupOptions>(row.options) ?? undefined,
  });
});

/** Step 2: the person, logged in, sees who is asking. */
cliRoutes.get('/device/:code', async (c) => {
  currentUser(c);
  if (!limits.cliLookup.take(clientIp(c) || 'unknown'))
    throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const row = await byCode(c.req.param('code'));
  if (!row || row.status !== 'pending')
    throw new HttpError(404, 'This code has expired, or has already been used. Run the command again.', 'not_found');
  const user = currentUser(c);
  // The command named a site that isn't in this account yet: approving can add it in one go.
  const wanted = row.domain ? parseDomain(row.domain) : null;
  const existing = wanted && !wanted.problem ? getSite(wanted.domain) : undefined;
  const mine = existing?.team_id ? Boolean(await roleIn(existing.team_id, user.id)) : false;
  const canAdd = Boolean(
    wanted &&
      !wanted.problem &&
      !existing &&
      (await teamsForUser(user.id)).some((t) => ROLE_RANK[t.role] >= ROLE_RANK.admin),
  );
  const plan = parse<Plan>(row.plan);
  return c.json({
    code: pretty(row.user_code),
    name: row.name,
    ...whoAsks(row.name),
    domain: row.domain,
    place: row.place || null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    canAdd,
    canAddOther: (await teamsForUser(user.id)).some((t) => ROLE_RANK[t.role] >= ROLE_RANK.admin),
    takenElsewhere: Boolean(existing && !mine),
    /** what setup would do, as the computer found it. Missing for a plain `connect` */
    plan: plan && { ...plan, payments: plan.payments?.map((p) => ({ ...p, name: providerById(p.id)?.name ?? p.id })) },
    options: startingOptions(plan),
  });
});

const Approve = z.object({
  site: z.string().min(1).max(200).optional(),
  add: z.boolean().optional(),
  /** when the computer didn't say which website, the person types it */
  domain: z.string().min(3).max(253).optional(),
  timezone: z.string().max(80).optional(),
  currency: z.string().max(3).optional(),
  /** what the AI may do, as chosen on the screen */
  options: OptionsBody.optional(),
});

cliRoutes.post('/device/:code/approve', async (c) => {
  const user = currentUser(c);
  const parsed = Approve.safeParse(await readJson(c));
  if (!parsed.success) throw new HttpError(400, 'Choose a site.');
  const row = await byCode(c.req.param('code'));
  if (!row || row.status !== 'pending')
    throw new HttpError(404, 'This code has expired, or has already been used. Run the command again.', 'not_found');
  const wanted = row.domain || parsed.data.domain || '';
  const site = parsed.data.add
    ? await addSiteFor(principal(c), { domain: wanted, timezone: parsed.data.timezone, currency: parsed.data.currency })
    : parsed.data.site
      ? getSite(parsed.data.site)
      : undefined;
  const role = site?.team_id ? await roleIn(site.team_id, user.id) : null;
  if (!site || !role) throw new HttpError(404, 'Site not found', 'not_found');
  if (ROLE_RANK[role] < ROLE_RANK.member)
    throw new HttpError(403, 'You need at least the member role to connect a computer.', 'forbidden');
  // What the AI may do. Only for a setup (the computer sent what it found); a plain `connect` has nothing to
  // choose.
  const plan = parse<Plan>(row.plan);
  let options: SetupOptions | null = null;
  if (plan) {
    options = applyChange(startingOptions(plan), parsed.data.options ?? {});
    // The command shown is the only one allowed, and only when the project named one.
    if (options.deploy && plan.deploy) options.deployCommand = plan.deploy;
    // Admins choose for the site, so the next run (or another computer) does the same. A member's choice is
    // for this run.
    if (ROLE_RANK[role] >= ROLE_RANK.admin) options = await saveOptions(site.id, options, user.name || user.email);
  }
  await db.run(
    "UPDATE cli_devices SET status = 'approved', site_id = ?, user_id = ?, options = ? WHERE device_hash = ?",
    site.id,
    user.id,
    options ? JSON.stringify(options) : '',
    row.device_hash,
  );
  return c.json({ ok: true, site: { id: site.id, domain: site.domain }, options });
});

cliRoutes.post('/device/:code/deny', async (c) => {
  currentUser(c);
  const row = await byCode(c.req.param('code'));
  if (row) await db.run("UPDATE cli_devices SET status = 'denied' WHERE device_hash = ?", row.device_hash);
  return c.json({ ok: true });
});
