import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'omh-atlas-'));

const { createSite, db } = await import('../db/app');
const { setServerKey, removeServerKey } = await import('../ops/keys');
const { getAiTask, noteBalance, useFetch } = await import('../suppliers/dataforseo');
const { resetQueueForTests } = await import('../ops/queue');
const w = await import('../aiwatch/watch');
const { aiAtlas, changeOf, coverageOf, groupSearches, onSite, placeOf, shareOf, wordsOf } = await import('./atlas');

const fixture = (name: string) => readFileSync(join(import.meta.dir, 'fixtures', name), 'utf8');
const respond = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  resetQueueForTests();
  for (const t of ['jobs', 'ai_questions', 'ai_watch', 'ai_answers', 'ai_readings']) await db.run(`DELETE FROM ${t}`);
  await db.run("DELETE FROM sites WHERE domain IN ('folk.app', 'britannica.com')");
  await setServerKey('dataforseo_login', 'me@example.com');
  await setServerKey('dataforseo_password', 'an api password');
  noteBalance(100);
});
afterAll(async () => {
  useFetch(null);
  noteBalance(null);
  await removeServerKey('dataforseo_login');
  await removeServerKey('dataforseo_password');
});

describe("DataForSEO's documented answers", () => {
  test('a ChatGPT answer keeps the searches it ran and the pages they brought back, without the chatgpt.com tag', async () => {
    useFetch(async () => respond(fixture('chatgpt-task-get.docs.json')));
    const a = await getAiTask('chatgpt', 'task-1');
    expect(a.searches).toEqual(['Albert Einstein biography']);
    expect(a.retrieved).toEqual([
      {
        url: 'https://www.britannica.com/biography/Albert-Einstein',
        domain: 'www.britannica.com',
        title: 'Albert Einstein | Biography, Education, Discoveries, & Facts | Britannica',
      },
    ]);
    expect(a.sources.length).toBe(3);
  });

  test('a Gemini answer says nothing about searches: they stay unknown, never an empty list', async () => {
    useFetch(async () => respond(fixture('gemini-task-get.docs.json')));
    const a = await getAiTask('gemini', 'task-2');
    expect(a.searches).toBeUndefined();
    expect(a.retrieved).toBeUndefined();
    expect(placeOf(a, 'britannica.com')).toEqual({ found: null, picked: null });
  });
});

describe('found and picked', () => {
  test('a page on the site or a subdomain counts; a look-alike domain does not', () => {
    expect(onSite('https://www.folk.app/pricing', 'folk.app')).toBe(true);
    expect(onSite('https://help.folk.app/x', 'folk.app')).toBe(true);
    expect(onSite('https://notfolk.app/', 'folk.app')).toBe(false);
    expect(onSite('not a link', 'folk.app')).toBe(false);
  });

  test('cited means found, even when the page is missing from the search list', () => {
    const cited = { sources: [{ url: 'https://folk.app/crm' }], retrieved: [{ url: 'https://rival.example/' }] };
    expect(placeOf(cited, 'folk.app')).toEqual({ found: true, picked: true });
    expect(placeOf({ sources: [], retrieved: [{ url: 'https://folk.app/' }] }, 'folk.app')).toEqual({
      found: true,
      picked: false,
    });
    expect(placeOf({ sources: [], retrieved: [] }, 'folk.app')).toEqual({ found: false, picked: false });
  });
});

describe('searches grouped by what they ask', () => {
  test('different wordings of one need land together; the label is the wording seen most', () => {
    const items = [
      { search: 'best crm for startups', day: '2026-12-01' },
      { search: 'top CRMs for a startup', day: '2026-12-02' },
      { search: 'best CRM for startups', day: '2026-12-03' },
      { search: 'hubspot pricing 2026', day: '2026-12-01' },
      { search: 'HubSpot price 2026', day: '2026-12-01' },
    ];
    const g = groupSearches(items);
    expect(g.map((x) => [x.label, x.times, x.days, x.returning])).toEqual([
      ['best crm for startups', 3, 3, true],
      ['hubspot price 2026', 2, 1, false],
    ]);
    expect(groupSearches([...items].reverse()).map((x) => x.label)).toEqual(g.map((x) => x.label));
    expect(wordsOf('Top CRMs for a startup')).toEqual(['crm', 'startup', 'top']);
    expect(wordsOf('best invoicing apps for indian freelancers')).toEqual(wordsOf('best invoice app freelancer india'));
    expect(wordsOf('HubSpot pricing')).toEqual(wordsOf('hubspot price'));
  });
});

describe('the bands, against cases worked out by hand', () => {
  const day = (d: number) => `2026-12-${String(d + 1).padStart(2, '0')}`;
  const rows = (spec: Array<[string, number, (d: number) => boolean]>) =>
    spec.flatMap(([question, days, yesOn]) =>
      Array.from({ length: days }, (_, d) => ({ question, day: day(d), yes: yesOn(d) })),
    );

  test('one question, 10 days, yes on 3: 30%, from 0 to 64.5%, and about how many more answers narrow it', () => {
    const s = shareOf(rows([['a', 10, (d) => d < 3]]));
    expect([s.rate, s.questions, s.days]).toEqual([0.3, 1, 10]);
    expect(s.low).toBe(0);
    expect(s.high!).toBeCloseTo(0.64522, 4);
    expect(s.more_answers).not.toBeNull();
  });

  test('the same answers give a wider band when the questions say yes on the same days', () => {
    const together = shareOf(
      rows([
        ['a', 10, (d) => d < 3],
        ['b', 10, (d) => d < 3],
      ]),
    );
    const apart = shareOf(
      rows([
        ['a', 10, (d) => d < 3],
        ['b', 10, (d) => d >= 3 && d < 6],
      ]),
    );
    expect([together.rate, apart.rate]).toEqual([0.3, 0.3]);
    expect(together.low).toBe(0);
    expect(together.high!).toBeCloseTo(0.65468, 4);
    expect(apart.low!).toBeCloseTo(0.11042, 4);
    expect(apart.high!).toBeCloseTo(0.51898, 4);
    expect(apart.more_answers).toBe(13);
  });

  test('a run of identical answers still has width: never narrower than if every answer were independent', () => {
    const s = shareOf(
      rows([
        ['a', 10, () => false],
        ['b', 10, () => false],
      ]),
    );
    expect(s.rate).toBe(0);
    expect(s.low).toBe(0);
    expect(s.high!).toBeCloseTo(0.16113, 4);
  });

  test('one day gives no band at all, and no answers give no share', () => {
    expect(
      shareOf(
        rows([
          ['a', 1, () => true],
          ['b', 1, () => false],
        ]),
      ),
    ).toMatchObject({ rate: 0.5, low: null, high: null, days: 1, more_answers: null });
    expect(shareOf([])).toMatchObject({ rate: null, answers: 0 });
  });

  test('a change is said only when the last 7 days really moved, question by question', () => {
    const jump = rows([
      ['a', 28, (d) => (d < 21 ? d % 7 === 0 : true)],
      ['b', 28, (d) => (d < 21 ? d % 7 === 3 : true)],
    ]);
    expect(changeOf(jump, day(21))).toEqual({ before: 1 / 7, now: 1, clear: 'up' });
    const flat = rows([
      ['a', 28, (d) => d % 7 === 0],
      ['b', 28, (d) => d % 7 === 3],
    ]);
    expect(changeOf(flat, day(21)).clear).toBeNull();
    const added = [...flat, ...rows([['c', 28, () => true]]).filter((r) => r.day >= day(21))];
    const c = changeOf(added, day(21));
    expect([c.before, c.now]).toEqual([1 / 7, 9 / 21]);
    expect(c.clear).toBeNull();
    const oneDay = rows(
      Array.from(
        { length: 20 },
        (_, i) => [`q${i}`, 28, (d: number) => d === 27] as [string, number, (d: number) => boolean],
      ),
    );
    expect(changeOf(oneDay, day(27))).toEqual({ before: 0, now: 1, clear: null });
  });
});

describe('the bands keep their promise (simulation, fixed seed)', () => {
  let seed = 5;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const inv = (x: number) => 1 / (1 + Math.exp(-x));
  const logit = (p: number) => Math.log(p / (1 - p));
  const day = (d: number) => `2026-12-${String(d + 1).padStart(2, '0')}`;
  const site = (k: number, days: number, mean: number, spread: number, shift: number, lift = 0) => {
    const own = Array.from({ length: k }, () => logit(mean) + spread * normal());
    const rows: Array<{ question: string; day: string; yes: boolean }> = [];
    for (let d = 0; d < days; d++) {
      const s = shift * normal();
      for (let q = 0; q < k; q++)
        if (rnd() >= 0.1)
          rows.push({ question: `q${q}`, day: day(d), yes: rnd() < inv(own[q]! + s + (d >= days - 7 ? lift : 0)) });
    }
    let truth = 0;
    for (const b of own) {
      let t = 0;
      for (let j = 0; j < 200; j++) t += inv(b + shift * normal());
      truth += t / 200 / k;
    }
    return { rows, truth };
  };
  const corners: Array<[number, number, number, number, number]> = [
    [1, 7, 0.1, 0, 0],
    [3, 7, 0.3, 1, 0],
    [3, 28, 0.02, 2, 0],
    [3, 28, 0.5, 1, 0.5],
    [5, 28, 0.3, 2, 1],
    [20, 14, 0.3, 2, 1],
    [20, 28, 0.5, 2, 1],
  ];

  test('later weeks fall inside the 95% band at least 93% of the time', () => {
    for (const [k, days, mean, spread, shift] of corners) {
      let held = 0;
      for (let i = 0; i < 400; i++) {
        const { rows, truth } = site(k, days, mean, spread, shift);
        const s = shareOf(rows);
        if (s.low !== null && s.low <= truth + 1e-9 && truth <= s.high! + 1e-9) held++;
      }
      expect(
        held / 400,
        `${k} questions, ${days} days, ${mean}, spread ${spread}, shift ${shift}`,
      ).toBeGreaterThanOrEqual(0.93);
    }
  });

  test('with no change, at most 5% of weeks say up or down; a big real lift is caught with 10 or more questions', () => {
    for (const [k, , mean, spread, shift] of corners) {
      let said = 0;
      for (let i = 0; i < 400; i++) if (changeOf(site(k, 28, mean, spread, shift).rows, day(21)).clear) said++;
      expect(said / 400, `${k} questions, ${mean}, spread ${spread}, shift ${shift}`).toBeLessThanOrEqual(0.05);
    }
    let caught = 0;
    for (let i = 0; i < 400; i++) if (changeOf(site(10, 28, 0.3, 1, 0, 1.5).rows, day(21)).clear === 'up') caught++;
    expect(caught / 400).toBeGreaterThan(0.9);
  });
});

describe('coverage: how much of what ChatGPT searches has been seen', () => {
  test('the estimate tracks the true share seen without bias, and gets closer with more searches', () => {
    const run = (n: number) => {
      let seed = 7;
      const rand = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
      const weights = Array.from({ length: 40 }, (_, i) => 1 / (i + 1));
      const total = weights.reduce((a, b) => a + b, 0);
      const probs = weights.map((x) => x / total);
      let err = 0;
      let bias = 0;
      for (let s = 0; s < 300; s++) {
        const counts = new Map<number, number>();
        for (let d = 0; d < n; d++) {
          let r = rand();
          let k = 0;
          while (k < probs.length - 1 && r > probs[k]!) r -= probs[k++]!;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const truth = [...counts.keys()].reduce((a, k) => a + probs[k]!, 0);
        const est = coverageOf([...counts.values()].map((times) => ({ times })))!;
        err += Math.abs(est - truth) / 300;
        bias += (est - truth) / 300;
      }
      return { err, bias };
    };
    const at60 = run(60);
    const at120 = run(120);
    expect(Math.abs(at60.bias)).toBeLessThan(0.01);
    expect(Math.abs(at120.bias)).toBeLessThan(0.01);
    expect(at60.err).toBeLessThan(0.07);
    expect(at120.err).toBeLessThan(at60.err * 0.75);
  });

  test('a known case by hand, and too few searches to say', () => {
    expect(coverageOf([{ times: 1 }, { times: 1 }, { times: 2 }, { times: 38 }])!).toBeCloseTo(0.95351, 4);
    expect(coverageOf([{ times: 20 }, { times: 19 }])).toBeNull();
    expect(coverageOf([{ times: 20 }, { times: 20 }])).toBe(1);
  });
});

describe("one site's atlas", () => {
  test('found, picked and knew come from ChatGPT answers only; the searches where the site was missing are grouped', async () => {
    const site = await createSite({ domain: 'folk.app', name: 'Folk' });
    await w.watchQuestion(site, 'What is the best CRM for a small startup?', true);
    await w.watchQuestion(site, 'Which CRM imports Gmail contacts?', true);
    const ids = await db.all<{ id: string; engine: string; question: string }>(
      'SELECT id, engine, question FROM ai_questions ORDER BY question, engine',
    );
    const row = async (id: string) =>
      (await db.get<Record<string, unknown>>(
        'SELECT id, engine, question, location, language, every_days, next_at, last_at FROM ai_questions WHERE id = ?',
        id,
      ))! as never;
    const gpt = ids.filter((q) => q.engine === 'chatgpt');
    const gemini = ids.find((q) => q.engine === 'gemini')!;
    const t = Date.UTC(2026, 11, 1);
    const answer = (found: boolean, cited: boolean, named: boolean, searches: string[]) => ({
      markdown: named ? '1. **Folk** imports Gmail in one click.\n2. **HubSpot**' : '1. **HubSpot**\n2. **Pipedrive**',
      sources: cited ? [{ url: 'https://folk.app/gmail' }] : [{ url: 'https://hubspot.com/' }],
      brands: named ? ['Folk', 'HubSpot'] : ['HubSpot', 'Pipedrive'],
      model: 'gpt-4o',
      searches,
      retrieved: found
        ? [{ url: 'https://www.folk.app/crm?utm_source=chatgpt.com' }]
        : [{ url: 'https://hubspot.com/' }],
    });
    const [gmail, startup] = gpt[0]!.question.startsWith('Which') ? [gpt[0]!, gpt[1]!] : [gpt[1]!, gpt[0]!];
    await w.saveAnswer(await row(gmail.id), '2026-12-01', answer(true, true, true, ['crm gmail import']), t);
    await w.saveAnswer(
      await row(gmail.id),
      '2026-12-02',
      answer(true, false, true, ['crm that imports gmail contacts']),
      t + 86_400_000,
    );
    await w.saveAnswer(
      await row(startup.id),
      '2026-12-01',
      answer(false, false, true, ['best crm for startups 2026', 'cheap crm small team']),
      t,
    );
    await w.saveAnswer(
      await row(startup.id),
      '2026-12-02',
      answer(false, false, false, ['best CRMs for startups 2026']),
      t + 86_400_000,
    );
    await w.saveAnswer(
      await row(gemini.id),
      '2026-12-02',
      { markdown: '1. **HubSpot**', sources: [], brands: ['HubSpot'], model: 'gemini' },
      t + 86_400_000,
    );

    const a = await aiAtlas(site, Date.UTC(2026, 11, 3));
    expect([a.answers, a.measured]).toEqual([5, 4]);
    expect([a.found.yes, a.found.answers, a.found.questions]).toEqual([2, 4, 2]);
    expect([a.picked.yes, a.picked.answers]).toEqual([1, 2]);
    expect([a.knew.yes, a.knew.answers]).toEqual([1, 4]);
    expect(a.missed.map((g) => [g.label, g.times, g.days])).toEqual([
      ['best crm for startups 2026', 2, 2],
      ['cheap crm small team', 1, 1],
    ]);
    expect(a.questions.map((q) => [q.question, q.found, q.asked])).toEqual([
      ['What is the best CRM for a small startup?', 0, 2],
      ['Which CRM imports Gmail contacts?', 2, 2],
    ]);
  });
});
