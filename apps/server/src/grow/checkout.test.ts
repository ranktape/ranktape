import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher, Report } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-checkout-'));

const { createSite, db } = await import('../db/app');
const { createApp } = await import('../app');
const { config } = await import('../config');
const { createSession, createTeam, createUser } = await import('../auth/accounts');
const { checkoutStatus, lookAtRivals, recheckDue, rivalLooks, runCheckout } = await import('./checkout');
const { saveTest } = await import('./store');
const fixture = (name: string): Report =>
  JSON.parse(
    readFileSync(new URL(`../../../../scripts/fixtures/grow/${name}.json`, import.meta.url), 'utf8'),
  ) as Report;

const words =
  'Good honest words about the thing we sell here, written for people who want to know what it does. '.repeat(6);

function web(origin: string, buyWorks: () => boolean, walked: { n: number }): Fetcher {
  return async (url) => {
    if (url === `${origin}/`) walked.n++;
    const pages: Record<string, string> = {
      [`${origin}/`]: `<html><body><a href="/pricing">Pricing</a><p>${words}</p></body></html>`,
      [`${origin}/pricing`]: `<html><body><p>Pro is $19 a month. ${words}</p>${buyWorks() ? '<a href="https://buy.stripe.com/abc">Buy now</a>' : '<a href="/signup">Get started</a>'}</body></html>`,
      'https://buy.stripe.com/abc': '<html><body>Pay</body></html>',
      [`${origin}/signup`]: '<html><body>Make an account</body></html>',
    };
    const text = pages[url];
    return {
      status: text ? 200 : 404,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: text ?? 'not found',
      ms: 1,
      redirected: false,
    };
  };
}

const passed = (c: { steps: Array<{ state: string }> }) => c.steps.filter((s) => s.state === 'pass').length;

describe('can an AI buy from this site', () => {
  test('keeps the answer and how it moved, so a fix shows up', async () => {
    const site = await createSite({ domain: 'road-history.example' });
    let fixed = false;
    const walked = { n: 0 };
    const fetcher = web('https://road-history.example', () => fixed, walked);

    const first = await runCheckout(site, fetcher, 1000);
    expect(first.steps.find((s) => s.id === 'checkout')).toMatchObject({ state: 'fail', reason: 'signin_wall' });
    expect(first.history).toEqual([{ at: 1000, passed: 4 }]);

    fixed = true;
    const second = await runCheckout(site, fetcher, 2000);
    expect(passed(second)).toBe(5);
    expect(second.history).toEqual([
      { at: 1000, passed: 4 },
      { at: 2000, passed: 5 },
    ]);
    expect((await checkoutStatus(site.id))?.at).toBe(2000);
  });

  test('a site that is down for a minute has not lost its checkout, and its line has no dip', async () => {
    const site = await createSite({ domain: 'road-nap.example' });
    const up = web('https://road-nap.example', () => true, { n: 0 });
    await runCheckout(site, up, 1000);
    const down = await runCheckout(
      site,
      async (url) => ({
        status: 0,
        url,
        headers: new Headers(),
        text: '',
        ms: 1,
        redirected: false,
        error: 'no answer',
      }),
      2000,
    );
    expect(passed(down)).toBe(0);
    const kept = (await checkoutStatus(site.id))!;
    expect([kept.at, passed(kept), kept.history]).toEqual([1000, 5, [{ at: 1000, passed: 5 }]]);
  });

  test('walks again by itself once a week, and only then', async () => {
    const site = await createSite({ domain: 'road-weekly.example' });
    const walked = { n: 0 };
    const fetcher = web('https://road-weekly.example', () => true, walked);
    const day = 86_400_000;
    await runCheckout(site, fetcher, 10 * day);
    const after = walked.n;

    await recheckDue(16 * day, fetcher);
    expect(walked.n).toBe(after);
    await recheckDue(17 * day + 1, fetcher);
    expect(walked.n).toBeGreaterThan(after);
    expect((await checkoutStatus(site.id))?.history.length).toBe(2);
  });

  test('a site nobody walked is left alone', async () => {
    const site = await createSite({ domain: 'road-never.example' });
    const asked: string[] = [];
    await recheckDue(Date.now() + 100 * 86_400_000, async (url) => {
      asked.push(url);
      return { status: 404, url, headers: new Headers(), text: '', ms: 1, redirected: false };
    });
    expect(asked.some((u) => u.includes('road-never'))).toBe(false);
    expect(await checkoutStatus(site.id)).toBeNull();
  });

  test('rivals are only looked at, one at a time, and a rival without a site is skipped', async () => {
    const site = await createSite({ domain: 'road-rivals.example' });
    const base = fixture('before');
    const rival = (name: string, url: string) => ({
      name,
      url,
      from: 'site' as const,
      reached: true,
      title: '',
      h1: '',
      description: '',
      hasPricing: true,
      priceSeen: '',
      comparePages: [],
      words: 100,
      proof: false,
    });
    await saveTest(
      site,
      {
        ...base,
        rivals: { ...base.rivals, rivals: [rival('Shop A', 'https://shop-a.example/'), rival('No Site', '')] },
      },
      'cli',
      1000,
    );
    const asked: string[] = [];
    const agents: string[] = [];
    const fetcher: Fetcher = async (url, o) => {
      asked.push(url);
      agents.push(String((o?.headers as Record<string, string> | undefined)?.['User-Agent'] ?? ''));
      const pages: Record<string, string> = {
        'https://shop-a.example/': `<html><body><a href="/pricing">Pricing</a><p>${words}</p></body></html>`,
        'https://shop-a.example/pricing': `<html><body><p>Pro is $29 a month. ${words}</p><a href="https://buy.stripe.com/x">Buy now</a></body></html>`,
      };
      const text = pages[url];
      return {
        status: text ? 200 : 404,
        url,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: text ?? 'not found',
        ms: 1,
        redirected: false,
      };
    };
    const looks = await lookAtRivals(site, fetcher, 5000);
    expect(looks.rows.map((r) => r.name)).toEqual(['Shop A']);
    expect(looks.rows[0]!.road?.steps.map((s) => s.state)).toEqual(['pass', 'pass', 'pass', 'unknown', 'unknown']);
    expect(asked.some((u) => u.includes('buy.stripe.com'))).toBe(false);
    expect(agents.some((a) => /ChatGPT|Claude|Perplexity/i.test(a))).toBe(false);
    expect((await rivalLooks(site.id))?.at).toBe(5000);
  });

  test('only people on the site can see it or start it, and starting answers at once', async () => {
    const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
    const owner = await createUser({
      email: 'road-owner@example.com',
      password: 'a long enough password',
      verified: true,
    });
    const team = await createTeam('Road', owner.id);
    const site = await createSite({ domain: 'road-routes.example', teamId: team.id });
    const stranger = await createUser({
      email: 'road-stranger@example.com',
      password: 'a long enough password',
      verified: true,
    });
    const ask = async (user: { id: string }, method: string) => {
      const cookie = `rt_s=${await createSession(user.id)}`;
      return app.request(`/api/sites/${site.id}/grow/checkout`, {
        method,
        headers: { cookie, origin: config.appOrigin },
      });
    };
    expect((await ask(stranger, 'GET')).status).toBeGreaterThanOrEqual(403);
    expect((await ask(stranger, 'POST')).status).toBeGreaterThanOrEqual(403);

    const none = await ask(owner, 'GET');
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ check: null, running: false });

    const started = await ask(owner, 'POST');
    expect(started.status).toBe(202);
    expect(((await started.json()) as { running: boolean }).running).toBe(true);

    // road-routes.example doesn't exist, so the walk ends fast, and says what it saw.
    let saved = null as Awaited<ReturnType<typeof checkoutStatus>>;
    for (let i = 0; i < 150 && !saved; i++) {
      await Bun.sleep(100);
      saved = await checkoutStatus(site.id);
    }
    expect(saved?.steps[0]).toMatchObject({ id: 'door', state: 'fail', reason: 'unreachable' });
    await db.run('DELETE FROM grow_library WHERE site_id = ?', site.id);
  }, 30_000);
});
