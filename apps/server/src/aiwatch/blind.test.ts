import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fetcher } from '@ranktape/engine';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-blind-'));

const { createSite, db } = await import('../db/app');
const b = await import('./blind');

const filler =
  'We have been doing this for a long time and we care about every single day that we are asked to be there with you both. '.repeat(
    3,
  );
const pages: Record<string, string> = {};
let opened: string[] = [];
const fetcher: Fetcher = async (url) => {
  opened.push(url);
  return {
    status: pages[url] ? 200 : 404,
    url,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: pages[url] ?? '',
    ms: 1,
  } as Awaited<ReturnType<Fetcher>>;
};
const AGAINST = [
  'https://knot.example/cost',
  'https://zola.example/cost',
  'https://www.knot.example/other',
  'https://gone.example/x',
];
const Q = 'how much does a wedding photographer cost';

/** An AI that uses the notes with these words in them, and nothing else. */
const answers = (rounds: Array<{ prompt: string }>, takes: RegExp) =>
  rounds.map(
    (r) =>
      [...r.prompt.matchAll(/^\[([A-Z])\] (.*)$/gm)]
        .filter((n) => takes.test(n[2]!))
        .map((n) => `A wedding photographer costs that [${n[1]}].`)
        .join(' ') || 'Nobody says.',
  );

let site: Awaited<ReturnType<typeof createSite>>;
let n = 0;
beforeEach(async () => {
  b.blindReads.fetcher = fetcher;
  opened = [];
  site = await createSite({ domain: `mira${++n}.example`, name: 'Mira' });
  pages[`https://mira${n}.example/`] =
    `<main><h1>Mira${n}</h1><p>A seamless wedding experience. Contact us for a quote. Packages start at $2,400.</p><p>${filler}</p></main>`;
  pages['https://knot.example/cost'] =
    `<main><h1>What it costs</h1><p>Most couples pay $2,900 for a wedding photographer. Knot asked 9,000 of them.</p><p>${filler}</p></main>`;
  pages['https://zola.example/cost'] =
    `<main><h1>Prices</h1><p>A wedding photographer costs from $1,500 to $6,000.</p><p>${filler}</p></main>`;
});

describe('a blind test through a connected AI', () => {
  test('the notes carry no names, one site stands there once, and the key stays with us', async () => {
    const t = await b.openBlind(site, { page: '/', question: Q, against: AGAINST });
    expect(t.rounds).toHaveLength(b.CHAT_ROUNDS);
    expect(t.compared_with).toBe(2);
    expect(t.not_read).toEqual(['https://gone.example/x: answered 404']);
    expect(opened).not.toContain('https://www.knot.example/other');
    const told = JSON.stringify(t.rounds);
    expect(told).not.toMatch(/mira|knot|zola|\.example|yours/i);
    expect(told).toContain('[name] asked 9,000 of them');
    const letters = new Set(t.rounds.map((r) => /\[([A-Z])\] [^\n]*seamless/.exec(r.prompt)?.[1]));
    expect(letters.size).toBeGreaterThan(1);
  });

  test('the count, the reasons, and the same table for the second try', async () => {
    const one = await b.openBlind(site, { page: '/', question: Q, against: AGAINST });
    const first = await b.closeBlind(site, one.test, answers(one.rounds, /pay \$|costs from/));
    const you = first.now.rows.find((r) => r.yours)!;
    expect([you.picked, first.now.rounds]).toEqual([0, 5]);
    expect(first.now.rows[0]!.picked).toBe(5);
    expect(first.why.map((w) => w.says).join(' ')).toContain('“seamless”');
    expect(b.nextAfter(first)).toContain('blind_test again');

    // The other pages change meanwhile: the second test still uses the words of the first.
    pages['https://knot.example/cost'] = '<main><p>Moved.</p></main>';
    opened = [];
    const two = await b.openBlind(site, {
      page: '/',
      question: Q.toUpperCase(),
      words: 'A wedding photographer costs from $2,400 with us, and 300 couples said yes.',
    });
    expect(opened).toEqual([`https://${site.domain}/`]);
    expect(two.not_on_your_page).toEqual(['300']);
    expect(two.rounds[0]!.prompt).toContain('Most couples pay $2,900');
    expect(two.rounds[0]!.prompt).not.toContain('seamless');
    const second = await b.closeBlind(site, two.test, answers(two.rounds, /costs from \$2,400/));
    expect(second.now.rows[0]).toMatchObject({ yours: true, picked: 5 });
    expect(second.first!.rows.find((r) => r.yours)!.picked).toBe(0);
    expect(await b.blindTests(site)).toHaveLength(1);
    expect(b.nextAfter(second)).toContain('Your words win now');
  });

  test('what comes next is what a person would say on seeing the dots', () => {
    const run = (mine: number[], theirs: number[]) => {
      const row = (parts: number[], yours: boolean) => ({
        url: 'https://x.example',
        yours,
        parts,
        picked: parts.filter(Boolean).length,
        share: parts.reduce((x, y) => x + y, 0) / parts.length,
        line: '',
      });
      return { at: 1, rounds: mine.length, rows: [row(mine, true), row(theirs, false)], words: null };
    };
    const view = (now: ReturnType<typeof run>, first: ReturnType<typeof run> | null) =>
      b.nextAfter({ question: 'q', page: '/', how: 'chat', now, first, why: [] });
    const weak = run([0, 0.1, 0], [0.5, 0.5, 0.5]);
    expect(view(weak, null)).toStartWith('Write 50 to 90 words');
    expect(view(run([0.5, 0, 0.5], [0.2, 0.2, 0.2]), weak)).toStartWith(
      'Better than the first time (3% of the answers then, 33% now)',
    );
    expect(view(run([0, 0.1, 0], [0.5, 0.5, 0.5]), weak)).toStartWith('No better than the first time');
    expect(view(run([0.2, 0.2, 0.2], [0.5, 0.5, 0.5]), weak)).toStartWith('Your words win now');
    expect(view(run([0.2, 0.2, 0.2], [0, 0.5, 0.5]), null)).toStartWith('Your words already win');
  });

  test('answers without letters are asked for again, and the test stays open', async () => {
    const t = await b.openBlind(site, { page: '/', question: Q, against: AGAINST });
    await expect(b.closeBlind(site, t.test, ['It costs a lot.', 'It depends.'])).rejects.toThrow(
      'Only 0 of 5 answers say which notes they used',
    );
    expect((await b.closeBlind(site, t.test, answers(t.rounds, /pay/))).now.rounds).toBe(5);
    // Once counted it is over: an AI that now knows the letters can't answer it again.
    await expect(b.closeBlind(site, t.test, answers(t.rounds, /seamless/))).rejects.toThrow(
      'finished or older than a day',
    );
  });

  test('another website can’t finish it, and a day later nobody can', async () => {
    const t = await b.openBlind(site, { page: '/', question: Q, against: AGAINST });
    const other = await createSite({ domain: `other${n}.example`, name: 'Other' });
    await expect(b.closeBlind(other, t.test, answers(t.rounds, /pay/))).rejects.toThrow('finished or older than a day');
    await expect(b.closeBlind(site, t.test, answers(t.rounds, /pay/), Date.now() + 25 * 3_600_000)).rejects.toThrow(
      'finished or older than a day',
    );
    expect(await b.blindTests(other)).toEqual([]);
  });

  test('says what is missing instead of guessing: no other pages, an empty page, a page of somebody else', async () => {
    await expect(b.openBlind(site, { page: '/', question: Q })).rejects.toThrow(
      'send three to eight result addresses in against',
    );
    await expect(
      b.openBlind(site, { page: 'https://knot.example/cost', question: Q, against: AGAINST }),
    ).rejects.toThrow("isn't");
    pages[`https://${site.domain}/app`] = '<main><div id="root"></div></main>';
    await expect(b.openBlind(site, { page: '/app', question: Q, against: AGAINST })).rejects.toThrow(
      'they see it empty',
    );
  });

  test('a question the site already watches brings the pages real answers pointed at', async () => {
    const now = Date.now();
    await db.run(
      "INSERT INTO ai_questions (id, engine, question, location, language, next_at, created_at) VALUES (?, 'chatgpt', ?, 2840, 'en', ?, ?)",
      `q${n}`,
      Q,
      now,
      now,
    );
    await db.run('INSERT INTO ai_watch (site_id, question_id, added_at) VALUES (?, ?, ?)', site.id, `q${n}`, now);
    await db.run(
      "INSERT INTO ai_answers (question_id, day, markdown, sources, at) VALUES (?, '2026-12-26', 'x', ?, ?)",
      `q${n}`,
      JSON.stringify(['https://knot.example/cost', { url: 'https://zola.example/cost' }]),
      now,
    );
    expect((await b.openBlind(site, { page: '/', question: Q })).compared_with).toBe(2);
  });
});

describe('a count sent in by the command', () => {
  const count = (mine: number[], theirs: number[]) => ({
    pages: [
      { url: `https://x/`, yours: true, parts: mine, line: 'ours' },
      { url: 'https://knot.example', yours: false, parts: theirs, line: 'theirs' },
    ],
  });

  test('before and after become one question with how it began', async () => {
    const t = await b.keepBlind(site, {
      page: '/',
      question: Q,
      before: count([0, 0, 0.5], [1, 1, 0.5]),
      after: count([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]),
      words: 'New words.',
    });
    expect(t.how).toBe('cli');
    expect(t.now.rows.find((r) => r.yours)!.picked).toBe(3);
    expect(t.first!.rows.find((r) => r.yours)!.picked).toBe(1);
    expect(t.now.words).toBe('New words.');
  });

  test('a count that can’t be true is refused', async () => {
    for (const bad of [
      null,
      {},
      count([0], [1]),
      count([0, 0, 2], [1, 1, 1]),
      count([0, 0, 0], [1, 1]),
      {
        pages: [
          { url: 'a', yours: false, parts: [1, 1, 1] },
          { url: 'b', yours: false, parts: [1, 1, 1] },
        ],
      },
    ]) {
      await expect(b.keepBlind(site, { page: '/', question: Q, before: bad })).rejects.toThrow('could not be read');
    }
    expect(await b.blindTests(site)).toEqual([]);
  });

  test('a map’s question that lost one of its three rounds still counts', async () => {
    const seen = await b.keepBlind(site, { page: '/', question: Q, before: count([0, 1], [1, 1]) });
    expect([seen.now.rounds, seen.now.rows.map((r) => r.picked)]).toEqual([2, [2, 1]]);
  });

  test('a chat’s five rounds and a command’s ten are never one before and after', async () => {
    await b.keepBlind(site, { page: '/', question: Q, before: count([0, 0, 0], [1, 1, 1]) });
    const t = await b.openBlind(site, { page: '/', question: Q, against: AGAINST });
    const seen = await b.closeBlind(site, t.test, answers(t.rounds, /pay/));
    expect(seen.how).toBe('chat');
    expect(seen.first).toBeNull();
  });
});
