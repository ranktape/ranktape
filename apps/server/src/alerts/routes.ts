import { Hono } from 'hono';
import { z } from 'zod';
import { personOnly, siteAccess, type AppEnv, type Ctx } from '../auth/middleware';
import { config } from '../config';
import { HttpError, readJson } from '../lib/http';
import { limits } from '../lib/ratelimit';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import {
  ALERT_KINDS,
  alertView,
  allowPlaces,
  createAlert,
  deleteAlert,
  getAlert,
  listAlerts,
  recentAlertEvents,
  testAlert,
  updateAlert,
  waitsForOwner,
  type Alert,
  type AlertInput,
} from './alerts';

function userId(c: Ctx): string | null {
  const p = c.get('principal');
  return p?.kind === 'user' ? p.user.id : p?.kind === 'oauth' ? p.grant.userId : null;
}

const kinds = () => Object.entries(ALERT_KINDS).map(([id, k]) => ({ id, label: k.label, about: k.about }));

/** A signed-in person, as opposed to a key or a connected AI. */
const isPerson = (c: Ctx): boolean => c.get('principal')?.kind === 'user';

/** Said to whoever added a place that now waits for the owner, so they can pass it on word for word. */
const waitNote = (site: { domain: string }, a: Alert): string | undefined =>
  waitsForOwner(a)
    ? `Nothing is sent to the new Slack, Discord or webhook address yet: a place added by an AI or a key is saved, and waits for the owner. Tell them: open ${config.appUrl}/?site=${encodeURIComponent(site.domain)}&view=alerts and press Allow.`
    : undefined;

export const alertRoutes = new Hono<AppEnv>();

alertRoutes.get('/:site/alerts', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  const [alerts, recent] = await Promise.all([listAlerts(site.id), recentAlertEvents(site.id)]);
  return c.json({ alerts: alerts.map(alertView), recent, kinds: kinds() });
});

/** Create an alert. Webhook destinations get a signing secret, shown only in this response. */
alertRoutes.post('/:site/alerts', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = (await readJson<AlertInput>(c)) ?? {};
  try {
    const { alert, secrets } = await createAlert(site, body, userId(c), isPerson(c));
    return c.json({ alert: alertView(alert), webhookSecrets: secrets, note: waitNote(site, alert) }, 201);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

alertRoutes.patch('/:site/alerts/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  const body = (await readJson<AlertInput>(c)) ?? {};
  try {
    const { alert, secrets } = await updateAlert(site, c.req.param('id'), body, isPerson(c));
    return c.json({ alert: alertView(alert), webhookSecrets: secrets, note: waitNote(site, alert) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

alertRoutes.delete('/:site/alerts/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!(await deleteAlert(site.id, c.req.param('id')))) throw new HttpError(404, 'Alert not found');
  return c.json({ ok: true });
});

/** "Allow": the owner says yes to the places an AI added. Only a person can. */
alertRoutes.post('/:site/alerts/:id/allow', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  personOnly(c, 'allow a new place to send alerts');
  const alert = await allowPlaces(site.id, c.req.param('id'));
  if (!alert) throw new HttpError(404, 'Alert not found');
  return c.json({ alert: alertView(alert) });
});

alertRoutes.post('/:site/alerts/:id/test', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'admin');
  if (!limits.heavy.take('alert-test:' + site.id))
    throw new HttpError(429, 'Please wait a minute before sending another test.');
  const a = await getAlert(site.id, c.req.param('id'));
  if (!a) throw new HttpError(404, 'Alert not found');
  const delivered = await testAlert(site, a);
  // Places still waiting for the owner are not sent to, so they don't count against the test. But a test that
  // reached nobody is not a pass.
  const open = a.channels.filter((ch) => ch.type === 'email' || !ch.pending);
  return c.json({
    ok: reachedAll(open, delivered),
    delivered,
    note: open.length < a.channels.length ? waitNote(site, a) : undefined,
  });
});

/**
 * Did a test reach everything it was sent to? The people an alert names are told by email and on their own
 * devices: either one arriving means they were reached. Every other place has to answer for itself.
 */
export function reachedAll(open: Array<{ type: string }>, delivered: string[]): boolean {
  if (!open.length) return false;
  const places = open.filter((ch) => ch.type !== 'email').length;
  const answered = delivered.filter((d) => d !== 'email' && d !== 'device').length;
  const people = open.length > places;
  return answered === places && (!people || delivered.includes('email') || delivered.includes('device'));
}

// AI tools

addTools(({ tool, access, principal }) => {
  tool(
    'list_alerts',
    { title: 'Alerts', description: 'Alerts set up for a site and the latest notifications they sent.' },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site, 'member');
      return {
        alerts: (await listAlerts(site.id)).map(alertView),
        recent: await recentAlertEvents(site.id, 20),
        kinds: kinds(),
      };
    },
  );

  tool(
    'create_alert',
    {
      title: 'Create alert',
      description: `Get notified when something happens (what can happen: see kind). Send to email (workspace members), or to a Slack or Discord webhook URL. A webhook the owner's alerts don't use yet is saved but waits until the owner presses Allow in RankTape (the answer says so in "note"); one already in use can be reused by its address, as the site's alerts show it.`,
      write: true,
    },
    {
      ...toolArgs.siteArg,
      kind: z.enum(Object.keys(ALERT_KINDS) as [keyof typeof ALERT_KINDS, ...Array<keyof typeof ALERT_KINDS>]).describe(
        Object.entries(ALERT_KINDS)
          .map(([k, v]) => `${k} (${v.about})`)
          .join(', '),
      ),
      name: z.string().max(80).optional().describe('A short name for the list of alerts'),
      config: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'goal {"goalId":"…"}, revenue {"minAmount":100}, traffic_spike {} (a line learned from the last 90 days: at most 1 false alarm a month) or numbers the owner chose {"own":true,"factor":3,"minVisitors":20}, report {"cadence":"daily","hour":9}',
        ),
      email: z.array(z.string().email()).max(10).optional().describe('Workspace members to email'),
      slack_webhook: z.string().url().optional().describe('A Slack incoming webhook address'),
      discord_webhook: z.string().url().optional().describe('A Discord webhook address'),
    },
    async (a) => {
      const { site } = await access(a.site, 'admin');
      const channels: AlertInput['channels'] = [];
      if (a.email?.length) channels.push({ type: 'email', to: a.email });
      if (a.slack_webhook) channels.push({ type: 'slack', url: a.slack_webhook });
      if (a.discord_webhook) channels.push({ type: 'discord', url: a.discord_webhook });
      const by =
        principal.kind === 'user' ? principal.user.id : principal.kind === 'oauth' ? principal.grant.userId : null;
      try {
        // Over MCP it is always an AI asking, whoever it is signed in as.
        const { alert } = await createAlert(
          site,
          { kind: a.kind, name: a.name, config: a.config, channels },
          by,
          false,
        );
        return { alert: alertView(alert), note: waitNote(site, alert) };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );
});
