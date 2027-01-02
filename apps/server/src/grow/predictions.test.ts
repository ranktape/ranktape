import { describe, expect, test } from 'bun:test';
import { createSite, db, deleteSite } from '../db/app';
import { createApp } from '../app';
import { config } from '../config';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { purgeAppData } from '../sites/purge';
import { listDeploys, recordDeploy } from './deploys';
import {
  checkChain,
  cleanPrediction,
  gradePrediction,
  lockPrediction,
  predictionHash,
  PredictionError,
  predictionWords,
  sitePredictions,
  type PredictionInput,
} from './predictions';
import { swing, type Swing } from './proof';
import { shopOf, simulate } from './proof.sim';
import { judgeChange, swingOf, type ChangeResult, type Checkpoint, type Totals } from './results';

const T = Date.parse('2026-12-01T10:00:00Z');
const google: PredictionInput = { measure: 'google', direction: 'up', size: 10, page: '/pricing', days: 28 };

describe('locking a prediction', () => {
  test('a receipt handed out once is worked out the same for ever, and on every server', () => {
    const said = { id: 'x', site_id: 's1', deploy_id: 'd1', ...google, author: 'owner' as const, at: T, prev: '' };
    expect(predictionHash(said)).toBe('ac318859dbd21da85422add73730214cf1216f5019c1e44c2ebe64055585ae58');
  });

  test('what is sent is checked, and said back plainly when it is wrong', () => {
    expect(
      cleanPrediction({ measure: 'google', direction: 'up', size: 10, page: 'https://shop.example/pricing/?ref=x' }),
    ).toEqual({ ...google, days: 28 });
    expect(() => cleanPrediction({ ...google, measure: 'views' })).toThrow(
      /measure must be one of page_visits, google, ai, sales/,
    );
    expect(() => cleanPrediction({ ...google, direction: 'sideways' })).toThrow(/up or down/);
    expect(() => cleanPrediction({ ...google, size: 12.5 })).toThrow(/whole percent/);
    expect(() => cleanPrediction({ ...google, direction: 'down', size: 120 })).toThrow(/more than 100%/);
    expect(() => cleanPrediction({ ...google, days: 30 })).toThrow(/7, 14 or 28/);
    expect(() => cleanPrediction({ ...google, page: '' })).toThrow(/page/);
    expect(predictionWords(google)).toBe('Visits from Google up at least 10% in 28 days');
    expect(predictionWords({ ...google, measure: 'page_visits', days: 7 })).toBe(
      'Visits to /pricing up at least 10% in 7 days',
    );
  });

  test("a locked prediction hashes what it says and when, follows the site's one before it, and one release has one", async () => {
    const site = await createSite({ domain: 'registry-chain.example' });
    const a = await recordDeploy(site.id, { source: 'agent', message: 'New pricing' }, T);
    const b = await recordDeploy(site.id, { source: 'agent', message: 'New guide' }, T + 1000);
    const first = await lockPrediction(site.id, a.id, google, 'agent', T);
    const second = await lockPrediction(
      site.id,
      b.id,
      { ...google, measure: 'page_visits', page: '/guide' },
      'owner',
      T + 1000,
    );
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.prev).toBe('');
    expect(second.prev).toBe(first.hash);
    const { hash, ...body } = first;
    expect(predictionHash(body)).toBe(hash);
    // Any one thing different is a different hash: the time, the size, the page.
    expect(predictionHash({ ...body, at: body.at + 1 })).not.toBe(hash);
    expect(predictionHash({ ...body, size: 11 })).not.toBe(hash);
    expect(predictionHash({ ...body, page: '/pricing-old' })).not.toBe(hash);
    await expect(lockPrediction(site.id, a.id, { ...google, size: 50 }, 'agent', T + 2000)).rejects.toBeInstanceOf(
      PredictionError,
    );
    const read = await sitePredictions(site.id);
    expect(read.chain).toBe(true);
    expect(read.rows.map((r) => [r.deploy_id, r.size, r.intact])).toEqual([
      [a.id, 10, true],
      [b.id, 10, true],
    ]);
  });

  test('Postgres refuses to change or remove a prediction; changed behind its back, the hash no longer matches', async () => {
    const site = await createSite({ domain: 'registry-locked.example' });
    const d = await recordDeploy(site.id, { source: 'agent', message: 'New pricing' }, T);
    const p = await lockPrediction(site.id, d.id, google, 'agent', T);
    await expect(db.run('UPDATE predictions SET size = 2 WHERE id = ?', p.id)).rejects.toThrow(/locked/);
    await expect(db.run('UPDATE predictions SET size = 2, hash = ? WHERE id = ?', 'x', p.id)).rejects.toThrow(/locked/);
    await expect(db.run('DELETE FROM predictions WHERE id = ?', p.id)).rejects.toThrow(/locked/);
    expect((await db.get<{ size: number }>('SELECT size FROM predictions WHERE id = ?', p.id))?.size).toBe(10);
    // The lock is what stopped it: someone with the keys to the database who turns it off can change the row,
    // and then the row no longer matches its own hash, so RankTape says so and doesn't grade it.
    await db.exec('ALTER TABLE predictions DISABLE TRIGGER predictions_locked');
    try {
      await db.run('UPDATE predictions SET size = 2 WHERE id = ?', p.id);
    } finally {
      await db.exec('ALTER TABLE predictions ENABLE TRIGGER predictions_locked');
    }
    const read = await sitePredictions(site.id);
    expect([read.rows[0]!.size, read.rows[0]!.intact, read.chain]).toEqual([2, false, false]);
    await expect(db.run('UPDATE predictions SET size = 10 WHERE id = ?', p.id)).rejects.toThrow(/locked/);
  });

  test('a removed or slipped-in prediction breaks the chain, even when every row hashes right', () => {
    const body = (n: number, prev: string) => ({
      id: `p${n}`,
      site_id: 's',
      deploy_id: `d${n}`,
      ...google,
      author: 'agent' as const,
      at: T + n,
      prev,
    });
    const p1 = { ...body(1, ''), hash: '' };
    p1.hash = predictionHash(p1);
    const p2 = { ...body(2, p1.hash), hash: '' };
    p2.hash = predictionHash(p2);
    const p3 = { ...body(3, p2.hash), hash: '' };
    p3.hash = predictionHash(p3);
    expect(checkChain([p1, p2, p3]).chain).toBe(true);
    const gone = checkChain([p1, p3]);
    expect([gone.chain, gone.rows.every((r) => r.intact)]).toEqual([false, true]);
  });

  test('a prediction goes only with its website: deleting the site removes it, and nothing else can', async () => {
    const site = await createSite({ domain: 'registry-deleted.example' });
    const d = await recordDeploy(site.id, { source: 'agent', message: 'x' }, T);
    await lockPrediction(site.id, d.id, google, 'agent', T);
    await expect(db.run('DELETE FROM predictions WHERE site_id = ?', site.id)).rejects.toThrow(/locked/);
    await deleteSite(site.id);
    await purgeAppData(site.id);
    expect((await sitePredictions(site.id)).rows.length).toBe(0);
    expect((await listDeploys(site.id)).length).toBe(0);
  });
});

describe('releases say which pages they changed', () => {
  test('pages are kept as paths, once each; a release without pages reads back as none, as before', async () => {
    const site = await createSite({ domain: 'release-pages.example' });
    await recordDeploy(site.id, { source: 'cli', message: 'old style' }, T);
    await recordDeploy(
      site.id,
      {
        source: 'agent',
        message: 'with pages',
        pages: ['https://release-pages.example/pricing/', '/pricing', 'guide', ''],
      },
      T + 1000,
    );
    const [withPages, old] = await listDeploys(site.id);
    expect(withPages!.pages).toEqual(['/pricing', '/guide']);
    expect(old!.pages).toEqual([]);
    expect(old!.message).toBe('old style');
  });
});

describe('POST /:site/grow/deploys with a prediction', () => {
  const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
  const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));

  test('a good one is locked with the release and its receipt comes back; a bad one records nothing', async () => {
    const user = await createUser({
      email: 'registry-owner@example.com',
      password: 'a long enough password',
      verified: true,
    });
    const team = await createTeam('Registry team', user.id);
    const site = await createSite({ domain: 'registry-http.example', teamId: team.id });
    const headers = {
      'content-type': 'application/json',
      cookie: `rt_s=${await createSession(user.id)}`,
      origin: config.appOrigin,
    };
    const bad = await call(`/api/sites/${site.id}/grow/deploys`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'New pricing', predict: { ...google, days: 30 } }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain('days must be 7, 14 or 28');
    expect((await listDeploys(site.id)).length).toBe(0);

    const ok = await call(`/api/sites/${site.id}/grow/deploys`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'New pricing', pages: ['/pricing'], predict: google }),
    });
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { id: string; pages: string[]; prediction: { says: string; hash: string } };
    expect(body.pages).toEqual(['/pricing']);
    expect(body.prediction.says).toBe('Visits from Google up at least 10% in 28 days');
    const [row] = (await sitePredictions(site.id)).rows;
    expect([row!.deploy_id, row!.author, row!.hash, row!.intact]).toEqual([
      body.id,
      'owner',
      body.prediction.hash,
      true,
    ]);
  });
});

// grading

const totals = (t: Partial<Totals>): Totals => ({ visits: 1000, google: 0, ai: 0, money: 0, ...t });
function change(cp: Partial<Checkpoint>, days: Checkpoint['days'] = 28): ChangeResult {
  // The verdict's own fields (grow/proof.ts) don't change a grade; they are here because a checkpoint always
  // has them.
  const verdictFields = {
    estimate: null,
    smallest: null,
    control: 'past',
    clear_on_day: null,
    google: [],
    said: '',
  } as const;
  const at: Checkpoint = {
    days,
    verdict: 'no_change',
    ready_on: '2026-12-30',
    before: totals({}),
    after: totals({}),
    change: 0,
    normal: { expected: 0, band: 0.1, pairs: 5 },
    overlaps: 0,
    ...verdictFields,
    google: [],
    ...cp,
  };
  const waiting = (n: Checkpoint['days']): Checkpoint => ({
    days: n,
    verdict: 'too_early',
    ready_on: '2026-12-30',
    before: null,
    after: null,
    change: null,
    normal: null,
    overlaps: 0,
    ...verdictFields,
    google: [],
  });
  return {
    day: '2026-12-01',
    at: T,
    what: ['New pricing'],
    ids: ['d1'],
    pages: [],
    so_far: null,
    checkpoints: ([7, 14, 28] as const).map((n) => (n === days ? at : waiting(n))),
  };
}

/** How far the number moved, beside how far it moves by itself (proof.ts). */
const far: Swing = { z: 3, line: 2, quiet: 100 };
const fell: Swing = { ...far, z: -3 };
const usual: Swing = { ...far, z: 1 };

describe('grading the one prediction', () => {
  test('right: it moved the way that was said, by at least as much, and further than it does by itself', () => {
    const g = gradePrediction(
      google,
      change({ before: totals({ google: 200 }), after: totals({ google: 262 }) }),
      null,
      far,
    );
    expect([g.grade, g.why, g.change]).toEqual(['right', 'It went up 31%; you said up at least 10%.', 0.31]);
  });

  test('wrong: it moved less than said, or the other way', () => {
    expect(
      gradePrediction(google, change({ before: totals({ google: 200 }), after: totals({ google: 208 }) }), null, usual),
    ).toMatchObject({ grade: 'wrong', why: 'It went up 4%; you said up at least 10%.' });
    expect(
      gradePrediction(google, change({ before: totals({ google: 200 }), after: totals({ google: 150 }) }), null, fell),
    ).toMatchObject({ grade: 'wrong', why: 'It went down 25%; you said up at least 10%.' });
    expect(
      gradePrediction(
        { ...google, direction: 'down', size: 20 },
        change({ before: totals({ google: 200 }), after: totals({ google: 150 }) }),
        null,
        fell,
      ).grade,
    ).toBe('right');
  });

  test("can't tell yet: before its days have passed, with too few visits, or inside the site's usual ups and downs", () => {
    const early = gradePrediction(
      google,
      change({ verdict: 'too_early', ready_on: '2026-12-30', before: null, after: null }),
      null,
      null,
    );
    expect([early.grade, early.why, early.ready_on]).toEqual([
      'cant_tell',
      'Graded on 30 Dec, when its 28 days have passed.',
      '2026-12-30',
    ]);
    expect(
      gradePrediction(google, change({ before: totals({ google: 12 }), after: totals({ google: 30 }) }), null, far),
    ).toMatchObject({ grade: 'cant_tell', why: 'Too few to tell: 12 before, 30 after (each side needs 20).' });
    // Up 15% as said (10%), but this number moves that far by itself: it could be nothing.
    const moved = change({ before: totals({ google: 200 }), after: totals({ google: 230 }) });
    expect(gradePrediction(google, moved, null, usual)).toMatchObject({
      grade: 'cant_tell',
      why: 'It went up 15%, as said, but visits from Google can move that much by themselves.',
    });
    // A young website: nobody knows yet how far it moves by itself.
    expect(gradePrediction(google, moved, null, null)).toMatchObject({
      grade: 'cant_tell',
      why: 'It went up 15%, as said. Whether that is more than it does by itself shows after about 9 weeks of visits before a release.',
    });
    // All visits together jump about too much for a verdict on the release; those from Google alone needn't.
    expect(
      gradePrediction(
        google,
        { ...moved, checkpoints: moved.checkpoints.map((c) => (c.days === 28 ? { ...c, verdict: 'too_few' } : c)) },
        null,
        far,
      ).grade,
    ).toBe('right');
    expect(gradePrediction(google, undefined, null, far).grade).toBe('cant_tell');
  });

  test('only the window that was said is graded, whatever the others show', () => {
    const c = change({ before: totals({ google: 200 }), after: totals({ google: 400 }) }, 7);
    expect(gradePrediction({ ...google, days: 7 }, c, null, far).grade).toBe('right');
    expect(gradePrediction({ ...google, days: 28 }, c, null, far).grade).toBe('cant_tell');
  });

  test('visits to a page come from that page; sales need sales before to compare with', () => {
    const c = change({});
    const page = { ...google, measure: 'page_visits' as const };
    expect(gradePrediction(page, c, { before: 40, after: 60 }, far).grade).toBe('right');
    expect(gradePrediction(page, c, null, far).grade).toBe('cant_tell');
    const sales = { ...google, measure: 'sales' as const };
    expect(
      gradePrediction(sales, change({ before: totals({ money: 0 }), after: totals({ money: 500 }) }), null, far),
    ).toMatchObject({ grade: 'cant_tell', why: 'There were no sales before it to compare with.' });
    const more = change({ before: totals({ money: 1000 }), after: totals({ money: 1500 }) });
    expect(gradePrediction(sales, more, null, far).grade).toBe('right');
    expect(gradePrediction(sales, more, null, usual)).toMatchObject({
      grade: 'cant_tell',
      why: 'It went up 50%, as said, but money from sales can move that much by itself.',
    });
  });

  test("an AI that never read the new page in those days can't have answered from it: can't tell, not wrong", () => {
    const ai = { ...google, measure: 'ai' as const };
    const flat = change({ before: totals({ ai: 100 }), after: totals({ ai: 101 }) });
    expect(gradePrediction(ai, flat, null, far, null).grade).toBe('wrong');
    expect(gradePrediction(ai, flat, null, far, { at: null })).toMatchObject({
      grade: 'cant_tell',
      why: 'No AI read the new /pricing in these days, so AI answers could not reflect it.',
    });
    // Read only after the 28 days ended: the same.
    expect(gradePrediction(ai, flat, null, far, { at: Date.parse('2026-12-31T08:00:00Z') }).grade).toBe('cant_tell');
    expect(gradePrediction(ai, flat, null, far, { at: Date.parse('2026-12-04T08:00:00Z') }).grade).toBe('wrong');
    expect(
      gradePrediction(google, change({ before: totals({ google: 200 }), after: totals({ google: 300 }) }), null, far, {
        at: null,
      }),
    ).toMatchObject({
      grade: 'cant_tell',
      why: 'Google did not read the new /pricing in these days, so search could not reflect it.',
    });
  });
});

describe('by itself, or not', () => {
  const key = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
  /**
   * 250 shops with a release on day 120, and how many of them get "right" for "up by at least 10% in 14
   * days".
   */
  const right = (of: 'google' | 'money', level: number, lift: number) => {
    let yes = 0;
    for (let s = 1; s <= 250; s++) {
      const { total, release } = simulate({ seed: 70_000 + s, level, history: 120, lift });
      const shop = shopOf(total, s);
      const daily = new Map(
        total.map((visits, i) => [key(i), { visits, google: shop.google[i]!, ai: shop.ai[i]!, money: shop.money[i]! }]),
      );
      const { checkpoints, so_far } = judgeChange(daily, key(release), key(release + 20), []);
      const change: ChangeResult = { day: key(release), at: T, what: [], ids: [], pages: [], checkpoints, so_far };
      const swings = swingOf(
        new Map([...daily].map(([d, t]) => [d, t[of]])),
        key(release),
        14,
        [key(release)],
        key(release + 20),
      );
      if (
        gradePrediction({ ...google, measure: of === 'money' ? 'sales' : 'google', days: 14 }, change, null, swings)
          .grade === 'right'
      )
        yes++;
    }
    return yes / 250;
  };

  test('a release that changed nothing is seldom called right, in the money least of all', () => {
    expect(right('money', 60, 0)).toBeLessThan(0.07);
    expect(right('money', 600, 0)).toBeLessThan(0.07);
    expect(right('google', 200, 0)).toBeLessThan(0.07);
  });
  test('one that doubled the visits is', () => {
    expect(right('google', 200, 1)).toBeGreaterThan(0.9);
    expect(right('money', 600, 1)).toBeGreaterThan(0.7);
  });

  test('other releases, the first weeks and a day that has not ended are no quiet days', () => {
    const flat = Array.from({ length: 300 }, (_, i) => 50 + (i % 7));
    // Something else doubled them for three weeks in the spring: with that day known, those weeks teach
    // nothing.
    const spring = flat.map((v, i) => (i > 40 && i < 62 ? v * 2 : v));
    spring.fill(75, 281);
    expect(swing(spring, 280, 14)!.z).toBeLessThan(swing(spring, 280, 14, [41, 61])!.z);
    expect(swing(flat.slice(0, 50), 35, 14)).toBeNull();
    expect(swing(flat, 290, 14)).toBeNull();
  });
});
