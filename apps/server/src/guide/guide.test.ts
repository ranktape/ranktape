import { beforeAll, describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { GUIDES } from '@ranktape/shared/src/guides';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite, db, type Site } from '../db/app';
import { buildServer } from '../mcp/server';
import { saveIntegration } from '../revenue/integrations';
import { shotsOf } from './pictures';

/** "How do I connect a payment?", as an AI app, the command line and a stranger's browser ask it. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const get = (path: string, key?: string) =>
  app.fetch(new Request(`http://localhost:3300${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));
let site: Site;
let team = '';
let key = '';

async function ask(args: Record<string, unknown>, teamId = team) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(
    { kind: 'key', key: { id: `k-${teamId}`, name: 'test', team_id: teamId, scope: 'read' } } as never,
    { all: true },
  ).connect(a);
  const client = new Client({ name: 'guide-test', version: '1' });
  await client.connect(b);
  const r = (await client.callTool({ name: 'show_me_how', arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text: string; data?: string; mimeType?: string }>;
    _meta?: Record<string, unknown>;
  };
  await client.close();
  return { ...r, said: r.isError ? null : JSON.parse(r.content[0]!.text) };
}

beforeAll(async () => {
  const u = await createUser({ email: 'guide-owner@example.com', password: 'a long enough password', verified: true });
  team = (await createTeam('Guide team', u.id)).id;
  site = await createSite({ domain: 'guide-shop.example', teamId: team });
  key = (await createApiKey(team, 'laptop', 'read', u.id)).key;
});

describe('every guide has its pictures', () => {
  test('each step that points at the screen has one, with the button inside it', () => {
    const missing: string[] = [];
    for (const g of GUIDES) {
      const shots = shotsOf(g.id);
      for (const [i, s] of g.steps.entries()) {
        const shot = shots[i];
        if (!s.at) continue;
        if (!shot) missing.push(`${g.id} step ${i + 1}`);
        else {
          const [x, y, w, h] = shot.box;
          expect([g.id, i + 1, x >= 0 && y >= 0 && w > 5 && h > 5 && x + w <= 1001 && y + h <= 1001]).toEqual([
            g.id,
            i + 1,
            true,
          ]);
        }
      }
      expect([g.id, shots.length]).toEqual([g.id, g.steps.length]);
    }
    expect(missing).toEqual([]);
  });
});

describe('asked in an AI app', () => {
  test('a real owner’s question: the exact steps, both links, the owner’s website already in the link', async () => {
    const { said, _meta } = await ask({ question: 'how can i connect the payment' });
    expect(said.guide).toBe('connect-payment');
    expect(said.steps.length).toBeGreaterThan(1);
    expect(said.show_on_my_screen).toBe(
      `${config.appUrl}/?site=guide-shop.example&view=settings&tab=payments&guide=connect-payment`,
    );
    expect(said.pictures).toBe(`${config.appUrl}/how/connect-payment`);
    // The words on the buttons stand in quotes; no stars of ours reach an answer.
    expect(JSON.stringify(said)).not.toContain('**');
    // The card gets the words with their stars, and where each button stands.
    expect(JSON.stringify(_meta)).toContain('"boxes"');
  });
  test('a picture of one step, as an image, when asked for; a step with none says which have one', async () => {
    const r = await ask({ guide: 'connect-razorpay', picture: 1 });
    const image = r.content.find((c) => c.type === 'image');
    expect(image?.mimeType).toBe('image/webp');
    expect(Buffer.from(image!.data!, 'base64').subarray(8, 12).toString()).toBe('WEBP');
    expect((await ask({ guide: 'connect-razorpay' })).content.some((c) => c.type === 'image')).toBe(false);
    const none = await ask({ guide: 'connect-razorpay', picture: 9 });
    expect([none.isError, none.content[0]!.text]).toEqual([true, expect.stringContaining('Steps with one: 1, 2')]);
  });
  test('what is connected already is said, for that website only', async () => {
    expect((await ask({ guide: 'connect-stripe', site: site.domain })).said.note).toBeUndefined();
    await saveIntegration(site.id, 'stripe', {});
    expect((await ask({ guide: 'connect-stripe', site: site.domain })).said.note).toContain(
      'Stripe is connected to guide-shop.example already',
    );
  });
  test('nothing fits: the whole list, never a guess', async () => {
    const { said } = await ask({ question: 'what is the weather in Paris' });
    expect(said.steps).toBeUndefined();
    expect(said.nothing_fits).toBe('what is the weather in Paris');
    expect(Object.values(said.guides as Record<string, string[]>).flat()).toHaveLength(GUIDES.length);
  });
  test('a website of somebody else is refused, and its name goes nowhere', async () => {
    const other = await createUser({
      email: 'guide-other@example.com',
      password: 'a long enough password',
      verified: true,
    });
    const theirs = (await createTeam('Other', other.id)).id;
    for (const args of [{ site: site.domain }, { site: site.domain, question: 'connect stripe' }])
      expect((await ask(args, theirs)).isError).toBe(true);
  });
});

describe('from the command line', () => {
  test('the same answer for a key; nothing without one', async () => {
    const r = await get(`/api/sites/${site.id}/how?q=${encodeURIComponent('connect razorpay')}`, key);
    expect([r.status, (await r.json()).guide]).toEqual([200, 'connect-razorpay']);
    expect(Object.keys((await (await get(`/api/sites/${site.id}/how`, key)).json()).guides).length).toBeGreaterThan(5);
    expect((await get(`/api/sites/${site.id}/how?q=razorpay`)).status).toBe(401);
  });
  test('somebody who may only look is told who can do it', async () => {
    const looker = await createUser({
      email: 'guide-looker@example.com',
      password: 'a long enough password',
      verified: true,
    });
    await db.run(
      'INSERT INTO memberships (user_id, team_id, role, created_at) VALUES (?, ?, ?, ?)',
      looker.id,
      team,
      'viewer',
      Date.now(),
    );
    const { key: theirs } = await createApiKey(team, 'looker', 'read', looker.id);
    const said = await (await get(`/api/sites/${site.id}/how?q=delete%20website`, theirs)).json();
    expect(said.who_may).toMatch(
      /Only an (owner|admin or owner) of this workspace can do it\. This person looks on as viewer\./,
    );
  });
});

describe('the picture guide, open to anybody', () => {
  test('the list and every guide open, name no customer, and ask nothing of another address', async () => {
    const list = await (await get('/how')).text();
    for (const g of GUIDES) expect([g.id, list.includes(`href="/how/${g.id}"`)]).toEqual([g.id, true]);
    for (const g of GUIDES) {
      const r = await get(`/how/${g.id}`);
      const html = await r.text();
      expect([g.id, r.status, html.includes('**'), /<script|localhost:3400|guide-shop/.test(html)]).toEqual([
        g.id,
        200,
        false,
        false,
      ]);
    }
  });
  test('only the pictures of the guides can be had', async () => {
    const one = shotsOf('connect-razorpay')[0]!.pic;
    const r = await get(`/how/pictures/${one}`);
    expect([r.status, r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual([
      200,
      'image/webp',
      expect.stringContaining('immutable'),
    ]);
    for (const bad of ['index.json', '..%2f..%2fpackage.json', '000000000000.webp', '%2e%2e%2findex.json'])
      expect([bad, (await get(`/how/pictures/${bad}`)).status]).toEqual([bad, 404]);
  });
  test('a guide that is not there leads to the list', async () => {
    const r = await get('/how/nothing-like-it');
    expect([r.status, r.headers.get('location')]).toEqual([302, '/how']);
  });
});
