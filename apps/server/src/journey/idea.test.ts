import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db } from '../db/app';
import { purgeSiteData } from '../sites/purge';
import { CREDIT, evidenceOf, INSTEAD_RE, QUESTIONS, verdictOf, type Facts } from './idea';

const base: Facts = {
  people: 400,
  returned: 60,
  paid: 4,
  renewed: 1,
  buyersFrom: [
    { source: 'Reddit', n: 2 },
    { source: 'Google', n: 1 },
    { source: 'Direct', n: 1 },
  ],
  buyers: 4,
  buyerPages: [
    { path: '/pricing', n: 4 },
    { path: '/templates', n: 3 },
  ],
  insteadSearches: [{ query: 'notion alternative for invoices', impressions: 120 }],
  deepVisits: 12,
  aiNow: 0.09,
  aiBefore: 0.04,
};

describe('the idea check: is getting found the problem?', () => {
  test('too few people to judge: getting found comes first', () => {
    expect(verdictOf({ ...base, people: 30, returned: 0, paid: 0 }).kind).toBe('found');
  });

  test('people come but nobody comes back or pays: it says search is not the problem, with the numbers', () => {
    const v = verdictOf({ ...base, people: 400, returned: 8, paid: 0, renewed: 0 });
    expect(v.kind).toBe('product');
    expect(v.said).toContain('400 people');
    expect(v.said).toContain('8 came back');
    expect(v.said).toContain('nobody paid');
  });

  test('people come back or pay: getting found is worth the work', () => {
    expect(verdictOf(base).kind).toBe('working');
    // One sale is enough to say people stay, however few came back.
    expect(verdictOf({ ...base, returned: 2, paid: 1 }).kind).toBe('working');
  });

  test('nobody at all: nothing to read, and nothing made up', () => {
    expect(verdictOf({ ...base, people: 0, returned: 0, paid: 0, renewed: 0 }).kind).toBe('unknown');
  });

  test('each question gets what the numbers say, or nothing when there is nothing to measure', () => {
    const e = evidenceOf(base, true);
    // First-time buyers and customers renewing are two groups: "269 paid and 357 paid again" can't be read as
    // true.
    expect(e.demand.said).toBe(
      'In 30 days 400 people came: 60 came back on another day and 4 bought for the first time. 1 customer paid again.',
    );
    expect(evidenceOf({ ...base, paid: 269, renewed: 357 }, true).demand.said).toEndWith(
      '269 bought for the first time. 357 customers paid again.',
    );
    expect(evidenceOf({ ...base, renewed: 0 }, true).demand.said).toEndWith('4 bought for the first time.');
    expect(e.today.said).toBe('People search for other ways: "notion alternative for invoices".');
    expect(e.who.said).toBe('Your 4 people who paid in 90 days first came from Reddit (2), Google (1), Direct (1).');
    expect(e.wedge.said).toBe('Of 4 people who paid, 4 opened /pricing, 3 opened /templates.');
    expect(e.future.said).toBe('9% of visits come from AI answers now, 4% three months ago.');
    const none = evidenceOf(
      {
        ...base,
        people: 0,
        buyers: 0,
        buyersFrom: [],
        buyerPages: [],
        deepVisits: 0,
        aiNow: null,
        aiBefore: null,
        insteadSearches: null,
      },
      false,
    );
    expect([none.demand.said, none.who.said, none.wedge.said, none.watch.said, none.future.said]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(none.today.said).toContain('Connect Search Console');
  });

  test('the six questions credit where they come from', () => {
    expect(QUESTIONS.map((q) => q.id)).toEqual(['demand', 'today', 'who', 'wedge', 'watch', 'future']);
    expect(CREDIT.words).toContain('gstack');
    expect(CREDIT.words).toContain('MIT');
    expect(CREDIT.url).toBe('https://github.com/garrytan/gstack');
  });

  test('searches that name another way are found, ordinary ones are not', () => {
    const re = new RegExp(INSTEAD_RE.replace('(?i)', ''), 'i');
    expect(
      ['notion alternative', 'canva vs figma', 'apps like trello', 'invoice tool instead of excel'].every((q) =>
        re.test(q),
      ),
    ).toBe(true);
    expect(['invoice template india', 'gst invoice format', 'likely'].some((q) => re.test(q))).toBe(false);
  });
});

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
  return { site, owner: `rt_s=${await createSession(owner.id)}`, viewer: `rt_s=${await createSession(viewer.id)}` };
}
const ask = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('the idea check on the screen', () => {
  test('an answer is kept, read back at once, changed, and forgotten when emptied', async () => {
    const w = await workspace('idea');
    const path = `/api/sites/${w.site.id}/idea`;
    expect((await ask(w.owner, 'PUT', `${path}/demand`, { answer: '  Two shops pay me every month.  ' })).status).toBe(
      200,
    );
    const read = async () =>
      (await (await ask(w.owner, 'GET', path)).json()) as {
        questions: Array<{ id: string; answer: string; answeredAt: number | null }>;
        credit: { url: string };
      };
    let got = await read();
    expect(got.questions.find((q) => q.id === 'demand')?.answer).toBe('Two shops pay me every month.');
    expect(got.questions.find((q) => q.id === 'today')?.answeredAt).toBeNull();
    expect(got.credit.url).toBe('https://github.com/garrytan/gstack');
    await ask(w.owner, 'PUT', `${path}/demand`, { answer: 'Three shops now.' });
    expect((await read()).questions.find((q) => q.id === 'demand')?.answer).toBe('Three shops now.');
    await ask(w.owner, 'PUT', `${path}/demand`, { answer: '   ' });
    got = await read();
    expect(got.questions.find((q) => q.id === 'demand')?.answeredAt).toBeNull();
  });

  test('a viewer can read the check but not write in it; no unknown question, no endless answer', async () => {
    const w = await workspace('ideaview');
    const path = `/api/sites/${w.site.id}/idea`;
    expect((await ask(w.viewer, 'GET', path)).status).toBe(200);
    expect((await ask(w.viewer, 'PUT', `${path}/demand`, { answer: 'mine' })).status).toBe(403);
    expect((await ask(w.owner, 'PUT', `${path}/salary`, { answer: 'x' })).status).toBe(404);
    expect((await ask(w.owner, 'PUT', `${path}/demand`, { answer: 'x'.repeat(2001) })).status).toBe(400);
    expect((await ask(w.owner, 'PUT', `${path}/demand`, { nope: 1 })).status).toBe(400);
  });

  test('deleting the site deletes its answers', async () => {
    const w = await workspace('ideapurge');
    await ask(w.owner, 'PUT', `/api/sites/${w.site.id}/idea/who`, { answer: 'Asha, who runs a print shop' });
    expect(
      (await db.get<{ n: number }>('SELECT count(*) AS n FROM idea_answers WHERE site_id = ?', w.site.id))?.n,
    ).toBe(1);
    await purgeSiteData(w.site.id).catch(() => undefined);
    expect(
      Number((await db.get<{ n: number }>('SELECT count(*) AS n FROM idea_answers WHERE site_id = ?', w.site.id))?.n),
    ).toBe(0);
  });
});
