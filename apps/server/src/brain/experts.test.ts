import { afterAll, describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { CLAIMS } from '@ranktape/engine';
import { createApp } from '../app';
import type { Principal } from '../auth/middleware';
import { db } from '../db/sql';
import { buildServer } from '../mcp/server';

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const principal = {
  kind: 'key',
  key: { id: 'k', name: 'test', teamId: 't', scopes: ['read'] },
} as unknown as Principal;

async function textOf(name: string, args: Record<string, unknown>): Promise<string> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(principal, { all: true }).connect(a);
  const client = new Client({ name: 'experts-test', version: '1' });
  await client.connect(b);
  const r = await client.callTool({ name, arguments: args });
  await client.close();
  return (r.content as Array<{ text: string }>)[0]!.text;
}
const ask = async (args: Record<string, unknown>) => JSON.parse(await textOf('ask_expert', args));

afterAll(async () => {
  await db.run("DELETE FROM rule_checks WHERE claim_id IN ('g-url-hyphens', 'g-move-a-year')");
});

describe('ask_expert: an AI asks one of the experts', () => {
  test('without an expert it lists all fifteen, and the one with no sources says it is waiting', async () => {
    const r = await ask({});
    expect(r.experts.length).toBe(15);
    expect(r.experts.find((e: { id: string }) => e.id === 'keeping')).toMatchObject({ status: 'waiting', sources: 0 });
    expect(r.experts.find((e: { id: string }) => e.id === 'technical').status).toBe('advises');
  });

  test('the owner’s words bring the card for that job, with its sources, and none when no job was named', async () => {
    const r = await ask({ question: 'We are moving to a new domain next month' });
    expect(r.job.name).toBe('Move to a new domain or new addresses');
    expect(r.job.card).toContain('Keep the redirects for as long as possible, generally at least 1 year.');
    expect((await ask({ question: 'What do you think of my logo?' })).job).toBeUndefined();
    // Not sure which: the list, and the card by its name.
    const list = await ask({ question: 'only our homepage is on google' });
    expect([list.job, list.jobs.all.length >= 30]).toEqual([undefined, true]);
    expect((await ask({ question: 'not-listed' })).job.name).toBe('A page that isn’t in Google');
    // With an expert, both: the steps and what that expert knows.
    const both = await ask({ expert: 'moves', question: 'our traffic dropped last week' });
    expect(both.job.name).toBe('Visitors from Google fell');
    expect(both.claims.length).toBeGreaterThan(0);
  });

  test('a rule whose words left its page this week is gone from the card too', async () => {
    await db.run(
      `INSERT INTO rule_checks (claim_id, state, note, checked_at, changed_at) VALUES ('g-move-a-year', 'changed', '', ?, ?) ON CONFLICT (claim_id) DO UPDATE SET state = 'changed'`,
      Date.now(),
      Date.now(),
    );
    const r = await ask({ question: 'We are moving to a new domain next month' });
    expect(r.job.card).toContain('at least a year');
    expect(r.job.card).not.toContain('Keep the redirects for as long as possible');
  });

  test('it hands back the best-fitting sources with their page and exact quote, and the myths not to repeat', async () => {
    const r = await ask({ expert: 'technical', question: 'Hyphens or underscores in my URLs?' });
    expect(r.claims[0]).toMatchObject({
      id: 'g-url-hyphens',
      grade: 'A',
      source: { url: 'https://developers.google.com/search/docs/crawling-indexing/url-structure' },
    });
    expect(r.claims[0].quote).toContain('hyphens');
    expect(r.myths).toContain('A keywords meta tag helps a page rank in Google.');
    for (const c of r.claims) expect(c.id.startsWith('d-')).toBe(false);
  });

  test('a claim whose quote left its page this week is no longer handed out', async () => {
    await db.run(
      `INSERT INTO rule_checks (claim_id, state, note, checked_at, changed_at) VALUES ('g-url-hyphens', 'changed', '', ?, ?)
       ON CONFLICT (claim_id) DO UPDATE SET state = 'changed'`,
      Date.now(),
      Date.now(),
    );
    const r = await ask({ expert: 'technical', question: 'Hyphens or underscores in my URLs?' });
    expect(r.claims.map((c: { id: string }) => c.id)).not.toContain('g-url-hyphens');
  });

  test('a waiting expert gives no claims and says why, never a guess', async () => {
    const r = await ask({ expert: 'keeping', question: 'Why do people stop coming back?' });
    expect(r.claims).toEqual([]);
    expect(r.says).toContain('waiting');
  });
});

describe('get_rulebook: never more than an AI app can take in one answer', () => {
  const said = async (args: Record<string, unknown>) => {
    const text = await textOf('get_rulebook', args);
    return {
      text,
      data: JSON.parse(text) as {
        claims: Array<{ id: string; says: string; topic: string; quote?: string; source?: { url: string } }>;
      },
    };
  };
  test('all of them in short, one expert or a few by name with the source and the exact quote', async () => {
    const all = await said({});
    expect(all.data.claims.length).toBe(CLAIMS.length);
    expect(all.data.claims[0]!.quote).toBeUndefined();
    const sizes: Array<[string, number]> = [['all', all.text.length]];
    for (const topic of new Set(CLAIMS.map((c) => c.topic))) {
      const one = await said({ topic });
      expect(one.data.claims.length).toBe(CLAIMS.filter((c) => c.topic === topic).length);
      expect(one.data.claims.every((c) => c.quote && c.source!.url.startsWith('http'))).toBe(true);
      sizes.push([topic, one.text.length]);
    }
    // Most apps cut an answer off near 100 KB, and a cut list is no list.
    expect(sizes.filter(([, n]) => n > 90_000)).toEqual([]);
    expect(
      (await said({ ids: ['g-no-doorways', 'g-permanent-redirect'] })).data.claims.map((c) => c.id).sort(),
    ).toEqual(['g-no-doorways', 'g-permanent-redirect']);
  });
});
