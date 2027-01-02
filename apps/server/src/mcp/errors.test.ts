import { describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Principal } from '../auth/middleware';
import { createApp } from '../app';
import { buildServer } from './server';

createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

/**
 * What an AI reads after a call that can't be run: a real call, through a real client, checked by our real
 * tools.
 */
async function said(name: string, args: Record<string, unknown> = {}, shown = { all: true }): Promise<string> {
  const user = { kind: 'user', user: { id: 'u_errors', email: 'a@b.example' } } as unknown as Principal;
  const [here, there] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  const server = buildServer(user, shown);
  await Promise.all([server.connect(there), client.connect(here)]);
  const r = await client.callTool({ name, arguments: args });
  await client.close();
  expect(r.isError).toBe(true);
  return (r.content as Array<{ text: string }>)[0]!.text;
}

describe('an AI gets plain answers instead of protocol errors', () => {
  test('a tool that does not exist', async () => {
    expect(await said('get_visitors')).toBe(
      'There is no tool called get_visitors. Ask for the list of tools (tools/list), or start with list_sites.',
    );
    // A name every object has is not a tool either.
    expect(await said('constructor')).toStartWith('There is no tool called constructor.');
  });

  test('each wrong argument is named, with what to do', async () => {
    expect(await said('get_overview', { period: 'last_week' })).toMatch(
      /^get_overview needs different arguments\. period: use one of "today", .*"30d".*\.$/,
    );
    expect(await said('get_visit', { site: 'a.example' })).toBe(
      'get_visit needs different arguments. session_id: this is required.',
    );
    expect(await said('get_breakdown', { dimension: 'page', limit: 'ten' })).toBe(
      'get_breakdown needs different arguments. limit: this should be a number.',
    );
    expect(await said('run_funnel', { steps: '/pricing' })).toBe(
      'run_funnel needs different arguments. steps: this should be an array.',
    );
  });

  test('sizes read as limits', async () => {
    expect(await said('get_breakdown', { dimension: 'page', limit: 0 })).toBe(
      'get_breakdown needs different arguments. limit: at least 1.',
    );
    expect(await said('get_breakdown', { dimension: 'page', limit: 101 })).toBe(
      'get_breakdown needs different arguments. limit: at most 100.',
    );
    expect(await said('get_visit', { session_id: 'x'.repeat(5000) })).toMatch(
      /^get_visit needs different arguments\. session_id: at most \d+ characters\.$/,
    );
  });

  test('our own messages and several problems stay readable, nested paths keep their place', async () => {
    expect(await said('get_breakdown', { dimension: 'page', from: '2026-13-45', limit: 101 })).toBe(
      'get_breakdown needs different arguments. from: Use a real date, like 2026-11-01; limit: at most 100.',
    );
    expect(await said('run_funnel', { steps: [{}, {}] })).toMatch(/steps\.0\.\w+: this is required/);
    expect(await said('get_overview', { start_date: '2026-11-01' })).toBe(
      'get_overview needs different arguments. No argument called start_date. This tool takes: site, period, from, to, filters.',
    );
  });

  test('the front door says it just as plainly', async () => {
    const lean = { all: false };
    expect(await said('use_tool', {}, lean)).toBe('use_tool needs different arguments. tool: this is required.');
    expect(await said('use_tool', { tool: 'get_visitors' }, lean)).toStartWith('There is no tool called get_visitors.');
    expect(await said('use_tool', { tool: 'get_breakdown', args: { dimension: 'page', limit: 101 } }, lean)).toBe(
      'get_breakdown needs different arguments. limit: at most 100.',
    );
  });
});
