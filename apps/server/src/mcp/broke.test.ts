import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { ClickHouseError } from '@clickhouse/client';
import type { Principal } from '../auth/middleware';
import { HttpError } from '../lib/http';
import { TooBusy } from '../db/line';
import { addTools, buildServer, ToolError } from './server';

/** What each way of breaking says to somebody's AI: through a real client, from a tool that really throws it. */
let breaks: () => unknown = () => null;
const takeOff = addTools(({ tool }) => {
  tool('break_for_the_test', { title: 'Breaks', description: 'Only in this test.' }, {}, () => breaks());
});
afterAll(takeOff);

async function said(how: () => unknown): Promise<string> {
  breaks = how;
  const user = { kind: 'user', user: { id: 'u_broke', email: 'a@b.example' } } as unknown as Principal;
  const [here, there] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  const server = buildServer(user, { all: true });
  await Promise.all([server.connect(there), client.connect(here)]);
  const r = await client.callTool({ name: 'break_for_the_test', arguments: {} });
  await client.close();
  expect(r.isError).toBe(true);
  return (r.content as Array<{ text: string }>)[0]!.text;
}
const fails = (e: unknown) => () => Promise.reject(e);
const CODE =
  /^Something went wrong in break_for_the_test\. Try it once more in a minute\. If it keeps happening, tell RankTape the code [\w-]{8}\.$/;

describe('a tool that breaks tells an AI nothing about our computers', () => {
  test('a file that is missing, the database, a program mistake, the network: a code, never the words', async () => {
    const secret = `${import.meta.dir}/not-there.json`;
    const inside: Array<[string, () => unknown]> = [
      ['a file', () => readFileSync(secret)],
      [
        'ClickHouse',
        fails(
          new ClickHouseError({
            message: "Unknown identifier 'x': While processing SELECT x FROM hits",
            code: '47',
            type: 'UNKNOWN_IDENTIFIER',
          }),
        ),
      ],
      [
        'Postgres',
        fails(Object.assign(new Error('relation "api_keys" does not exist'), { code: '42P01', severity: 'ERROR' })),
      ],
      ['the network', () => fetch('http://127.0.0.1:1/')],
      ['a mistake of ours', () => (undefined as unknown as { site: string }).site],
      ['not even an error', fails('postgres://user:pass@10.0.0.4:5432/app')],
      ['our own words around a path', fails(new Error(`Could not open ${secret}`))],
      ['our own words around another error', fails(new Error('The list did not come', { cause: new TypeError('x') }))],
    ];
    for (const [what, how] of inside.slice(0, 7)) {
      const words = await said(how);
      expect([what, words]).toEqual([what, expect.stringMatching(CODE)]);
    }
    expect(await said(inside[7]![1])).toBe('Could not run break_for_the_test: The list did not come');
  });

  test('what we wrote for people still reaches them', async () => {
    expect(await said(fails(new ToolError('Send the search and its results.')))).toBe(
      'Send the search and its results.',
    );
    expect(await said(fails(new HttpError(404, 'That link is gone.')))).toBe('That link is gone.');
    expect(await said(fails(new Error('Only http and https links are allowed.')))).toBe(
      'Could not run break_for_the_test: Only http and https links are allowed.',
    );
  });

  test('busy and slow say when to come back', async () => {
    expect(await said(fails(new TooBusy('now')))).toBe('RankTape is busy for a moment. Try again in a few seconds.');
    expect(await said(fails(new DOMException('The operation timed out.', 'TimeoutError')))).toBe(
      'break_for_the_test took too long to answer. Try it once more in a minute.',
    );
  });
});
