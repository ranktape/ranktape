import { describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { createSite } from '../db/app';
import {
  forgetTold,
  leftOut,
  ownerPart,
  questionsFor,
  saveTold,
  toldAbout,
  toldOf,
  type Known,
  type Told,
} from './interview';
import { writingCheck, writingReads } from './writing';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);
let n = 0;
async function shop() {
  const user = await createUser({
    email: `ask-${stamp}-${++n}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam('Ask', user.id);
  const site = await createSite({ domain: `ask-${stamp}-${n}.example`, teamId: team.id });
  const key = async (scope: 'read' | 'write') => (await createApiKey(team.id, 'ask', scope, user.id)).key;
  return { site, key };
}

const NOTHING: Known = {
  product: '',
  holes: [],
  searches: [],
  searchDays: null,
  stops: [],
  priceCopies: [],
  ends: [],
  ai: [],
  buyers: 0,
};
const SHOP: Known = {
  product: 'running shoes',
  holes: [
    {
      question: 'how long do running shoes last',
      pages: 6,
      needs: ['how to tell the foam is dead', 'does washing them shorten it?', 'a third'],
    },
  ],
  searches: [
    {
      query: 'shoes for flat feet',
      page: 'https://shoes.example/flat-feet',
      clicks: 0,
      impressions: 1240,
      position: 11.4,
    },
    { query: 'clean suede shoes', page: 'https://shoes.example/blog/suede', clicks: 12, impressions: 300, position: 4 },
    { query: 'shoe size chart', page: 'https://shoes.example/sizes', clicks: 1, impressions: 90, position: 8 },
    { query: 'seen by nobody', page: 'https://shoes.example/x', clicks: 0, impressions: 4, position: 60 },
  ],
  searchDays: 28,
  stops: [
    { label: 'Add to cart', path: '/shoes/light-one', visits: 14 },
    { label: 'Twice is chance', path: '/y', visits: 2 },
  ],
  priceCopies: [{ path: '/shoes/light-one', visits: 9 }],
  ends: [
    { path: '/checkout', visits: 40, exits: 31 },
    { path: '/blog/suede', visits: 400, exits: 390 },
  ],
  ai: [
    {
      question: 'What are the best running shoes for flat feet?',
      asked: 6,
      without: 5,
      others: ['Brooks', 'Asics', 'Hoka'],
    },
  ],
  buyers: 3,
};

describe('the questions', () => {
  test('each stands on a number of this website, and says it', () => {
    const got = questionsFor(SHOP, [], null, 10);
    expect(got.map((q) => [q.ask, q.why])).toEqual([
      [
        'how to tell the foam is dead?',
        'People type “how long do running shoes last”, and none of the 6 pages that were read for it says this.',
      ],
      [
        'does washing them shorten it?',
        'People type “how long do running shoes last”, and none of the 6 pages that were read for it says this.',
      ],
      [
        'Somebody asks you: “shoes for flat feet”. What do you tell them?',
        'Google showed this site for it 1,240 times in 28 days, at place 11, and nobody pressed.',
      ],
      [
        'Somebody asks you: “clean suede shoes”. What do you tell them?',
        'Google showed this site for it 300 times in 28 days, at place 4, and 12 pressed.',
      ],
      [
        'People hold still over “Add to cart” on /shoes/light-one and don’t press. What do customers ask you right before they decide?',
        '14 visits in 30 days.',
      ],
      [
        'People copy the price on /shoes/light-one. What do they compare it with, and what do they get from you that isn’t there?',
        '9 visits copied it in 30 days.',
      ],
      [
        'Ask an AI “What are the best running shoes for flat feet?” and it names Brooks and Asics, not you. Who is better off with them, and who with you?',
        '5 of 6 AI answers in 28 days left this site out.',
      ],
      [
        'Think of the last person who paid. What nearly stopped them, and what made them do it?',
        '3 visits ended in a purchase in 30 days.',
      ],
      [
        'About “running shoes”: what did you try, count or measure yourself?',
        'Only the owner can know this. It is on no other page.',
      ],
      [
        'About “running shoes”: what do most people get wrong?',
        'Only the owner can know this. It is on no other page.',
      ],
    ]);
    // A blog page where reading ends is no question, and neither is anything seen once or twice.
    expect(JSON.stringify(questionsFor(SHOP, [], null, 10))).not.toMatch(/Twice is chance|seen by nobody|390/);
  });

  test('for a page about flat feet, what touches it leads, then questions on that subject', () => {
    const got = questionsFor(SHOP, [], 'running shoes for flat feet', 5).map(
      (q) => q.id.split(':')[0] + (q.id.startsWith('always') ? `:${q.id.split(':')[1]}` : ''),
    );
    expect(got).toEqual(['need', 'need', 'search', 'ai', 'always:did']);
    const other = questionsFor(SHOP, [], 'gift cards', 5);
    expect(other.slice(0, 4).every((q) => q.ask.startsWith('About “gift cards”:'))).toBe(true);
    expect(other[4]!.ask).toBe('how to tell the foam is dead?');
  });

  test('a website nobody has visited yet still gets questions, and none that names a number', () => {
    const got = questionsFor(NOTHING, [], null, 10);
    expect(got.map((q) => q.ask)).toEqual([
      'What did you try, count or measure yourself?',
      'What do most people get wrong?',
      'When did it last go wrong, for you or a customer, and what fixed it?',
      'What does it really cost, in money or hours, and what makes it cost more?',
    ]);
    expect(JSON.stringify(got)).not.toMatch(/\d/);
  });

  test('what was answered is not asked again, and the two about the business are answered once for every page', () => {
    const all = questionsFor(SHOP, [], null, 10);
    const told = all.slice(0, 3).map(({ id }) => ({ id }));
    const next = questionsFor(SHOP, told, null, 10);
    for (const t of told) expect(next.map((q) => q.id)).not.toContain(t.id);
    const business = [{ id: 'always:not' }, { id: 'always:first' }];
    for (const about of [null, 'gift cards', 'flat feet'])
      expect(questionsFor(NOTHING, business, about, 10).some((q) => /should not buy|ask you first/.test(q.ask))).toBe(
        false,
      );
  });
});

describe('what the owner said', () => {
  test('is kept in their words, takes the place of the earlier answer, and can be taken back', async () => {
    const { site } = await shop();
    await saveTold(
      site,
      [
        {
          id: 'search:flat-foot',
          question: 'Somebody asks you: “shoes for flat feet”.',
          answer: 'I tell them to\nwet a foot first.\u0007',
          about: 'shoes for flat feet',
          page: 'https://x.example/flat-feet?a=1',
        },
      ],
      'ai',
    );
    expect(await toldOf(site.id)).toMatchObject([
      {
        id: 'search:flat-foot',
        answer: 'I tell them to\nwet a foot first.',
        page: '/flat-feet',
        about: 'shoes for flat feet',
      },
    ]);
    await saveTold(
      site,
      [{ id: 'search:flat-foot', question: 'Somebody asks you.', answer: 'Now I send them to a runner’s shop.' }],
      'ai',
    );
    expect((await toldOf(site.id)).map((t) => t.answer)).toEqual(['Now I send them to a runner’s shop.']);
    expect([
      await forgetTold(site, 'search:flat-foot'),
      await forgetTold(site, 'search:flat-foot'),
      await toldOf(site.id),
    ]).toEqual([true, false, []]);
  });

  test('ten answers sent at the same moment are all kept', async () => {
    const { site } = await shop();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        saveTold(site, [{ question: `Question number ${i}?`, answer: `Answer ${i}` }], 'ai'),
      ),
    );
    expect((await toldOf(site.id)).map((t) => t.answer).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `Answer ${i}`),
    );
  });

  test('a full list says so: nothing the owner said is dropped to make room', async () => {
    const { site } = await shop();
    await saveTold(
      site,
      Array.from({ length: 300 }, (_, i) => ({ id: `own:${i}`, question: `Question ${i}?`, answer: `Answer ${i}` })),
      'ai',
    );
    await expect(saveTold(site, [{ question: 'One more?', answer: 'Yes, one.' }], 'ai')).rejects.toThrow(
      '300 answers are kept',
    );
    // Saying one of them anew still works.
    await saveTold(site, [{ id: 'own:7', question: 'Question 7?', answer: 'New words.' }], 'ai');
    const all = await toldOf(site.id);
    expect([all.length, all.find((t) => t.id === 'own:7')!.answer]).toEqual([300, 'New words.']);
  });

  const said = (ask: string, answer: string, about: string | null = null, id = ask): Told => ({
    id,
    ask,
    answer,
    about,
    page: null,
    at: 0,
    by: 'ai',
  });
  test('a draft that uses it is fine; one that leaves it out hears which', () => {
    const told = [
      said(
        'Which pair comes back most?',
        'The lightest one. Their feet hurt by week two, 31 of 40 returns.',
        'light running shoes',
      ),
      said('Who should not buy?', 'Nurses: they stand, they do not run.', null, 'always:not'),
    ];
    expect(
      leftOut(
        told,
        'Light shoes feel great in the shop. By week two feet hurt: 31 of our 40 returns were the lightest pair.',
      ).map((t) => t.id),
    ).toEqual(['always:not']);
    expect(leftOut(told, 'Finding the right running shoe can make all the difference.')).toHaveLength(2);
    expect(toldAbout(told, 'light shoes for running').map((t) => t.id)).toEqual([
      'Which pair comes back most?',
      'always:not',
    ]);
    expect(toldAbout(told, 'gift cards').map((t) => t.id)).toEqual(['always:not']);
  });

  test('it comes back in the brief, and in the writing check', async () => {
    const { site } = await shop();
    const before = await ownerPart(site, 'shoes for flat feet');
    expect(before).not.toHaveProperty('owner_said');
    expect(before.ask_the_owner_first).toHaveLength(4);
    await saveTold(
      site,
      [
        {
          question: 'About “shoes for flat feet”: what did you try, count or measure yourself?',
          answer:
            'We measured 212 customers with ink and paper. 58 had flat feet and 41 of them bought the wrong pair before.',
          about: 'shoes for flat feet',
        },
      ],
      'ai',
    );
    expect((await ownerPart(site, 'shoes for flat feet')).owner_said).toMatchObject([
      { owner_said: expect.stringContaining('212 customers') },
    ]);
    const real = writingReads.searches;
    writingReads.searches = async () => null;
    try {
      const empty = await writingCheck(site, {
        text: '# Shoes for flat feet\n\nFinding the right pair can be hard.',
        query: 'shoes for flat feet',
      });
      expect(empty.only_you_know).toMatchObject({
        owner_said: 1,
        not_in_the_draft: [{ owner_said: expect.stringContaining('ink and paper') }],
      });
      const used = await writingCheck(site, {
        text: '# Shoes for flat feet\n\nWe measured 212 customers with ink on paper. 58 had flat feet, and 41 of them had bought the wrong pair before.',
        query: 'shoes for flat feet',
      });
      expect(used.only_you_know).toEqual({ owner_said: 1 });
      expect(
        (await writingCheck(site, { text: '# Gift cards\n\nThey never end.', query: 'gift cards' })).only_you_know,
      ).toEqual({ owner_said: 0, how: expect.stringContaining('interview') });
    } finally {
      writingReads.searches = real;
    }
  });
});

describe('through the door an AI uses', () => {
  const call = async (key: string, name: string, args: object) => {
    const res = await app.request('/mcp?tools=all', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const { result } = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    return { failed: Boolean(result.isError), text: result.content.map((c) => c.text).join('\n') };
  };

  test('ask, keep, and the next time that question is gone and the answer is there', async () => {
    const { site, key } = await shop();
    const write = await key('write');
    const first = JSON.parse(
      (await call(write, 'interview', { site: site.domain, about: 'gift cards', many: 3 })).text.split('\n')[0]!,
    );
    expect(first.questions).toHaveLength(3);
    const q = first.questions[0];
    const kept = await call(write, 'save_answers', {
      site: site.domain,
      answers: [
        {
          id: q.id,
          question: q.ask,
          answer: 'Half of them are never used. We send a note after 90 days.',
          about: 'gift cards',
        },
      ],
    });
    expect(kept.failed).toBe(false);
    const second = JSON.parse(
      (await call(write, 'interview', { site: site.domain, about: 'gift cards' })).text.split('\n')[0]!,
    );
    expect(second.questions.map((x: { id: string }) => x.id)).not.toContain(q.id);
    expect(second.owner_said_before).toMatchObject([
      { id: q.id, owner_said: 'Half of them are never used. We send a note after 90 days.' },
    ]);
  });

  test('a key that may only read keeps nothing, and somebody else’s key sees nothing', async () => {
    const [mine, other] = [await shop(), await shop()];
    expect(
      (
        await call(await mine.key('read'), 'save_answers', {
          site: mine.site.domain,
          answers: [{ question: 'Who?', answer: 'Me, only.' }],
        })
      ).failed,
    ).toBe(true);
    await saveTold(mine.site, [{ question: 'Who?', answer: 'A secret of the trade.' }], 'ai');
    const peek = await call(await other.key('write'), 'interview', { site: mine.site.domain });
    expect([peek.failed, peek.text.includes('secret of the trade')]).toEqual([true, false]);
    const theirs = { headers: { authorization: `Bearer ${await other.key('write')}` } };
    expect((await app.request(`/api/sites/${mine.site.id}/grow/told`, theirs)).status).toBeGreaterThanOrEqual(400);
    expect((await toldOf(mine.site.id)).length).toBe(1);
  });
});
