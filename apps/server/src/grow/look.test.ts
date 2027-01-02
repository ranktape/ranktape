import { afterAll, beforeEach, describe, expect, test } from 'bun:test';

const { createSite, db } = await import('../db/app');
const { createTeam, createUser } = await import('../auth/accounts');
const { removeServerKey, setServerKey } = await import('../ops/keys');
const { noteBalance, pageIn, plainAnswer, PRICE, useFetch } = await import('../suppliers/dataforseo');
const { used } = await import('../spend/usage');
const { LIMITS } = await import('../spend/limits');
const { library } = await import('./traffic');
const { outside } = await import('./spots');
const { normalizeProfile } = await import('./profile');
const { chooseLookMarket, lookMarket, marketOf } = await import('./market');
const { ideasFor, lookNow, looksView, readAi, readGoogle, waysIn } = await import('./look');
const {
  checkedDraft,
  factsFor,
  nearOf,
  nearestPage,
  outsidePage,
  pageByTitle,
  ruleDraft,
  saysMore,
  sellersOf,
  showsPrices,
} = await import('./lookplan');
type Look = import('./look').Look;
type Site = import('../db/app').Site;

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const task = (cost: number, result: unknown[]) =>
  answer({ status_code: 20000, cost, tasks: [{ id: 't1', status_code: 20000, status_message: 'Ok.', cost, result }] });

const PAGE = [
  ['maccy.example', 'https://maccy.example/', 'Maccy - macOS clipboard manager'],
  [
    'reddit.com',
    'https://www.reddit.com/r/macapps/comments/1/best/',
    'What is the best clipboard manager app for Mac, and why?',
  ],
  ['zapier.com', 'https://zapier.com/blog/best-clipboard-manager-mac/', '8 best clipboard managers for Mac in 2026'],
  ['snapkeep.example', 'https://snapkeep.example/mac', 'Snapkeep: a clipboard for your Mac'],
  ['paste.example', 'https://paste.example/', 'Paste, the clipboard for Apple devices'],
] as const;
const door = (i: number) => `https://www.google.com/goto?url=CAES${i}&gsessionid=x`;
const mainPage = {
  items: [
    {
      type: 'ai_overview',
      markdown:
        'For most people,  [Highlight start] Maccy[Maccy](https://google.com/goto?url=CAESm) [Highlight end] is the free pick.\u2060Reddit +1[[1]](https://google.com/goto?url=CAESr)[[2]](https://google.com/goto?url=CAESz)\n\n### Others\n\n- [Paste](https://google.com/goto?url=CAESp) **:** Pinboards.',
      references: [
        { type: 'ai_overview_reference', source: 'Reddit', url: door(90) },
        { source: 'Zapier', url: door(91) },
      ],
    },
    ...PAGE.map(([host, , title], i) => ({
      type: 'organic',
      rank_absolute: i + 2,
      domain: 'google.com',
      url: door(i),
      title,
      breadcrumb: `https://${host} › page`,
      checks: i ? null : ['from_web'],
    })),
    {
      type: 'people_also_ask',
      items: [{ title: 'Does a Mac have a clipboard manager?' }, { title: 'Is Maccy free?' }],
    },
    {
      type: 'related_searches',
      items: ['clipboard manager for mac free', 'Maccy clipboard for mac', 'clipboard history mac app'],
    },
  ],
};
const DRAFT = {
  address: '/clipboard-manager-for-mac',
  title: 'Clipboard manager for Mac: Snapkeep',
  first: 'Snapkeep keeps everything you copy on your Mac.',
  parts: ['What a clipboard manager does', 'Does a Mac have one already?', 'What it costs'],
  bring: ['What one customer uses it for', 'Your price'],
  easier: [1],
};
const google = (open: boolean) =>
  PAGE.map(([host, url, title], i) => ({
    type: 'organic',
    rank_absolute: i + 1,
    rank_group: i + 1,
    domain: open ? host : 'google.com',
    url: open ? url : `https://www.google.com/goto?url=CAES${i}`,
    title,
    breadcrumb: `https://${host} › x`,
    description: `About ${title}`,
  }));
const chatgpt = {
  model: 'gpt-6',
  markdown: 'Here are the best options.\n\n**1. Maccy** (Best free)\n\n- Free\n\n**2. Paste**\n\n- Pinboards',
  sources: [
    { url: 'https://maccy.example/?utm_source=chatgpt.com', domain: 'maccy.example', title: 'Maccy' },
    {
      url: 'https://zapier.com/blog/best-clipboard-manager-mac/',
      domain: 'zapier.com',
      title: 'The 8 best clipboard managers for Mac',
    },
  ],
  brand_entities: [{ title: 'Maccy' }, { title: 'Paste' }],
  fan_out_queries: ['best clipboard managers for mac 2026 comparison'],
  search_results: [
    { url: 'https://snapkeep.example/mac', domain: 'snapkeep.example', title: 'Snapkeep' },
    { url: 'https://zapier.com/blog/best-clipboard-manager-mac/', domain: 'zapier.com' },
  ],
};

let asked: string[] = [];
let gptFails = false;
let googleFails = false;
let mainFails = false;
let smallSays: string | null = JSON.stringify(DRAFT);
let sent: Array<Record<string, unknown>> = [];
let n = 0;
async function shop(timezone = 'UTC'): Promise<Site> {
  const owner = await createUser({
    email: `look-${Date.now()}-${++n}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const team = await createTeam(`Look ${n}`, owner.id);
  return createSite({ name: 'Snapkeep', domain: 'snapkeep.example', teamId: team.id, timezone });
}
const settled = async (site: Site) => {
  for (let i = 0; i < 200; i++) {
    const v = await looksView(site);
    const l = v.looks[0];
    if (l && l.google.state !== 'asking' && l.ai.state !== 'asking' && l.plan?.state !== 'asking') return v;
    await Bun.sleep(5);
  }
  throw new Error('the look never came');
};

// The next file finds everything as it was: these stand-ins are shared by every test of the run.
const was = { outside: { ...outside }, read: outsidePage.read, library: { ...library } };
afterAll(() => {
  Object.assign(outside, was.outside);
  Object.assign(library, was.library);
  outsidePage.read = was.read;
});

beforeEach(async () => {
  asked = [];
  gptFails = false;
  googleFails = mainFails = false;
  smallSays = JSON.stringify(DRAFT);
  sent = [];
  outside.suggest = () => async (q: string) =>
    q === 'clipboard manager for mac '
      ? ['clipboard manager for mac reddit', 'clipboard manager for mac with images', 'paste for mac']
      : [];
  outsidePage.read = async () => null;
  outside.map = async () => {
    throw new Error('no map on this computer');
  };
  for (const x of ['spend', 'bought_answers', 'bought_wants']) await db.run(`DELETE FROM ${x}`);
  await db.run("DELETE FROM sites WHERE domain LIKE '%.example'");
  await setServerKey('dataforseo_login', 'me@example.com');
  await setServerKey('dataforseo_password', 'secret');
  noteBalance(40);
  useFetch(async (url, init) => {
    const body = (JSON.parse(String(init.body ?? '[]')) as Array<Record<string, unknown>>)[0] ?? {};
    const broken = () =>
      answer({
        status_code: 20000,
        cost: 0,
        tasks: [{ id: 't', status_code: 50000, status_message: 'Internal Error.', cost: 0, result: null }],
      });
    const which = url.includes('llm_responses')
      ? 'small ai'
      : url.includes('chat_gpt')
        ? 'chatgpt'
        : url.includes('web_mode')
          ? 'web tab'
          : url.includes('google/organic')
            ? 'google'
            : url;
    asked.push(`${which}${body.keyword ? `: ${body.keyword}` : ''}`);
    sent.push({ which, ...body });
    // Nobody answers in no time: whoever presses twice does it while the first is on its way.
    await Bun.sleep(8);
    if (which === 'small ai')
      return smallSays === null
        ? broken()
        : task(PRICE.smallAi, [{ items: [{ type: 'message', sections: [{ type: 'text', text: smallSays }] }] }]);
    if (which === 'chatgpt') return gptFails ? broken() : task(PRICE.aiNow, [chatgpt]);
    if (which === 'google') return googleFails || mainFails ? broken() : task(PRICE.serpMain, [mainPage]);
    if (which === 'web tab') return googleFails ? broken() : task(PRICE.serpPage, [{ items: google(false) }]);
    return answer({ status_code: 20000, cost: 0, tasks: [] });
  });
});

// Other files share this process, and which one comes next differs from one system to another: nobody
// inherits these.
afterAll(async () => {
  for (const k of ['dataforseo_login', 'dataforseo_password'] as const) await removeServerKey(k);
});

describe('see it live', () => {
  test('one press: Google as people see it, ChatGPT and a plan, each once, and it is one look of the month', async () => {
    const site = await shop();
    const first = await lookNow(site, '  clipboard   manager for mac ');
    expect([first.query, first.google.state, first.ai.state, first.plan?.state]).toEqual([
      'clipboard manager for mac',
      'asking',
      'asking',
      'asking',
    ]);
    // Pressed again while it is on its way: the same look, nothing bought twice.
    await lookNow(site, 'Clipboard manager for Mac');
    const v = await settled(site);
    expect(asked.sort()).toEqual([
      'chatgpt: clipboard manager for mac',
      'google: clipboard manager for mac',
      'small ai',
    ]);
    expect(v.looks).toHaveLength(1);
    const l = v.looks[0]!;
    if (l.google.state !== 'here' || l.ai.state !== 'here' || l.plan?.state !== 'here')
      throw new Error('all of it is here');
    const g = l.google.side;
    expect(g.place).toBe(4);
    expect(g.results.map((r) => [r.place, r.host, r.who])).toEqual([
      [1, 'maccy.example', null],
      [2, 'reddit.com', null],
      [3, 'zapier.com', null],
      [4, 'snapkeep.example', 'you'],
      [5, 'paste.example', null],
    ]);
    // Google hides where a result goes; its own link still takes a person there.
    expect(g.results[1]).toMatchObject({ url: '', door: door(1) });
    expect(g.answer).toEqual({
      text: 'For most people, Maccy is the free pick.\n\n### Others\n\n- Paste: Pinboards.',
      sources: ['Reddit', 'Zapier'],
      named: false,
    });
    expect(g.asks).toEqual(['Does a Mac have a clipboard manager?', 'Is Maccy free?']);
    expect(l.ai.side).toMatchObject({
      named: false,
      position: null,
      searches: ['best clipboard managers for mac 2026 comparison'],
      read: 2,
      readYou: 'https://snapkeep.example/mac',
    });
    expect(await used(site.team_id!, 'looks')).toBe(1);
    expect(v.left).toBe(LIMITS.looks - 1);
  });

  test('Google is asked for the words as they were typed, from the country the owner sees it in, and held against the Web tab', async () => {
    const site = await shop('Asia/Kolkata');
    await lookNow(site, 'snapkeep', { wait: true });
    const g = sent.find((x) => x.which === 'google')!;
    // Without nfpr=1 Google answered "ranktape" with army name tapes, and told its owner they aren't there.
    expect(g).toMatchObject({
      keyword: 'snapkeep',
      search_param: '&nfpr=1',
      location_code: 2356,
      language_code: 'en',
      resolve_poisoned_results: true,
    });
    expect(sent.find((x) => x.which === 'chatgpt')).toMatchObject({ location_code: 2356 });
    const v = await looksView(site);
    expect([v.from.country, v.looks[0]!.from?.country]).toEqual(['IN', 'IN']);
    // The places followed for months stay in the country they were read in.
    expect((await marketOf(site)).country).toBe('US');
    await chooseLookMarket(site, 'DE', 'de');
    const moved = (await import('../db/app')).getSite(site.id)!;
    expect(await lookMarket(moved)).toMatchObject({ country: 'DE', language: 'de', from: 'you' });
    expect((await marketOf(moved)).country).toBe('US');
    await expect(chooseLookMarket(site, 'ZZ')).rejects.toThrow('Pick another country');
  });

  test('looked at again, it is the page as it is now: an answer from ten minutes ago is not shown as today’s', async () => {
    const site = await shop();
    await lookNow(site, 'clipboard manager for mac', { wait: true });
    await lookNow(site, 'clipboard manager for mac', { wait: true });
    // Twice in a minute is one purchase, and one of the month's looks.
    expect(asked.filter((a) => a.startsWith('google'))).toHaveLength(1);
    expect(await used(site.team_id!, 'looks')).toBe(1);
    await db.run('UPDATE bought_answers SET at = at - 600000');
    await library.write(
      site.id,
      'looks',
      (await library.read<Look[]>(site.id, 'looks', [])).map((l) => ({ ...l, at: l.at - 600_000 })),
    );
    await lookNow(site, 'clipboard manager for mac', { wait: true });
    expect(asked.filter((a) => a.startsWith('google'))).toHaveLength(2);
    expect(asked.filter((a) => a.startsWith('chatgpt'))).toHaveLength(2);
  });

  test('the main page doesn’t come: the plain Web tab stands in', async () => {
    mainFails = true;
    const site = await shop();
    const l = await lookNow(site, 'clipboard manager for mac', { wait: true });
    if (l.google.state !== 'here') throw new Error('Google is here');
    expect([l.google.side.place, l.google.side.answer]).toEqual([4, null]);
  });

  test('the plan: the page of theirs that is about it already, a draft, and the searches that fit first', async () => {
    const site = await shop();
    await library.write(
      site.id,
      'profile',
      normalizeProfile(
        site,
        {
          oneLine: 'Snapkeep keeps everything you copy on your Mac',
          areas: [
            {
              name: 'clipboard manager',
              searches: ['clipboard manager'],
              pages: ['/mac/clipboard-manager', '/pricing'],
            },
          ],
        },
        'ai',
        undefined,
        Date.now(),
      ),
    );
    const l = await lookNow(site, 'clipboard manager for mac', { wait: true });
    if (l.plan?.state !== 'here') throw new Error('the plan is here');
    expect(l.plan.side).toMatchObject({
      by: 'ai',
      page: '/mac/clipboard-manager',
      title: DRAFT.title,
      first: DRAFT.first,
      parts: DRAFT.parts,
    });
    // Neither where they look ("reddit"), nor a rival's name ("maccy"), nor the same search said again
    // ("free").
    expect(l.near!.map((x) => x.search)).toEqual(expect.arrayContaining(['clipboard manager for mac with images']));
    expect(l.near!.some((x) => /reddit|maccy/.test(x.search))).toBe(false);
    expect(l.near![0]!.fits).toBe(true);
  });

  test('the small AI doesn’t answer: the rules write the plan', async () => {
    smallSays = null;
    const site = await shop();
    const l = await lookNow(site, 'clipboard manager for mac', { wait: true });
    if (l.plan?.state !== 'here') throw new Error('the plan is here');
    expect(l.plan.side).toMatchObject({
      by: 'rule',
      address: '/clipboard-manager-for-mac',
      title: 'Clipboard manager for mac | Snapkeep',
      first: '',
      parts: ['Does a Mac have a clipboard manager?', 'Is Maccy free?'],
    });
  });

  test('their own name: no page to make, and nothing bought to plan one', async () => {
    const site = await shop();
    const l = await lookNow(site, 'snapkeep pricing', { wait: true });
    expect([l.plan, l.near]).toEqual([undefined, []]);
    expect(asked).not.toContain('small ai');
  });

  test('what to do comes from the two pages: their own page first, then the places both of them trust', async () => {
    const site = await shop();
    await lookNow(site, 'clipboard manager for mac');
    const { ways } = (await settled(site)).looks[0]!;
    expect(
      ways.map((w) =>
        'host' in w ? `${w.do} ${w.host} ${w.both ? 'both' : 'one'}` : `${w.do} ${'page' in w ? w.page : ''}`,
      ),
    ).toEqual([
      'better https://snapkeep.example/mac',
      'be-named https://snapkeep.example/mac',
      'be-on zapier.com both',
      'be-on reddit.com one',
    ]);
  });

  test('ChatGPT failing leaves Google’s page standing, says so in plain words, and costs nothing for ChatGPT', async () => {
    gptFails = true;
    const site = await shop();
    await lookNow(site, 'clipboard manager for mac');
    const l = (await settled(site)).looks[0]!;
    expect(l.google.state).toBe('here');
    expect(l.ai).toMatchObject({ state: 'failed', why: 'ChatGPT didn’t answer just now. Look again in a minute.' });
  });

  test('a look where neither came isn’t one of the month’s looks', async () => {
    gptFails = googleFails = true;
    const site = await shop();
    const l = await lookNow(site, 'clipboard manager for mac', { wait: true });
    expect([l.google.state, l.ai.state]).toEqual(['failed', 'failed']);
    expect((await looksView(site)).left).toBe(LIMITS.looks);
    // One of them came: that is a look.
    googleFails = false;
    await lookNow(site, 'clipboard manager for mac', { wait: true });
    expect((await looksView(site)).left).toBe(LIMITS.looks - 1);
  });

  test('a plan’s looks end, and it says when they start again', async () => {
    const site = await shop();
    const { count } = await import('../spend/usage');
    count(site.team_id!, 'looks', LIMITS.looks);
    await expect(lookNow(site, 'anything')).rejects.toThrow(/looks are used\. They start again on/);
    expect(asked).toEqual([]);
    expect((await looksView(site)).left).toBe(0);
  });

  test('a look cut off by a restart is said to be, instead of turning forever', async () => {
    const site = await shop();
    const since = Date.now() - 200_000;
    await library.write(site.id, 'looks', [
      {
        query: 'old one',
        at: since,
        google: { state: 'asking', since },
        ai: { state: 'asking', since },
      } satisfies Look,
    ]);
    expect((await looksView(site)).looks[0]!.google).toMatchObject({
      state: 'failed',
      why: 'This look was cut off. Look again.',
    });
  });

  test('nobody of theirs on the page: make one; first already: stay first; no advice before anything is seen', () => {
    const side = readGoogle(google(true) as never, 'nobody.example', ['Paste'], 1);
    expect(side.results.find((r) => r.host === 'paste.example')!.who).toBe('rival');
    const ai = readAi(
      { markdown: 'Try **Maccy**.', sources: [], brands: ['Maccy'], model: '' },
      { names: ['Nobody'], domain: 'nobody.example', rivals: [] },
      1,
    );
    expect(ai.searches).toBeNull();
    expect(waysIn({ google: { state: 'here', side }, ai: { state: 'here', side: ai } })[0]).toEqual({ do: 'make' });
    expect(
      waysIn({
        google: { state: 'here', side: readGoogle(google(true) as never, 'maccy.example', [], 1) },
        ai: { state: 'asking', since: 1 },
      })[0],
    ).toEqual({ do: 'lead', page: 'https://maccy.example/' });
    expect(waysIn({ google: { state: 'asking', since: 1 }, ai: { state: 'asking', since: 1 } })).toEqual([]);
    // ChatGPT is back first: whether a page of theirs stands on Google isn't known yet, so nobody is told to
    // make one.
    expect(waysIn({ google: { state: 'asking', since: 1 }, ai: { state: 'here', side: ai } })).toEqual([]);
  });

  test('no page of theirs on Google, but one that is about it: work on that one, never make a second', () => {
    const g = { state: 'here', side: readGoogle(google(true) as never, 'nobody.example', [], 1) } as const;
    const plan: { state: 'here'; side: import('./lookplan').Plan } = {
      state: 'here',
      side: { at: 1, page: '/clipboard', address: '/x', title: 't', first: '', parts: [], bring: [], by: 'rule' },
    };
    const ai = { state: 'asking', since: 1 } as const;
    expect(waysIn({ google: g, ai, plan }, 'nobody.example')[0]).toEqual({
      do: 'better',
      page: 'https://nobody.example/clipboard',
      place: null,
    });
    expect(
      waysIn({ google: g, ai, plan: { state: 'here', side: { ...plan.side, page: null } } }, 'nobody.example')[0],
    ).toEqual({ do: 'make' });
  });

  test('ideas to look at: the name first, never one already looked at', async () => {
    const site = await shop();
    expect((await ideasFor(site))[0]).toBe('Snapkeep');
    await library.write(site.id, 'looks', [
      {
        query: 'snapkeep',
        at: 1,
        google: { state: 'failed', at: 1, why: '' },
        ai: { state: 'failed', at: 1, why: '' },
      },
    ]);
    expect(await ideasFor(site)).not.toContain('Snapkeep');
  });

  test('first on Google with its address hidden is still theirs: no page to make', () => {
    const items = PAGE.map(([host, , title], i) => ({
      type: 'organic',
      rank: i + 1,
      url: '',
      door: door(i),
      domain: host,
      title,
    }));
    const g = { state: 'here', side: readGoogle(items, 'maccy.example', [], 1) } as const;
    expect(waysIn({ google: g, ai: { state: 'asking', since: 1 } }).map((w) => w.do)).toEqual([
      'lead',
      'be-on',
      'be-on',
    ]);
  });

  test('a list on the website of one of the products in it is no place to ask for', () => {
    const list = (host: string, n: number) => ({
      type: 'organic',
      rank: n,
      url: `https://${host}/best-tools`,
      domain: host,
      title: '10 best clipboard tools compared',
    });
    const g = {
      state: 'here',
      side: readGoogle(
        [list('mixpaste.example.com', 1), list('mixpaste.com', 2), list('reviews.org', 3)],
        'nobody.example',
        [],
        1,
      ),
    } as const;
    const ai = {
      state: 'here',
      side: readAi(
        { markdown: '1. **Mixpaste Pro**\n2. **Maccy**', sources: [], brands: ['Mixpaste Pro', 'Maccy'], model: '' },
        { names: ['Nobody'], domain: 'nobody.example', rivals: [] },
        1,
      ),
    } as const;
    const on = (l: Parameters<typeof waysIn>[0]) => waysIn(l).flatMap((w) => (w.do === 'be-on' ? [w.host] : []));
    expect(on({ google: g, ai })).toEqual(['mixpaste.example.com', 'reviews.org']);
    expect(on({ google: g, ai, sellers: ['mixpaste.example.com'] })).toEqual(['reviews.org']);
  });

  test('who sells is seen on their home page: a way to prices, whatever the page is called; closed pages are nobody’s fault', async () => {
    expect(showsPrices('<a class="x" href="/pricing">Pricing</a>')).toBe(true);
    expect(showsPrices("<a href='https://a.example/plans?x=1'>")).toBe(true);
    expect(showsPrices('<a href="/blog/pricing-your-work">How to price</a> pricing')).toBe(false);
    outsidePage.read = async (url) =>
      url.includes('sells.org') ? '<a href="/pricing">' : url.includes('closed.org') ? null : '<p>A blog</p>';
    expect(await sellersOf(['sells.org', 'blog.org', 'closed.org', 'sells.org', ''])).toEqual(['sells.org']);
  });

  test('ideas are searches people really type, from the open spots', async () => {
    const site = await shop();
    await library.write(site.id, 'spots', {
      v: 2,
      map: 'm',
      why: '',
      at: 1,
      spots: { near: [{ search: 'clipboard for nurses' }], open: [{ search: 'clipboard for teachers' }] },
    });
    expect(await ideasFor(site)).toEqual(['Snapkeep', 'clipboard for nurses', 'clipboard for teachers']);
  });
});

describe('the draft of a page', () => {
  const own = {
    about: 'Snapkeep keeps everything you copy on your Mac. $5 once.',
    unique: ['works offline'],
    pages: [{ path: '/', title: 'Snapkeep', h1: 'Snapkeep' }],
  };
  const known = {
    query: 'clipboard manager for mac',
    own,
    brand: 'Snapkeep',
    asks: ['Is Maccy free?', 'Does a Mac have one in 2026?'],
    near: [
      { search: 'clipboard history mac', sites: 3 },
      { search: 'clipboard for nurses', sites: 0 },
    ],
    pageOne: [
      { place: 1, host: 'maccy.example', title: 'Maccy' },
      { place: 2, host: 'lists.example', title: '10 best' },
    ],
    aiNames: [],
    place: 'India',
  };

  test('a promise or a number the website doesn’t make is taken out, line by line', () => {
    expect(saysMore('A privacy-friendly clipboard for $5', own.about)).toBe(true);
    expect(saysMore('Works offline for $5', `${own.about} works offline`)).toBe(false);
    expect(saysMore('Used by 4,000 people', own.about)).toBe(true);
    const { draft } = checkedDraft(
      JSON.stringify({
        ...DRAFT,
        title: 'The best clipboard manager for Mac',
        first: 'Snapkeep is a secure, private clipboard loved by 9,000 people.',
        parts: ['Is Maccy free?', 'Trusted by 9,000 teams', 'What it costs'],
      }),
      known,
    )!;
    expect(draft.title).toBe('Clipboard manager for mac | Snapkeep');
    expect(draft.first).toBe('');
    expect(draft.parts).toEqual(['Is Maccy free?', 'What it costs']);
  });

  test('a title that forgot the search, an address that isn’t one and ids that aren’t on the list are never used', () => {
    const got = checkedDraft(
      `Here you go: ${JSON.stringify({ ...DRAFT, address: 'https://evil.example/x', title: 'A new day', easier: [1, 1, 9, -1, 'x', 0] })}`,
      known,
    )!;
    expect([got.draft.address, got.draft.title, got.fits]).toEqual([
      '/clipboard-manager-for-mac',
      'Clipboard manager for mac | Snapkeep',
      [1, 0],
    ]);
    // An address that is another page of theirs already.
    expect(
      checkedDraft(JSON.stringify({ ...DRAFT, address: '/pricing' }), {
        ...known,
        own: { ...own, pages: [{ path: '/pricing', title: 'Pricing', h1: '' }] },
      })!.draft.address,
    ).toBe('/clipboard-manager-for-mac');
    expect(checkedDraft('Sorry, I cannot do that.', known)).toBeNull();
    expect(checkedDraft('{"title": ', known)).toBeNull();
  });

  test('every message to the small AI fits in what one may hold', async () => {
    const long = {
      ...known,
      own: {
        ...own,
        about: 'x'.repeat(400),
        pages: Array.from({ length: 60 }, (_, i) => ({ path: `/a-long-page-address-${i}`, title: '', h1: '' })),
      },
      pageOne: Array.from({ length: 10 }, (_, i) => ({
        place: i + 1,
        host: 'a-long-website-name.example',
        title: 'y'.repeat(22),
      })),
      asks: Array.from({ length: 6 }, () => 'z'.repeat(120)),
    };
    expect(
      factsFor({ domain: 'snapkeep.example' }, long)
        .map((f) => f.length)
        .every((l) => l <= 500),
    ).toBe(true);
    const site = await shop();
    await lookNow(site, 'clipboard manager for mac', { wait: true });
    const m = sent.find((x) => x.which === 'small ai')!;
    // Cut at 500 by the supplier's rule: what we wrote ourselves must arrive whole.
    expect(String(m.system_message)).toEndWith('Answer with JSON only.');
    expect(String(m.user_prompt)).toEndWith('best first]}');
    expect(ruleDraft({ ...known, asks: [] }).parts).toHaveLength(4);
  });

  test('the nearest page: nearly all the words, the shortest address among equals; a cut title still finds its page', () => {
    const pages = [
      { path: '/', title: 'Snapkeep', h1: '' },
      { path: '/blog/clipboard-manager-for-mac-guide', title: 'x', h1: '' },
      { path: '/mac', title: 'Clipboard manager for Mac', h1: '' },
    ];
    expect(nearestPage('clipboard manager for mac', pages)).toBe('/mac');
    expect(nearestPage('password manager for teams', pages)).toBeNull();
    expect(pageByTitle('Clipboard manager for ...', pages)).toBe('/mac');
    expect(pageByTitle('Snap', pages)).toBeNull();
  });

  test('easier searches: a few websites first, then none, then many, then not counted; each search once', () => {
    const count = (s: string) =>
      ({ 'invoice app for vets': 4, 'invoice app for plumbers': 0, 'invoice app for designers': 60 })[s] ?? null;
    const near = nearOf(
      'invoice app',
      [
        'Invoice app for designers',
        'invoice app for plumbers',
        'invoice app for vets',
        'vet invoice app',
        'zoho invoice app',
        'zoho invoice alternative',
        'invoice app reddit',
        'invoice app',
        'invoice',
      ],
      ['Zoho'],
      count,
    );
    expect(near).toEqual([
      { search: 'invoice app for vets', sites: 4 },
      { search: 'invoice app for plumbers', sites: 0 },
      { search: 'invoice app for designers', sites: 60 },
      { search: 'zoho invoice alternative', sites: null },
    ]);
  });
});

test('Google’s AI answer without its marks, its numbered links and its doubled names', () => {
  const u = '(https://google.com/goto?url=CAES)';
  expect(
    plainAnswer(
      `For India,  [Highlight start] Zoho Invoice[Zoho Invoice]${u} [Highlight end] is the strongest.\u2060Zoho +2[[1]]${u}[[2]]${u}`,
    ),
  ).toBe('For India, Zoho Invoice is the strongest.');
  expect(
    plainAnswer(
      `- [DenGro]${u} **:** Dental CRM.\u2060DenGro[[1]]${u}\n- [GoHighLevel]${u} ** / HubSpot /** [Salesforce]${u} **:** Pipelines.`,
    ),
  ).toBe('- DenGro: Dental CRM.\n- GoHighLevel / HubSpot / Salesforce: Pipelines.');
  expect(plainAnswer(`the best "CRM" \` [Highlight start] usually depends [Highlight end] \` —because`)).toBe(
    'the best "CRM" usually depends —because',
  );
  expect(plainAnswer('- **Simplicity & privacy:** Plain — $9/month (30-day trial).')).toBe(
    '- **Simplicity & privacy:** Plain — $9/month (30-day trial).',
  );
  const p = pageIn({
    items: [{ type: 'organic', title: 'T', url: 'https://a.example/', checks: ['from_web'] }],
  } as never);
  expect([p.answer, p.asks, p.related, p.repaired]).toEqual([null, [], [], true]);
});
