import { describe, expect, test } from 'bun:test';
import { openDoors, type DoorCheck } from '@ranktape/shared/src/doors';
import type { Fetcher } from '@ranktape/engine';
import { createTeam, createUser } from '../auth/accounts';
import { createSite, db } from '../db/app';
import { rings } from '../analytics/standing';
import { checkDoors, doorStatus } from './doors';
import { firstLook, useSteps } from './first';

const stamp = Date.now().toString(36);
async function site(tag: string) {
  const user = await createUser({ email: `doors-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', user.id);
  return createSite({ domain: `doors-${tag}-${stamp}.example.com`, teamId: team.id });
}
const words = `<html><body><p>${'word '.repeat(200)}</p></body></html>`;
/** A website that answers by who asks: `to` gets the name the visitor gives itself. */
const web =
  (to: (who: string) => number, robots = ''): Fetcher =>
  async (url, o) => {
    const status =
      new URL(url).pathname === '/robots.txt' ? (robots ? 200 : 404) : to(o?.headers?.['User-Agent'] ?? '');
    return {
      status,
      url,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: status !== 200 ? '' : url.endsWith('/robots.txt') ? robots : words,
      ms: 1,
      redirected: false,
    };
  };

describe('which AI readers a site lets in', () => {
  test('an open site opens every door, and a door kept shut is counted as shut', async () => {
    const s = await site('open');
    expect(
      openDoors(
        await checkDoors(
          s,
          web(() => 200),
        ),
      ),
    ).toEqual({ open: 12, of: 12 });
    const partly = await checkDoors(
      s,
      web((who) => (/PerplexityBot/.test(who) ? 403 : 200), 'User-agent: ChatGPT-User\nDisallow: /'),
    );
    expect(openDoors(partly)).toEqual({ open: 10, of: 12 });
    expect(Object.fromEntries(partly.doors.filter((d) => d.door !== 'open').map((d) => [d.token, d.door]))).toEqual({
      PerplexityBot: 'firewall',
      'ChatGPT-User': 'robots',
    });
  });

  test('a site that opens for nobody has no count: not "0 of 12 open", and not all open either', async () => {
    const s = await site('shut');
    for (const status of [0, 500, 404]) {
      const c = await checkDoors(
        s,
        web(() => status),
      );
      expect([status, openDoors(c), c.doors.every((d) => d.door === 'unknown')]).toEqual([status, null, true]);
    }
    // Every place that shows the count says the same: the rings on the Dashboard, and the first look.
    useSteps({
      job: async () => null,
      sitemap: async () => null as never,
      doors: async () => null as never,
      test: async () => null as never,
    });
    expect((await rings(s)).doors).toBeNull();
    expect((await firstLook(s)).doors).toBeNull();
    expect(openDoors(await doorStatus(s.id))).toBeNull();
  });

  test('a site that is down for a minute keeps the doors we tried before', async () => {
    const s = await site('nap');
    await checkDoors(
      s,
      web(() => 200),
      1000,
    );
    // Whoever pressed is told what happened now, and what we knew stays.
    expect(
      openDoors(
        await checkDoors(
          s,
          web(() => 0),
          2000,
        ),
      ),
    ).toBeNull();
    const kept = (await doorStatus(s.id))!;
    expect([kept.at, openDoors(kept)]).toEqual([1000, { open: 12, of: 12 }]);
    // Up again, one reader kept out: that is news.
    await checkDoors(
      s,
      web((who) => (/PerplexityBot/.test(who) ? 403 : 200)),
      3000,
    );
    expect(openDoors(await doorStatus(s.id))).toEqual({ open: 11, of: 12 });
  });

  test('one reader that got no answer is left out of the count', async () => {
    const c = await checkDoors(
      await site('one'),
      web((who) => (/bingbot/i.test(who) ? 500 : 200)),
    );
    expect(openDoors(c)).toEqual({ open: 11, of: 11 });
  });

  test("the Gemini app is a door of its own: Google-Extended isn't only about training", async () => {
    const s = await site('gemini');
    const gemini = (c: DoorCheck | null) => c!.doors.find((d) => d.token === 'Google-Extended');
    const c = await checkDoors(
      s,
      web(() => 200, 'User-agent: Google-Extended\nDisallow: /'),
    );
    expect(gemini(c)).toMatchObject({ company: 'Google', purpose: 'answers', label: 'The Gemini app', door: 'robots' });
    expect(openDoors(c)).toEqual({ open: 11, of: 12 });
    await db.run(
      'UPDATE grow_doors SET result = ? WHERE site_id = ?',
      JSON.stringify({
        ...c,
        doors: c.doors.map((d) =>
          d.token === 'Google-Extended' ? { ...d, purpose: 'training', label: 'Gemini training' } : d,
        ),
      }),
      s.id,
    );
    expect(gemini(await doorStatus(s.id))).toMatchObject({
      purpose: 'answers',
      label: 'The Gemini app',
      door: 'robots',
    });
  });
});
