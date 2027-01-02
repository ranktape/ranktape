import { Hono } from 'hono';
import { config } from '../config';
import { db, findSite, getSite, updateSite, type Site } from '../db/app';
import { ctx } from '../api/routes';
import { countedBefore, firstVisitAt } from '../api/stats';
import { ROLE_RANK } from '../auth/accounts';
import { personOnly, type AppEnv } from '../auth/middleware';
import { randomToken } from '../lib/crypto';
import { anonName } from '../lib/names';
import { getProfile } from '../ingest/identity';
import { HttpError, readJson } from '../lib/http';
import { tell } from '../lib/fellback';
import { RateLimiter } from '../lib/ratelimit';
import { publish } from '../live/live';
import { waitingOnOwner } from '../ops/endpoints';
import { recordPayment, removePayment, revenueReport, type RecordResult } from './attribution';
import {
  deleteIntegration,
  getIntegration,
  integrationFor,
  integrationSecret,
  integrationTestSecret,
  listIntegrations,
  markIntegration,
  saveIntegration,
  setIntegrationStatus,
  type Integration,
} from './integrations';
import { notePing, storeView, unlinkStore } from './woo-connect';
import {
  OWNER_CHOSEN_SECRET,
  PROVIDERS,
  TEST_SECRET_WE_MAKE,
  isTestEvent,
  looksLikeApiKey,
  providerById,
  readsEvent,
  type PaymentEvent,
  type Provider,
} from './providers';

const MAX_WEBHOOK_BYTES = 1_000_000;
const webhookLimit = new RateLimiter(300, 10);

/** Tells every open dashboard straight away, so a connection made by an agent shows up the same second. */
export function announceIntegration(siteId: string, provider: string): void {
  publish(siteId, 'setup', { type: 'integration', provider, at: Date.now() });
}

export function webhookUrl(i: Pick<Integration, 'id' | 'provider'>): string {
  return `${config.appUrl}/api/webhooks/${i.provider}/${i.id}`;
}

/**
 * Where the owner finishes connecting a payment company, in the dashboard: the secret is shown there, never
 * to an AI.
 */
export const paymentSheetUrl = (domain: string, provider: string): string =>
  `${config.appUrl}/?site=${encodeURIComponent(domain)}&view=settings&tab=payments&pay=${encodeURIComponent(provider)}`;

function setupSteps(
  providerId: string,
  url: string,
  secret: 'shown' | 'in-dashboard' | 'paste',
  sheet: string,
): string[] {
  const p = providerById(providerId)!;
  const steps = [
    `In ${p.name}, add a webhook endpoint with this URL: ${url}`,
    `Choose these events: ${p.setup.events.join(', ')}`,
  ];
  steps.push(
    secret === 'shown'
      ? `Use the ${p.setup.secretLabel} shown here`
      : secret === 'in-dashboard'
        ? `The owner copies the ${p.setup.secretLabel} from RankTape, signed in, here: ${sheet}`
        : `Copy the ${p.setup.secretLabel} and paste it here`,
  );
  steps.push(p.setup.refHow);
  return steps;
}

/**
 * A secret we make for a webhook the owner adds by hand. It says its mode, so a test one pasted in live mode
 * stands out.
 */
export const makeSecret = (mode: 'live' | 'test'): string => `${mode}-${randomToken(24)}`;

/** The one fix for a delivery that was turned away, in plain words. */
function turnedAway(p: Provider, signed: boolean): string {
  if (!signed) {
    return p.id === 'razorpay'
      ? `A payment from Razorpay was turned away: it came without a signature, so the Secret box in Razorpay's webhook is empty. ${p.setup.secretFix}`
      : `An event was turned away: it came without ${p.name}'s signature. If you just added the webhook in ${p.name}, check it has the address and secret from RankTape.`;
  }
  return `A payment from ${p.name} was turned away: its secret doesn't match the one in RankTape. ${p.setup.secretFix ?? `Copy the ${p.setup.secretLabel} from the webhook in ${p.name} again and paste it here.`}`;
}

/**
 * An event that arrived signed, but isn't one we read: the owner picked other events. The fix names the ones
 * to tick.
 */
function ignoredFix(p: Provider, event: string): string {
  return `${p.name} sent ${event}, which isn't a sale. In ${p.name}'s webhook, tick ${p.setup.events.join(', ')}.`;
}

export function integrationView(i: Integration) {
  const p = providerById(i.provider);
  return {
    id: i.id,
    provider: i.provider,
    name: p?.name ?? i.provider,
    status: i.status,
    /**
     * our side is set up: the secret is saved and nothing has gone wrong. It says nothing about the payment
     * company
     */
    connected: i.status === 'ok' || (i.has_secret && i.status !== 'error'),
    receiving: i.status === 'ok',
    has_secret: i.has_secret,
    /** a second secret for the payment company's test-mode webhook: what it signs is a test and never counts */
    has_test_secret: i.has_test_secret,
    /** only the test webhook is set up: test events arrive, no sale can */
    test_only: !i.has_secret && i.has_test_secret,
    /** the last test event, with what it would have been: proof it works, never counted */
    last_test: lastTest(i.config.lastTest),
    /** a signed event that isn't a sale arrived last, and what to tick instead */
    ignored: ignoredView(i),
    /** we made this secret, so the owner can see it again in the dashboard (never an AI) */
    secret_we_made: Boolean(i.config.generated),
    /** a WooCommerce store linked in one click: we made its webhooks with the key it gave us (never shown) */
    store: storeView(i),
    /** since when we have been waiting to hear from the payment company (the secret was saved) */
    waiting_since: i.has_secret ? Number(i.config.secretAt) || i.updated_at : null,
    webhook_url: p ? webhookUrl(i) : undefined,
    last_event_at: i.last_event_at,
    /** the payment company tried to send something before the secret was saved */
    last_attempt_at: Number(i.config.lastAttemptAt) || null,
    events_received: i.events_received,
    test_events: i.test_events,
    last_error: i.last_error,
    last_error_at: i.last_error_at,
    created_at: i.created_at,
  };
}

function lastTest(
  v: unknown,
): { at: number; event: string | null; amount: number | null; currency: string | null } | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as Record<string, unknown>;
  return {
    at: Number(t.at) || 0,
    event: typeof t.event === 'string' ? t.event : null,
    amount: typeof t.amount === 'number' ? t.amount : null,
    currency: typeof t.currency === 'string' ? t.currency : null,
  };
}

function ignoredView(i: Integration): { event: string; at: number; fix: string } | null {
  const v = i.config.ignored as { event?: unknown; at?: unknown } | undefined;
  const p = providerById(i.provider);
  if (!p || !v || typeof v.event !== 'string') return null;
  // A sale since then means the right event is ticked too.
  if (i.events_received > 0 && (i.last_event_at ?? 0) > Number(v.at)) return null;
  return { event: v.event, at: Number(v.at) || 0, fix: ignoredFix(p, v.event) };
}

// Webhooks (public; every request must carry a valid signature)

/**
 * A secret saved, but sealed with an APP_SECRET this server no longer has: only the owner can fix it, by
 * pasting it again.
 */
const cantOpen = (p: { name: string; setup: { secretLabel: string } }) =>
  `We can't open the saved ${p.setup.secretLabel.charAt(0).toLowerCase()}${p.setup.secretLabel.slice(1)} any more, so payments would be turned away. Paste it again from ${p.name}.`;

/**
 * Is this connection really able to receive payments? Sends one signed event to the public webhook address,
 * the way the payment company will: from outside, through the front door, past the signature check with the
 * saved secret. What it can't tell is whether the webhook exists on the payment company's side. Records
 * nothing.
 */
export async function proveConnection(
  i: Integration,
  send: typeof fetch = fetch,
): Promise<{ ok: boolean; problem?: string }> {
  const provider = providerById(i.provider);
  if (!provider) return { ok: false, problem: 'That payment company is no longer supported.' };
  const liveSecret = await integrationSecret(i.id);
  // Saved, but sealed with an APP_SECRET this server no longer has: only pasting it again fixes it.
  if (!liveSecret && i.has_secret) return { ok: false, problem: cantOpen(provider) };
  // Only the test webhook set up so far: prove that one.
  const secret = liveSecret ?? (i.has_test_secret ? await integrationTestSecret(i.id) : null);
  if (!secret)
    return {
      ok: false,
      problem: i.has_test_secret
        ? cantOpen(provider)
        : `The ${provider.setup.secretLabel} from ${provider.name} isn't saved yet, so payments would be turned away.`,
    };
  const raw = JSON.stringify({ ranktape_self_check: true });
  const url = config.trial ? `http://127.0.0.1:${config.port}/api/webhooks/${i.provider}/${i.id}` : webhookUrl(i);
  try {
    const res = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...provider.sign(raw, secret, Date.now()) },
      body: raw,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    const answer = (await res.json().catch(() => null)) as { self_check?: boolean } | null;
    if (res.ok && answer?.self_check) return { ok: true };
    return {
      ok: false,
      problem: `The webhook address answered with an error (${res.status}), so ${provider.name} would be turned away too.`,
    };
  } catch (e) {
    tell('[revenue] reaching our own webhook address from outside', provider.name, e);
    return {
      ok: false,
      problem: `The webhook address can't be reached from the internet right now, so ${provider.name} couldn't reach it either.`,
    };
  }
}

export const webhookRoutes = new Hono();

/**
 * Whether a webhook address still leads somewhere. An earlier setup can leave a webhook at the payment
 * company that now points at nothing (the website was removed and added again); the CLI asks here before it
 * removes one of ours. Reads only, and says nothing beyond yes or no.
 */
webhookRoutes.get('/:provider/:id', async (c) => {
  const integration = await getIntegration(c.req.param('id'));
  const connected = Boolean(
    integration && integration.provider === c.req.param('provider') && (await findSite(integration.site_id)),
  );
  return c.json({ connected }, connected ? 200 : 404);
});

webhookRoutes.post('/:provider/:id', async (c) => {
  const provider = providerById(c.req.param('provider'));
  const integration = await getIntegration(c.req.param('id'));
  if (!provider || !integration || integration.provider !== provider.id)
    return c.json({ error: 'Unknown webhook' }, 404);
  const site = await findSite(integration.site_id);
  if (!site) return c.json({ error: 'This site was removed' }, 410);
  if (!webhookLimit.take(integration.id)) return c.json({ error: 'Slow down' }, 429);
  if (Number(c.req.header('content-length') || 0) > MAX_WEBHOOK_BYTES) return c.json({ error: 'Too large' }, 413);
  const raw = await c.req.text();
  if (raw.length > MAX_WEBHOOK_BYTES) return c.json({ error: 'Too large' }, 413);

  // WooCommerce pings a new webhook with an unsigned "webhook_id=…" body, and keeps re-pinging until one
  // succeeds. It carries no data; for a store linked in one click, it's written down as the store reaching
  // us.
  const ping = provider.id === 'woocommerce' ? /^webhook_id=(\d{1,12})$/.exec(raw.trim()) : null;
  if (ping) {
    await notePing(integration, Number(ping[1]));
    return c.json({ ok: true, ping: true });
  }

  const [secret, testSecret] = await Promise.all([
    integrationSecret(integration.id),
    integration.has_test_secret ? integrationTestSecret(integration.id) : null,
  ]);
  const now = Date.now();
  // No secret yet: ask the provider to retry later (they retry for hours to days), so nothing is lost. We
  // can't read it, but now the owner can be told that the webhook exists and that a sale is waiting for them.
  // A live secret saved but sealed with an APP_SECRET this server no longer has: every real sale is turned
  // away, so even a connection that worked shows the error, instead of "Connected" or waiting for a secret
  // that is already there. Pasting it again starts over (saveIntegration). A test secret that can't be opened
  // never marks the live one broken.
  const liveSealed = !secret && integration.has_secret;
  if (liveSealed) await setIntegrationStatus(integration.id, 'error', cantOpen(provider), now);
  if (!secret && !testSecret) {
    if (now - Number(integration.config.lastAttemptAt ?? 0) > 60_000) {
      await saveIntegration(site.id, provider.id, { config: { lastAttemptAt: now } });
      announceIntegration(site.id, provider.id);
    }
    waitingOnOwner(c.req.raw);
    return c.json({ error: 'Finish the setup in RankTape: paste the signing secret.' }, 503);
  }
  const headers = c.req.raw.headers;
  // Signed with the live secret: a real sale. With the test one: the company's test mode, which never counts.
  const live = Boolean(secret && provider.verify(headers, raw, secret, now));
  const signedAsTest = !live && Boolean(testSecret && provider.verify(headers, raw, testSecret, now));
  if (!live && !signedAsTest && liveSealed) {
    // Most likely a real sale, signed with the live secret we can't open: ask the company to retry, so it
    // isn't lost once the owner pastes the secret again. The connection already says so (above).
    waitingOnOwner(c.req.raw);
    return c.json({ error: cantOpen(provider) }, 503);
  }
  if (!live && !signedAsTest) {
    await markIntegration(
      integration.id,
      { ok: false, error: turnedAway(provider, Boolean(headers.get(provider.signedBy))) },
      now,
    );
    announceIntegration(site.id, provider.id);
    return c.json({ error: 'Invalid signature' }, 401);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Expected JSON' }, 400);
  }

  if ((body as { ranktape_self_check?: unknown } | null)?.ranktape_self_check === true)
    return c.json({ ok: true, self_check: true });

  const event = provider.eventOf(body, headers);
  if (signedAsTest || isTestEvent(provider.id, body)) {
    // What it would have been, so the owner sees their own test payment arrive. Nothing is recorded.
    let shown: PaymentEvent | undefined;
    try {
      shown = provider.parse(body, headers, now).find((e) => e.kind !== 'link');
    } catch (e) {
      console.error('[webhook] a test event could not be read', provider.id, site.domain, (e as Error).message);
    }
    await saveIntegration(
      site.id,
      provider.id,
      {
        config: {
          lastTest: {
            at: now,
            event: event ?? null,
            amount: shown ? (shown.kind === 'refund' ? -shown.amount : shown.amount) : null,
            currency: shown?.currency ?? null,
          },
        },
      },
      now,
    );
    await markIntegration(integration.id, { ok: true, test: true }, now);
    // The test works, but real sales are still turned away until the live secret is pasted again: keep saying
    // so.
    if (liveSealed) await setIntegrationStatus(integration.id, 'error', cantOpen(provider), now);
    announceIntegration(site.id, provider.id);
    return c.json({
      ok: true,
      test: true,
      note: 'Test event received. It never counts. Live payments will be recorded.',
    });
  }

  let events: PaymentEvent[];
  try {
    events = provider.parse(body, headers, now);
  } catch (e) {
    await markIntegration(
      integration.id,
      { ok: false, error: `Could not read the event: ${(e as Error).message}` },
      now,
    );
    announceIntegration(site.id, provider.id);
    return c.json({ ok: true, ignored: true });
  }
  if (!events.length && event && !readsEvent(provider, event)) {
    // Signed, so the connection works, but it's not an event we read: the owner ticked another one. Say which
    // to tick.
    await saveIntegration(site.id, provider.id, { config: { ignored: { event: event.slice(0, 80), at: now } } }, now);
    await markIntegration(integration.id, { ok: true, sale: false }, now);
    announceIntegration(site.id, provider.id);
    return c.json({ ok: true, ignored: event });
  }
  const results: RecordResult[] = [];
  try {
    for (const ev of events) {
      if (!ev.txId || !(ev.amount >= 0) || !/^[A-Z]{3}$/.test(ev.currency)) continue;
      results.push(await recordPayment(site, provider.id, ev));
    }
  } catch (e) {
    // Storage hiccup: a 500 makes the provider retry; duplicates are ignored on retry.
    console.error('[webhook]', provider.id, site.domain, (e as Error).message);
    return c.json({ error: 'Temporary error, please retry' }, 500);
  }
  await markIntegration(integration.id, { ok: true, sale: events.some((e) => e.kind !== 'link') }, now);
  announceIntegration(site.id, provider.id);
  return c.json({ ok: true, events: results.length, results });
});

// Site revenue: integrations, report, payments API (authenticated; mounted at /api/sites)

export const revenueRoutes = new Hono<AppEnv>();

export async function syncRevenueSource(site: Site): Promise<void> {
  const payments = (await listIntegrations(site.id)).filter((i) => providerById(i.provider) && i.has_secret);
  const want = payments.length ? 'server' : 'client';
  // Server-side payments are the source of truth once connected; browser "revenue" calls become plain events
  // (no double counting).
  if ((site.settings.revenueSource ?? 'client') !== want)
    await updateSite(site.id, { settings: { ...site.settings, revenueSource: want } });
}

revenueRoutes.get('/:site/integrations', async (c) => {
  const x = await ctx(c);
  const list = (await listIntegrations(x.site.id)).filter((i) => providerById(i.provider));
  // Anyone who can see this site can already see what's connected (see /revenue). Webhook addresses and setup
  // details are for admins.
  if (ROLE_RANK[x.role] < ROLE_RANK.admin) {
    return c.json({
      integrations: list.map((i) => ({ provider: i.provider, status: i.status })),
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name })),
    });
  }
  return c.json({
    integrations: list.map(integrationView),
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      events: p.setup.events,
      secretLabel: p.setup.secretLabel,
      refHow: p.setup.refHow,
      weCanGenerateSecret: OWNER_CHOSEN_SECRET.has(p.id),
      testWebhook: TEST_SECRET_WE_MAKE.has(p.id),
    })),
    revenueSource: x.site.settings.revenueSource ?? 'client',
  });
});

/**
 * Connect a provider. Call once without a secret to get the webhook URL, then again with the secret the
 * provider shows (the URL never changes). For providers where you choose the secret, pass generate: true and
 * we create a strong one for you to paste there.
 */
revenueRoutes.post('/:site/integrations', async (c) => {
  const x = await ctx(c, 'admin');
  const body = await readJson<{ provider?: string; secret?: string; testSecret?: string; generate?: boolean }>(c);
  const provider = providerById(String(body?.provider ?? ''));
  if (!provider) throw new HttpError(400, `Choose a provider: ${PROVIDERS.map((p) => p.id).join(', ')}`);
  let secret = typeof body?.secret === 'string' ? body.secret.trim() : undefined;
  // The secret of the company's test-mode (sandbox) webhook: what it signs is shown as a test and never
  // counts.
  let testSecret = typeof body?.testSecret === 'string' ? body.testSecret.trim() : undefined;
  const had = await integrationFor(x.site.id, provider.id);
  let made = false;
  if (!secret && !testSecret && body?.generate) {
    if (!OWNER_CHOSEN_SECRET.has(provider.id))
      throw new HttpError(
        400,
        `${provider.name} creates the secret for you: copy it from ${provider.name} after adding the URL.`,
      );
    // Asking again keeps the ones already made, so a webhook the owner already saved in the company keeps
    // working.
    if (!had?.has_secret) secret = makeSecret('live');
    if (TEST_SECRET_WE_MAKE.has(provider.id) && !had?.has_test_secret) testSecret = makeSecret('test');
    made = Boolean(secret || testSecret) || Boolean(had?.config.generated);
  }
  for (const v of [secret, testSecret]) {
    if (v !== undefined && v !== '' && (v.length < 8 || v.length > 500))
      throw new HttpError(400, 'That secret looks too short. Copy the whole value.');
    if (v && looksLikeApiKey(v))
      throw new HttpError(
        400,
        `That looks like an API key, so it wasn't saved. RankTape doesn't need it here. Copy the ${provider.setup.secretLabel.replace(/^W/, 'w')} from the webhook in ${provider.name} instead.`,
      );
  }
  const pasted = Boolean((secret || testSecret) && !made);
  const integration = await saveIntegration(x.site.id, provider.id, {
    ...(secret ? { secret } : {}),
    ...(testSecret ? { testSecret } : {}),
    config: made ? { generated: true } : pasted ? { generated: false } : {},
  });
  await syncRevenueSource(getSite(x.site.id)!);
  announceIntegration(x.site.id, provider.id);
  const url = webhookUrl(integration);
  const sheet = paymentSheetUrl(x.site.domain, provider.id);
  // A secret we made is shown to the person signed in, never to an AI or a key: it would sit in a chat. The
  // AI sends the owner to the dashboard, where it's shown (GET …/secret).
  const person = c.get('principal')?.kind === 'user';
  const shown = made && person ? await secretsWeMade(integration) : null;
  // With a secret saved, say right away whether it works, so nobody has to wait for a sale to find out.
  const proof = pasted ? await proveConnection(integration) : null;
  return c.json(
    {
      integration: integrationView(integration),
      webhookUrl: url,
      ...(shown ? { secret: shown.secret ?? undefined, testSecret: shown.testSecret ?? undefined } : {}),
      ...(made && !person ? { owner_can_finish_here: sheet } : {}),
      steps: setupSteps(provider.id, url, made ? (person ? 'shown' : 'in-dashboard') : 'paste', sheet),
      ...(proof ? { working: proof.ok, problem: proof.problem } : {}),
    },
    201,
  );
});

async function secretsWeMade(i: Integration): Promise<{ secret: string | null; testSecret: string | null }> {
  const [secret, testSecret] = await Promise.all([
    integrationSecret(i.id),
    i.has_test_secret ? integrationTestSecret(i.id) : null,
  ]);
  return { secret, testSecret };
}

/**
 * The secrets we made for a webhook the owner adds by hand (Razorpay, Lemon Squeezy, WooCommerce), shown
 * again to the person signed in: losing the page must not mean starting over. Never to an AI or a key; never
 * a secret the payment company made (that one is theirs to show).
 */
revenueRoutes.get('/:site/integrations/:id/secret', async (c) => {
  const x = await ctx(c, 'admin');
  personOnly(c, 'see a webhook secret');
  const i = await getIntegration(c.req.param('id'));
  if (!i || i.site_id !== x.site.id) throw new HttpError(404, 'Not found');
  const p = providerById(i.provider);
  if (!p || !i.config.generated)
    throw new HttpError(404, `This secret came from ${p?.name ?? i.provider}. Copy it there.`);
  c.header('Cache-Control', 'no-store');
  return c.json(await secretsWeMade(i));
});

revenueRoutes.post('/:site/integrations/:id/test', async (c) => {
  const x = await ctx(c, 'admin');
  const integration = await getIntegration(c.req.param('id'));
  if (!integration || integration.site_id !== x.site.id) throw new HttpError(404, 'Not found');
  return c.json(await proveConnection(integration));
});

revenueRoutes.delete('/:site/integrations/:id', async (c) => {
  const x = await ctx(c, 'admin');
  const gone = await getIntegration(c.req.param('id'));
  // Webhooks we made in a store come out with the connection.
  if (gone && gone.site_id === x.site.id) await unlinkStore(gone);
  if (!(await deleteIntegration(x.site.id, c.req.param('id')))) throw new HttpError(404, 'Not found');
  await syncRevenueSource(getSite(x.site.id)!);
  if (gone) announceIntegration(x.site.id, gone.provider);
  return c.json({ ok: true });
});

revenueRoutes.get('/:site/revenue', async (c) => {
  const x = await ctx(c);
  const held = countedBefore(await firstVisitAt(x.site), x.period)
    ? { from: x.period.prevFrom.getTime(), to: x.period.prevTo.getTime() }
    : undefined;
  const [all, report] = await Promise.all([
    listIntegrations(x.site.id),
    revenueReport(x.site, x.period.from.getTime(), x.period.to.getTime(), held),
  ]);
  const integrations = all.filter((i) => providerById(i.provider));
  // Outside the team, money is totals only: no single payment, and nothing about how payments are connected.
  const guest = Boolean(c.get('guest'));
  return c.json({
    ...report,
    recent: guest ? [] : report.recent,
    source: x.site.settings.revenueSource ?? 'client',
    connected: guest
      ? []
      : integrations.map((i) => {
          const v = integrationView(i);
          return {
            provider: i.provider,
            name: v.name,
            status: i.status,
            last_event_at: i.last_event_at,
            receiving: v.receiving,
            sales: i.events_received,
            waiting_since: v.waiting_since,
            has_secret: i.has_secret,
            problem: i.status === 'error' ? i.last_error : null,
            tested_at: v.last_test?.at ?? null,
            ignored: v.ignored?.fix ?? null,
          };
        }),
  });
});

/**
 * Every payment with who made it and where they came from: the visit it came from (place, device, the page
 * that sent them), and the customer's money in all. ?source= or ?channel= lists one source's payments
 * ("Unattributed": none). Any detail of the visit lists only its payments too (?country=CH,
 * ?entry_path=/pricing; empty: payments without it), the same money a dashboard row shows, since a payment's
 * report row is built from that visit (attribution.ts).
 */
revenueRoutes.get('/:site/payments', async (c) => {
  const x = await ctx(c, 'member');
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query('offset')) || 0, 0);
  const source = c.req.query('source');
  const channel = c.req.query('channel');
  const only = [
    // Payments not tied to a visit are filed as "Unattributed" (older ones have no source at all).
    source === undefined
      ? ''
      : source === 'Unattributed'
        ? " AND (p.source IS NULL OR p.source = 'Unattributed')"
        : ' AND p.source = ?',
    channel === undefined
      ? ''
      : channel === 'unattributed'
        ? " AND (p.channel IS NULL OR p.channel = 'unattributed')"
        : ' AND p.channel = ?',
  ].join('');
  const args = [
    source !== undefined && source !== 'Unattributed' ? [source] : [],
    channel !== undefined && channel !== 'unattributed' ? [channel] : [],
  ].flat();
  const by = TOUCH_FILTERS.flatMap((k) => {
    const v = c.req.query(k);
    return v === undefined ? [] : [[k, v] as const];
  });
  // The visit is kept as written (JSON text), so those are matched here, over the period's payments.
  const wide = by.length > 0;
  const rows = await db.all<PaymentListRow>(
    `SELECT p.provider, p.tx_id, p.kind, p.name, p.amount, p.currency, p.amount_site, p.at, p.channel, p.source, p.attributed,
            (p.customer_id IS NOT NULL)::int AS has_customer, p.visitor_id, p.session_id, p.touch,
            c.payments AS customer_payments, round((c.total - c.refunds)::numeric, 2) AS customer_total, c.first_paid_at
       FROM payments p LEFT JOIN customers c ON c.site_id = p.site_id AND c.provider = p.provider AND c.customer_id = p.customer_id
      WHERE p.site_id = ? AND p.kind IN ('payment', 'renewal', 'refund') AND p.at >= ? AND p.at < ?${only}
      ORDER BY p.at DESC LIMIT ? OFFSET ?`,
    x.site.id,
    x.period.from.getTime(),
    x.period.to.getTime(),
    ...args,
    wide ? 5000 : limit,
    wide ? 0 : offset,
  );
  const kept = wide
    ? rows
        .filter((p) => {
          const t = touchOf(p.touch);
          return by.every(([k, v]) => (typeof t[k] === 'string' ? t[k] : '') === v);
        })
        .slice(offset, offset + limit)
    : rows;
  return c.json({ payments: kept.map(listed), currency: x.site.currency, limit, offset });
});

/**
 * One payment, and who made it: the visit it came from, the customer's money in all, and who they are when
 * the site said.
 */
revenueRoutes.get('/:site/payments/:provider/:tx', async (c) => {
  const x = await ctx(c, 'member');
  const p = await db.get<PaymentListRow & { customer_id: string | null; original_tx: string | null }>(
    `SELECT p.provider, p.tx_id, p.kind, p.name, p.amount, p.currency, p.amount_site, p.at, p.channel, p.source, p.attributed,
            (p.customer_id IS NOT NULL)::int AS has_customer, p.visitor_id, p.session_id, p.touch, p.customer_id, p.original_tx,
            c.payments AS customer_payments, round((c.total - c.refunds)::numeric, 2) AS customer_total, c.first_paid_at
       FROM payments p LEFT JOIN customers c ON c.site_id = p.site_id AND c.provider = p.provider AND c.customer_id = p.customer_id
      WHERE p.site_id = ? AND p.provider = ? AND p.tx_id = ? AND p.kind IN ('payment', 'renewal', 'refund')`,
    x.site.id,
    c.req.param('provider'),
    c.req.param('tx'),
  );
  if (!p) throw new HttpError(404, 'Payment not found', 'not_found');
  const row = listed(p);
  const profile = row.user_id ? await getProfile(x.site.id, row.user_id) : null;
  return c.json({
    ...row,
    // The provider's own pages for this payment and customer (Stripe's ids are the ones its dashboard uses).
    links: p.provider === 'stripe' ? stripeLinks(p.tx_id, p.customer_id) : {},
    // Who bought, locked: the owner's browser opens it.
    box: profile?.box ?? '',
    roles: profile?.roles ?? [],
    refund_of: p.original_tx,
  });
});

/**
 * Record a payment from your own backend (any provider, or none): a write API key is enough. POST
 * /api/sites/:site/payments {txId, amount, currency, ref?, email?, customerId?, kind?, at?, product?,
 * subscriptionId?, originalTxId?}
 */
revenueRoutes.post('/:site/payments', async (c) => {
  const x = await ctx(c, 'admin');
  const b = await readJson<Record<string, unknown>>(c);
  if (!b) throw new HttpError(400, 'Send JSON');
  const txId = String(b.txId ?? b.tx_id ?? '').trim();
  const amount = Number(b.amount);
  const currency = String(b.currency ?? x.site.currency).toUpperCase();
  const kind = (b.kind ?? 'payment') as PaymentEvent['kind'];
  const at = b.at ? (typeof b.at === 'number' ? b.at : Date.parse(String(b.at))) : Date.now();
  if (!txId || txId.length > 120)
    throw new HttpError(400, 'txId is required (your order or payment id, unique per payment).');
  if (!(amount > 0 && amount < 1e9))
    throw new HttpError(400, 'amount must be a positive number in major units (29.99, not 2999).');
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'currency must be a 3-letter code like USD or INR.');
  if (!['payment', 'renewal', 'refund'].includes(kind)) throw new HttpError(400, 'kind is payment, renewal or refund.');
  if (!Number.isFinite(at) || at > Date.now() + 86_400_000 || at < Date.now() - 400 * 86_400_000)
    throw new HttpError(400, 'at must be a date within the last 400 days.');
  const s = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const ev: PaymentEvent = {
    kind,
    txId: `api:${txId}`,
    amount,
    currency,
    at,
    ref: s(b.ref, 80),
    email: s(b.email, 254),
    customerId: s(b.customerId ?? b.customer_id, 120),
    product: s(b.product, 120),
    subscriptionId: s(b.subscriptionId ?? b.subscription_id, 120),
    originalTxIds: s(b.originalTxId ?? b.original_tx_id, 120)
      ? [`api:${s(b.originalTxId ?? b.original_tx_id, 120)}`]
      : undefined,
  };
  return c.json(await recordPayment(x.site, 'api', ev), 201);
});

/** Remove a payment (e.g. a test purchase) from every report. */
revenueRoutes.delete('/:site/payments/:provider/:tx', async (c) => {
  const x = await ctx(c, 'admin');
  const provider = c.req.param('provider');
  const tx = c.req.param('tx');
  if (!(await removePayment(x.site, provider, tx))) throw new HttpError(404, 'Payment not found');
  return c.json({ ok: true });
});

interface PaymentListRow {
  provider: string;
  tx_id: string;
  kind: string;
  name: string;
  amount: number;
  currency: string;
  amount_site: number;
  at: number;
  channel: string | null;
  source: string | null;
  attributed: string;
  has_customer: number;
  visitor_id: string | null;
  session_id: string | null;
  touch: string | null;
  customer_payments: number | null;
  customer_total: number | null;
  first_paid_at: number | null;
}

/** The visit a payment came from, in the words the dashboard shows (never the raw stored row). */
const TOUCH_FIELDS = [
  'country',
  'region',
  'city',
  'device',
  'browser',
  'os',
  'entry_path',
  'referrer_host',
  'referrer_path',
  'utm_campaign',
  'utm_term',
  'ai_engine',
  'via',
  'link_id',
  'user_id',
] as const;

/** What a payment can be listed by: the visit details its report row carries. */
const TOUCH_FILTERS = [
  'country',
  'region',
  'city',
  'device',
  'browser',
  'os',
  'entry_path',
  'referrer_host',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ai_engine',
  'via',
  'link_id',
] as const;

function touchOf(raw: string | null): Record<string, unknown> {
  try {
    const t = raw ? (JSON.parse(raw) as unknown) : null;
    return t && typeof t === 'object' ? (t as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function listed(p: PaymentListRow) {
  const touch = touchOf(p.touch);
  const visit: Record<string, string> = {};
  for (const k of TOUCH_FIELDS) if (typeof touch[k] === 'string' && touch[k]) visit[k] = touch[k] as string;
  const { touch: _raw, visitor_id, session_id, ...rest } = p;
  return {
    ...rest,
    // Only a real visitor and visit: a payment we couldn't tie to one is filed under a stand-in made from the
    // customer (cus_…) or the payment (pay_…), which has no visits to open (attribution.ts, buildRow).
    visitor_id: visitor_id && !/^(cus|pay)_/.test(visitor_id) ? visitor_id : null,
    session_id: session_id && !/^pay_/.test(session_id) ? session_id : null,
    // The same playful name as everywhere else ("Calm Robin"), so a payment and a visit read as one person. A
    // buyer without a visit keeps one name across all their payments, the one on the chart.
    who: visitor_id ? anonName(visitor_id).name : null,
    visit_at: typeof touch.last_ts === 'number' ? touch.last_ts : null,
    ...visit,
    user_id: visit.user_id ?? null,
  };
}

function stripeLinks(tx: string, customer: string | null): { payment?: string; customer?: string } {
  const out: { payment?: string; customer?: string } = {};
  if (/^pi_[A-Za-z0-9]+$/.test(tx)) out.payment = `https://dashboard.stripe.com/payments/${tx}`;
  if (customer && /^cus_[A-Za-z0-9]+$/.test(customer))
    out.customer = `https://dashboard.stripe.com/customers/${customer}`;
  return out;
}
