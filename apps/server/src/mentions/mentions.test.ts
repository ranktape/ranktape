import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-mentions-'));

const { createSite, db } = await import('../db/app');
const { drainForTests, setFetcher } = await import('../attribution/finder');
const { setServerKey, removeServerKey } = await import('../ops/keys');
const { noteBalance, useFetch } = await import('../suppliers/dataforseo');
const { addressWord, cleanName, findName, namesFor } = await import('./match');
const { changeNames, googleScan, mentionsView } = await import('./mentions');
const { hideMention, mentionsOf } = await import('./store');

describe('saying the name', () => {
  test('a whole word, in any of the ways people write it, never inside another word', () => {
    expect(findName('I tried Clipfen yesterday and it was fast.', ['clipfen'], 'clipfen.com')?.strength).toBe('cased');
    expect(findName('i tried clipfen yesterday', ['clipfen'], 'clipfen.com')?.strength).toBe('plain');
    expect(findName('This is clipfent, a tent for clips', ['clipfen'], 'clipfen.com')).toBeNull();
    expect(findName('myclipfen is another app', ['clipfen'], 'clipfen.com')).toBeNull();
    for (const t of ['we use Clip Fen now', 'we use clip-fen now', 'we use ClipFen now', 'we use CLIPFEN now'])
      expect(findName(t, ['Clip Fen'], 'clipfen.com')?.name).toBe('Clip Fen');
    expect(findName('follow @clipfen for more', ['clipfen'], 'clipfen.com')).not.toBeNull();
    expect(findName("Clipfen's new release", ['clipfen'], 'clipfen.com')).not.toBeNull();
  });
  test('the address is a link, and beats a name said elsewhere in the text', () => {
    const s = findName('Clipfen is nice. Download it at https://clipfen.com/mac today.', ['clipfen'], 'clipfen.com');
    expect(s?.strength).toBe('link');
    expect(findName('see notclipfen.com', ['zzzz'], 'clipfen.com')).toBeNull();
  });
  test('the first word of a sentence is not "written as a name": its capital says nothing', () => {
    expect(findName('Linear growth is hard.', ['linear'], 'linear.app')?.strength).toBe('plain');
    expect(findName('It went well. Linear growth is hard.', ['linear'], 'linear.app')?.strength).toBe('plain');
    expect(findName('We moved our issues to Linear last week.', ['linear'], 'linear.app')?.strength).toBe('cased');
  });
  test('the quote is the sentence that says it, short, with the name in it', () => {
    const long = `${'Some words before. '.repeat(30)}Honestly Clipfen saved my week of editing videos for the channel. ${'More words after this one. '.repeat(30)}`;
    const q = findName(long, ['clipfen'], 'clipfen.com')!.quote;
    expect(q).toContain('Clipfen saved my week');
    expect(q.length).toBeLessThan(240);
    expect(q).not.toContain('Some words before');
  });
  test("names: the owner's own first, else what the site calls itself, else its address; short ones are not searched", () => {
    expect(addressWord('clipfen.com')).toBe('clipfen');
    expect(addressWord('app.clipfen.co.uk')).toBe('clipfen');
    expect(addressWord('my-app.io')).toBe('my app');
    expect(namesFor({ owner: [], brand: 'Clipfen', siteName: 'clipfen.com', domain: 'clipfen.com' })).toEqual([
      'Clipfen',
    ]);
    expect(namesFor({ owner: ['Clip Fen'], brand: 'Clipfen', domain: 'clipfen.com' })).toEqual(['Clip Fen']);
    expect(namesFor({ owner: [], brand: null, siteName: null, domain: 'x.ai' })).toEqual([]);
    expect(cleanName('ai')).toBeNull();
    expect(cleanName('<script>')).toBeNull();
    expect(cleanName('  Clip   Fen ')).toBe('Clip Fen');
  });
});

const hn = (hits: unknown[], nbHits = hits.length) => JSON.stringify({ nbHits, hits });
const hit = (id: string, over: Record<string, unknown>) => ({
  objectID: id,
  _tags: ['comment'],
  created_at_i: 1_766_000_000,
  author: 'pg',
  story_title: 'Show HN',
  comment_text: '',
  ...over,
});

describe('who says your name', () => {
  let site: Awaited<ReturnType<typeof createSite>>;
  const asked: string[] = [];
  beforeAll(async () => {
    site = await createSite({ domain: 'clipfen-test.com', timezone: 'UTC', name: 'Clipfen Test' });
  });
  afterEach(() => setFetcher(null));

  function network(byHost: Record<string, string>) {
    setFetcher((async (url: string) => {
      asked.push(url);
      const host = new URL(url).hostname;
      const text = byHost[host] ?? '{}';
      return { status: 200, url, headers: new Headers(), text, ms: 1 };
    }) as never);
  }

  test('each source is searched by the name in quotes, and only what really says it is kept, with its link and sentence', async () => {
    network({
      'hn.algolia.com': hn([
        hit('1', { comment_text: 'I switched to Clipfen Test for my shorts. It is quick.' }),
        hit('2', { comment_text: 'clipfen testing is a different thing entirely' }),
        hit('3', { comment_text: 'Nothing here says it at all.' }),
        hit('4', { comment_text: 'Try <a href="https://clipfen-test.com/pricing">this</a>' }),
      ]),
      'api.bsky.app': JSON.stringify({
        posts: [
          {
            uri: 'at://did:plc:abcdefghij/app.bsky.feed.post/3abcdefgh',
            author: { handle: 'maker.bsky.social' },
            record: { text: 'Loving Clipfen Test this week', createdAt: '2026-12-20T10:00:00Z' },
          },
        ],
      }),
      'api.github.com': JSON.stringify({
        items: [
          {
            id: 7,
            html_url: 'https://github.com/someone/tools/issues/12',
            title: 'Add Clipfen Test export',
            body: 'Would be great',
            user: { login: 'someone' },
            created_at: '2026-12-19T10:00:00Z',
            comments: 2,
          },
        ],
      }),
    });
    const first = await mentionsView(site);
    expect(first.names.map((n) => n.name)).toEqual(['Clipfen Test']);
    expect(first.sources.every((s) => s.refreshing)).toBe(true);
    await drainForTests();
    expect(asked.length).toBeGreaterThan(0);
    for (const u of asked) expect(decodeURIComponent(u)).toContain('"Clipfen Test"');

    const v = await mentionsView(site);
    const urls = v.items.map((m) => m.url);
    expect(urls).toContain('https://news.ycombinator.com/item?id=1');
    expect(urls).toContain('https://news.ycombinator.com/item?id=4');
    expect(urls).not.toContain('https://news.ycombinator.com/item?id=2');
    expect(urls).not.toContain('https://news.ycombinator.com/item?id=3');
    expect(urls).toContain('https://bsky.app/profile/maker.bsky.social/post/3abcdefgh');
    expect(urls).toContain('https://github.com/someone/tools/issues/12');
    const one = v.items.find((m) => m.url.endsWith('id=1'))!;
    expect(one.quote).toContain('I switched to Clipfen Test');
    expect(one.source).toBe('Hacker News');
    expect(v.items.find((m) => m.url.endsWith('id=4'))!.strength).toBe('link');
    // Searched once: opening the card again doesn't search again.
    const n = asked.length;
    const again = await mentionsView(site);
    expect(again.sources.some((s) => s.refreshing)).toBe(false);
    expect(asked.length).toBe(n);
  });

  test('a mention the owner hides goes to the hidden list, and back', async () => {
    const url = 'https://news.ycombinator.com/item?id=1';
    expect(await hideMention(site.id, url, true)).toBe(true);
    let v = await mentionsView(site);
    expect(v.items.map((m) => m.url)).not.toContain(url);
    expect(v.hidden.map((m) => m.url)).toContain(url);
    await hideMention(site.id, url, false);
    v = await mentionsView(site);
    expect(v.items.map((m) => m.url)).toContain(url);
    expect(await hideMention(site.id, 'https://nowhere.example/', true)).toBe(false);
  });

  test('an everyday word: only links and names written with a capital count, the rest are counted as unsure', async () => {
    await changeNames(site.id, ['Linear']);
    network({
      'hn.algolia.com': hn(
        [
          hit('11', { comment_text: 'We moved our issues to Linear last week.' }),
          hit('12', { comment_text: 'growth was linear for a year' }),
        ],
        48_000,
      ),
    });
    await mentionsView(site);
    await drainForTests();
    const v = await mentionsView(site);
    expect(v.names).toEqual([{ name: 'Linear', owner: true, common: true }]);
    expect(v.items.map((m) => m.url)).toContain('https://news.ycombinator.com/item?id=11');
    expect(v.items.map((m) => m.url)).not.toContain('https://news.ycombinator.com/item?id=12');
    expect(v.unsure).toBe(1);
    const kept = (await mentionsOf(site.id)).map((m) => m.url);
    expect(kept).not.toContain('https://news.ycombinator.com/item?id=1');
    expect(kept).toContain('https://news.ycombinator.com/item?id=4');
  });

  test('Google is off until DataForSEO is connected', async () => {
    const v = await mentionsView(site);
    expect(v.google.status).toBe('off');
  });

  test('Google: a result counts only when its text or its page says the name; the site itself is never one', async () => {
    await setServerKey('dataforseo_login', 'me@example.com');
    await setServerKey('dataforseo_password', 'an api password');
    // The account has money.
    noteBalance(100);
    const bodies: unknown[] = [];
    useFetch(async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      const items = [
        {
          type: 'organic',
          rank_absolute: 1,
          url: 'https://blog.example.org/tools',
          domain: 'blog.example.org',
          title: 'Ten tools',
          description: 'We tried Linear and liked it.',
        },
        {
          type: 'organic',
          rank_absolute: 2,
          url: 'https://news.example.net/story',
          domain: 'news.example.net',
          title: 'A story',
          description: 'Nothing here.',
        },
        {
          type: 'organic',
          rank_absolute: 3,
          url: 'https://other.example.com/x',
          domain: 'other.example.com',
          title: 'Other',
          description: 'Nothing either.',
        },
        {
          type: 'organic',
          rank_absolute: 4,
          url: 'https://docs.clipfen-test.com/a',
          domain: 'docs.clipfen-test.com',
          title: 'Our own docs say Linear',
          description: 'Linear',
        },
        { type: 'people_also_ask', rank_absolute: 5, url: '', domain: '', title: 'Linear?' },
      ];
      return new Response(
        JSON.stringify({
          status_code: 20000,
          cost: 0.004,
          tasks: [{ status_code: 20000, cost: 0.004, result: [{ items }] }],
        }),
        { status: 200 },
      );
    });
    const opened: string[] = [];
    try {
      const r = await googleScan(site, ['Linear'], Date.UTC(2026, 11, 21), async (url) => {
        opened.push(url);
        return url.includes('news.example.net') ? 'Big news. The team at Linear shipped a new thing today.' : null;
      });
      expect(r).toEqual({ checked: 3, kept: 2 });
      // No operator in the search (each costs five times as much): the site's own pages are left out after.
      expect((bodies[0] as Array<{ keyword: string; depth: number }>)[0]).toMatchObject({
        keyword: '"linear"',
        depth: 30,
      });
      expect(opened).toEqual(['https://news.example.net/story', 'https://other.example.com/x']);
      const rows = (await mentionsOf(site.id)).filter((m) => m.source === 'Google');
      expect(rows.map((m) => m.url).sort()).toEqual([
        'https://blog.example.org/tools',
        'https://news.example.net/story',
      ]);
      expect(rows.find((m) => m.url.includes('news'))!.quote).toContain('The team at Linear shipped');
    } finally {
      useFetch(null);
      noteBalance(null);
      await removeServerKey('dataforseo_login');
      await removeServerKey('dataforseo_password');
    }
  });

  test('a deleted site takes its mentions and names with it', async () => {
    const other = await createSite({ domain: 'gone-mentions.com', timezone: 'UTC' });
    await changeNames(other.id, ['Gone Name']);
    await db.run(
      "INSERT INTO mentions (site_id, url, source, name, strength, found_at) VALUES (?, 'https://x.example/', 'Google', 'Gone Name', 'cased', 1)",
      other.id,
    );
    const { purgeAppData } = await import('../sites/purge');
    await purgeAppData(other.id);
    expect(await db.get('SELECT 1 AS x FROM mentions WHERE site_id = ?', other.id)).toBeNull();
    expect(await db.get('SELECT 1 AS x FROM mention_names WHERE site_id = ?', other.id)).toBeNull();
  });
});
