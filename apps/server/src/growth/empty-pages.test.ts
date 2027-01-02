import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createSite, db } from '../db/app';
import { createTeam, createUser } from '../auth/accounts';
import { startAudit, type AuditSummary } from '../audit/audit';
import type { OwnSite } from '@ranktape/engine';
import { checkReadiness, listedCheck } from './readiness';
import { openPage, safeFetch } from './safe-fetch';

/**
 * Apps that draw themselves in the browser, as Lovable (its older kind) and Base44 send them: the same empty
 * box for every address. A real server answers here, because the fault was in what is asked for, not in how
 * an answer is read.
 */
const box = (made: string) =>
  `<!doctype html><html lang="en"><head><title>two-ovens</title><meta name="description" content="Lovable Generated Project"><meta name="viewport" content="width=device-width">${made}<script type="module" src="/a.js"></script></head><body><div id="root"></div></body></html>`;
const copy = (title: string, words: string) =>
  `---\ntitle: "${title}"\nmeta:\n  description: "${title}, baked in Leiden every night."\n---\n\n${words}\n\n${'We bake three loaves a day and sell them until they are gone. '.repeat(6)}`;
const COPIES: Record<string, string> = {
  '/': copy('Two Ovens: bread in Leiden', '# Bread by seven\n\n[Our menu](/menu) [Find us](/find-us)'),
  '/menu': copy('The menu of Two Ovens', '# The menu'),
  '/find-us': copy('Find Two Ovens in Leiden', '# Find us'),
};
let lovable: ReturnType<typeof Bun.serve>;
let base44: ReturnType<typeof Bun.serve>;
const before = process.env.ALLOW_PRIVATE_FETCH;
const type = (t: string) => ({ headers: { 'content-type': `${t}; charset=utf-8` } });

beforeAll(() => {
  process.env.ALLOW_PRIVATE_FETCH = '1';
  const serve = (made: string, copies: Record<string, string>) =>
    Bun.serve({
      port: 0,
      fetch: (req) => {
        const words = /markdown/.test(req.headers.get('accept') ?? '') ? copies[new URL(req.url).pathname] : undefined;
        return words ? new Response(words, type('text/markdown')) : new Response(box(made), type('text/html'));
      },
    });
  lovable = serve('<meta name="author" content="Lovable">', COPIES);
  base44 = serve('<link rel="stylesheet" href="https://base44.app/x.css">', {});
});
afterAll(() => {
  void lovable.stop(true);
  void base44.stop(true);
  if (before === undefined) delete process.env.ALLOW_PRIVATE_FETCH;
  else process.env.ALLOW_PRIVATE_FETCH = before;
});

/** A whole site check of a real site row, its address answered by the server above. */
async function checked(tag: string, at: () => string): Promise<AuditSummary> {
  const stamp = `${tag}-${Date.now().toString(36)}`;
  const user = await createUser({ email: `${stamp}@example.com`, password: 'a long test password' });
  const site = await createSite({ domain: `${stamp}.example.com`, teamId: (await createTeam('Test', user.id)).id });
  const id = await startAudit(site, 'manual', {
    limit: 10,
    fetcher: async (u) => {
      const asked = new URL(u);
      const r = await openPage(new URL(asked.pathname, at()).href);
      return { ...r, url: new URL(new URL(r.url).pathname, asked.origin).href };
    },
  });
  for (let i = 0; i < 200; i++) {
    const row = await db.get<{ status: string; summary: string | null; error: string | null }>(
      'SELECT status, summary, error FROM audits WHERE id = ?',
      id,
    );
    if (row?.status === 'failed') throw new Error(row.error ?? 'failed');
    if (row?.status === 'done') return JSON.parse(row.summary!) as AuditSummary;
    await Bun.sleep(50);
  }
  throw new Error('the check never ended');
}
const kinds = (s: AuditSummary) => s.issues.map((i) => i.type);

describe('a website whose pages arrive empty', () => {
  test('the page comes with its own words when its host keeps them', async () => {
    const asCame = await safeFetch(lovable.url.href);
    expect(asCame.text).not.toContain('Bread by seven');
    const page = await openPage(lovable.url.href);
    expect(page.text).toContain('<h1>Bread by seven</h1>');
    expect(page.copy!.words).toBeGreaterThan(60);
    expect((await openPage(base44.url.href)).copy).toBeUndefined();
  });

  test('its site check finds its pages through their links, and accuses none of them of what we never saw', async () => {
    const s = await checked('old-lovable', () => lovable.url.href);
    expect(s.pages).toBe(3);
    for (const type of [
      'empty_html',
      'missing_h1',
      'duplicate_title',
      'duplicate_description',
      'missing_canonical',
      'no_structured_data',
    ])
      expect(kinds(s)).not.toContain(type);
  });

  test('where nobody gives us the words, nothing is said about them', async () => {
    const s = await checked('base44', () => base44.url.href);
    for (const type of ['empty_html', 'missing_h1', 'missing_canonical', 'no_structured_data'])
      expect(kinds(s)).not.toContain(type);
  });

  test('the readiness check your AI can call follows the same rule', async () => {
    const ids = async (url: string) =>
      Object.fromEntries((await checkReadiness(url)).checks.map((c) => [c.id, c.status]));
    const old = await ids(lovable.url.href);
    expect([old.h1, old.title, old.canonical, old.schema]).toEqual(['pass', 'pass', undefined, undefined]);
    const hidden = await ids(base44.url.href);
    expect([hidden.h1, hidden.canonical, hidden.schema]).toEqual([undefined, undefined, undefined]);
  });
});

test('a robots.txt that shuts the Gemini app out is said, and its fix says what it also lets in', async () => {
  const rowFor = async (robots: string) => {
    const shop = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === '/robots.txt'
          ? new Response(robots, type('text/plain'))
          : new Response(
              '<!doctype html><html lang="en"><head><title>Two Ovens</title></head><body><h1>Bread by seven</h1></body></html>',
              type('text/html'),
            ),
    });
    try {
      return (await checkReadiness(shop.url.href)).checks.find((c) => c.id === 'bot-Google-Extended');
    } finally {
      void shop.stop(true);
    }
  };
  const shut = await rowFor('User-agent: Google-Extended\nDisallow: /\n');
  expect(shut).toMatchObject({ status: 'warn', title: 'The Gemini app is kept out' });
  expect(shut!.fix).toContain('train');
  // Open, and shut for every robot alike (the rows for the others say that already): nothing about Gemini by
  // itself.
  expect(await rowFor('User-agent: *\nAllow: /\n')).toBeUndefined();
  expect(await rowFor('User-agent: *\nDisallow: /\n')).toBeUndefined();
});

test('a free address its host hides is told apart from a site that hides itself', () => {
  const own = (state: OwnSite['state']) => ({ host: 'twoovens.example', state });
  expect(
    [listedCheck(true, own('open')), listedCheck(true, null), listedCheck(false, null)].map((c) => c.status),
  ).toEqual(['warn', 'fail', 'pass']);
  expect(JSON.stringify(listedCheck(true, own('open')))).not.toContain('Remove');
  // Naming a domain that leads nowhere is a fault, hidden or not, and "Google lists it" would be false.
  for (const hidden of [true, false]) {
    expect(listedCheck(hidden, own('dead'))).toMatchObject({
      status: 'fail',
      title: 'Your pages say the real address is twoovens.example, and it doesn’t open',
    });
    expect(listedCheck(hidden, own('back')).title).toEndWith('sends people back here');
    expect(listedCheck(hidden, own('unsure')).status).toBe('warn');
  }
});
