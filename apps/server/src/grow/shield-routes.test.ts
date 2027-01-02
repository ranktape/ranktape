import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db } from '../db/app';
import type { ShieldAnswer, ShieldView } from './shield-routes';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
async function workspace(tag: string) {
  const owner = await createUser({ email: `${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `${tag}-${stamp}.example.com`, teamId: team.id });
  const viewer = await createUser({ email: `${tag}-viewer-${stamp}@example.com`, password: 'a long test password' });
  await db.run(
    "INSERT INTO memberships (team_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    team.id,
    viewer.id,
    Date.now(),
  );
  return { site, viewer: `rt_s=${await createSession(viewer.id)}` };
}
const get = (cookie: string, path: string) =>
  app.request(path, { headers: { Cookie: cookie, Origin: config.appOrigin } });

describe('the Shield on the screen', () => {
  test("each place's own rules and the steps refused everywhere, with what the weekly reading found", async () => {
    const w = await workspace('shield');
    const path = `/api/sites/${w.site.id}/shield`;
    let v = (await (await get(w.viewer, path)).json()) as ShieldView;
    expect(v.places.hackernews!.map((r) => r.id)).toEqual([
      'hn-show-playable',
      'hn-show-not-signup',
      'hn-no-vote-asking',
      'hn-not-for-promotion',
    ]);
    expect(v.places.hackernews![0]).toMatchObject({
      quote: "Show HN is for something you've made that other people can play with.",
      source: { url: 'https://news.ycombinator.com/showhn.html' },
      state: 'not yet',
      checked: '2026-12-23',
    });
    expect(v.places.producthunt).toBeUndefined();
    expect(v.never.map((n) => n.id)).toEqual([
      'bought-links',
      'link-swaps',
      'robot-links',
      'same-text',
      'mass-pages',
      'many-sites',
      'fake-reviews',
      'posing',
    ]);
    for (const n of v.never) expect(n.rules.length).toBeGreaterThan(0);

    // The weekly reading found Show HN's words gone: the screen says so, so nobody follows a rule that
    // changed.
    await db.run(
      "INSERT INTO rule_checks (claim_id, state, note, checked_at, changed_at) VALUES ('hn-show-playable', 'changed', '', ?, ?) ON CONFLICT (claim_id) DO UPDATE SET state = 'changed'",
      Date.now(),
      Date.now(),
    );
    v = (await (await get(w.viewer, path)).json()) as ShieldView;
    expect(v.places.hackernews![0]!.state).toBe('changed');
    await db.run("DELETE FROM rule_checks WHERE claim_id = 'hn-show-playable'");
  });

  test('a step is checked: refused with the rule behind it, or clean with the place’s own rules', async () => {
    const w = await workspace('shieldask');
    const ask = async (step: string, place?: string) =>
      (await (
        await get(
          w.viewer,
          `/api/sites/${w.site.id}/shield/check?step=${encodeURIComponent(step)}${place ? `&place=${place}` : ''}`,
        )
      ).json()) as ShieldAnswer;
    const no = await ask('Post our launch in 20 subreddits', 'reddit');
    expect(no.refused.map((r) => r.id)).toEqual(['same-text']);
    expect(no.refused[0]!.rules[0]!.source.publisher).toBe('Reddit');
    expect(no.place.map((r) => r.id)).toEqual(['reddit-no-spam', 'reddit-no-impersonation']);
    const fine = await ask('Post a Show HN with a live demo', 'hackernews');
    expect(fine.refused).toEqual([]);
    expect(fine.place).toHaveLength(4);
    expect((await ask('')).refused).toEqual([]);
  });

  test('a stranger gets nothing', async () => {
    const w = await workspace('shieldstranger');
    expect((await app.request(`/api/sites/${w.site.id}/shield`)).status).toBe(401);
    expect((await app.request(`/api/sites/${w.site.id}/shield/check?step=x`)).status).toBe(401);
  });
});
