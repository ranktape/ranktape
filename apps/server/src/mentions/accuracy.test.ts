import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-accuracy-'));

const { createSite, db } = await import('../db/app');
const { changeNames } = await import('./mentions');
const h = await import('./handles');
const a = await import('./accuracy');
const { hiddenSources, forgetHidden, verdict } = await import('./hidden');
const { ASKED, labelledSet, madeUpNames } = await import('./labelled-names');

type Answer = { status: number; text: string } | null;
const asked: string[] = [];
/** A pretend internet: `say` answers each address, DNS knows `dns`. */
function internet(say: (url: string) => Answer, dns: (host: string) => boolean | null = () => false) {
  asked.length = 0;
  h.setHandleNet(
    {
      async get(url) {
        asked.push(url);
        const r = say(url);
        return r ? { status: r.status, url, text: r.text } : null;
      },
      async resolves(host) {
        asked.push(`dns:${host}`);
        return dns(host);
      },
    },
    0,
  );
}
const npmName = (url: string) => /registry\.npmjs\.org\/([^/]+)\/latest/.exec(url)?.[1];
const takenOnNpm = new Set(
  labelledSet()
    .filter((l) => l.taken.includes('npm'))
    .map((l) => l.name),
);
/** npm as it really is (taken for its labelled names, free for the rest); Framer saying "yes" to every name. */
const npmTrueFramerYes = (url: string): Answer => {
  const n = npmName(url);
  if (n) return takenOnNpm.has(n) || n === 'react' ? { status: 200, text: '{}' } : { status: 404, text: 'Not Found' };
  if (url.includes('.framer.website')) return { status: 200, text: '<title>A site</title>' };
  return { status: 404, text: 'Not Found' };
};

afterEach(async () => {
  h.setHandleNet(null);
  await db.run('DELETE FROM source_accuracy');
  forgetHidden();
});

describe('the labelled names', () => {
  test('a hundred made-up names, the same on every run, that fit every platform we ask', () => {
    const names = madeUpNames();
    expect(new Set(names).size).toBe(100);
    expect(madeUpNames()).toEqual(names);
    const asking = h.PLATFORMS.filter((p) => p.check);
    expect(ASKED.slice().sort()).toEqual(asking.map((p) => p.id).sort());
    for (const p of asking) for (const n of names) expect(`${p.id}:${n}:${p.fits(n)}`).toBe(`${p.id}:${n}:true`);
  });

  test('every hand label names a platform we ask and a name it allows, and never says both taken and free', () => {
    const set = labelledSet();
    const hand = set.filter((l) => l.group !== 'made-up');
    expect(hand.length).toBeGreaterThan(100);
    for (const l of hand) {
      for (const p of [...l.taken, ...l.free]) {
        expect(ASKED).toContain(p);
        expect(`${p}:${l.name}:${h.PLATFORMS.find((x) => x.id === p)!.fits(l.name)}`).toBe(`${p}:${l.name}:true`);
      }
      expect(l.taken.filter((p) => l.free.includes(p))).toEqual([]);
    }
    // Every platform has known-taken names, so a check that says "free" to everything is caught too.
    for (const p of ASKED) expect(`${p}:${hand.some((l) => l.taken.includes(p))}`).toBe(`${p}:true`);
  });

  test('each week asks every hand label and twenty made-up names; five weeks ask all hundred', () => {
    const seen = new Set<string>();
    for (let week = 0; week < 5; week++) {
      const qs = a.questionsFor('npm', week);
      const made = qs.filter((q) => madeUpNames().includes(q.name));
      expect(made.length).toBe(20);
      expect(made.every((q) => q.label === 'free')).toBe(true);
      expect(
        qs
          .filter((q) => q.label === 'taken')
          .map((q) => q.name)
          .sort(),
      ).toEqual([...takenOnNpm].sort());
      for (const q of made) seen.add(q.name);
    }
    expect(seen.size).toBe(100);
    expect(a.questionsFor('x', 0)).toEqual([]);
  });
});

describe('the weekly measure', () => {
  test('a right platform stays; one that says "taken" to every name is hidden from the card and asked nothing more', async () => {
    internet(npmTrueFramerYes);
    const scores = await a.measureAll(7, ['npm', 'framer']);
    const npm = scores.find((s) => s.source === 'npm')!;
    const framer = scores.find((s) => s.source === 'framer')!;
    expect(npm.clear).toBe(npm.asked);
    expect(npm.correct).toBe(npm.clear);
    expect(verdict(npm)).toBe('good');
    // Every free label (twenty made-up names and the hand-checked free ones) came back "taken".
    expect(framer.wrong.length).toBe(a.questionsFor('framer', 7).filter((q) => q.label === 'free').length);
    expect(framer.wrong).toContainEqual({ name: 'swr', label: 'free', got: 'taken' });
    expect(verdict(framer)).toBe('hidden');

    await a.saveScores(scores);
    expect([...(await hiddenSources())]).toEqual(['framer']);

    const site = await createSite({ domain: 'zetabricks.com', timezone: 'UTC', name: 'Zetabricks' });
    await changeNames(site.id, ['Zetabricks']);
    // npm's own daily self-test asks for react, which is there.
    internet(npmTrueFramerYes);
    await h.handlesView(site);
    await h.drainHandles();
    const v = await h.handlesView(site);
    const row = (p: string) => v.rows.find((r) => r.platform === p && r.name === 'zetabricks')!;
    expect(row('framer').kind).toBe('link');
    expect(row('framer').url).toBe('https://zetabricks.framer.website');
    expect(row('npm').kind).toBe('free');
    expect(asked.some((u) => u.includes('framer.website'))).toBe(false);
    expect(v.taken).toBe(0);
  });

  test('a platform that gives no clear answer says nothing either way, and one back above 95% is shown again', async () => {
    internet((url) => (url.includes('npmjs') ? null : { status: 404, text: 'Not Found' }));
    const [quiet] = await a.measureAll(7, ['npm']);
    expect(quiet!.clear).toBe(0);
    expect(verdict(quiet!)).toBe('too-few');
    await a.saveScores([quiet!, { source: 'framer', asked: 40, clear: 40, correct: 37, wrong: [] }]);
    expect([...(await hiddenSources())]).toEqual(['framer']);
    await a.saveScores([{ source: 'framer', asked: 40, clear: 40, correct: 38, wrong: [] }]);
    expect([...(await hiddenSources())]).toEqual([]);
  });

  test('once a week: planned, then not again until seven days after the last measure', async () => {
    const now = Date.UTC(2026, 11, 22, 12);
    expect(await a.planAccuracy(now)).toBe(true);
    expect(await a.planAccuracy(now)).toBe(false);
    await a.saveScores([{ source: 'npm', asked: 30, clear: 30, correct: 30, wrong: [] }], now);
    expect(await a.planAccuracy(now + 6 * 86_400_000)).toBe(false);
    expect(await a.planAccuracy(now + 7 * 86_400_000)).toBe(true);
  });
});
