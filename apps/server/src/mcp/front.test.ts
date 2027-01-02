import { describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createApp } from '../app';
import type { Principal } from '../auth/middleware';
import { buildServer, DOORS, FRONT } from './server';

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const principal = {
  kind: 'key',
  key: { id: 'k', name: 'test', teamId: 't', scopes: ['read', 'write'] },
} as unknown as Principal;

async function connect(all: boolean) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(principal, { all }).connect(a);
  const client = new Client({ name: 'front-test', version: '1' });
  await client.connect(b);
  return client;
}
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as Array<{ text: string }>)[0]!.text;
const doorOf = (hints: { readOnlyHint?: boolean; openWorldHint?: boolean } | undefined) =>
  (hints?.readOnlyHint
    ? hints.openWorldHint
      ? DOORS.web
      : DOORS.read
    : hints?.openWorldHint
      ? DOORS.change_web
      : DOORS.change
  ).name;

describe('the front door: a short list of tools, and every other tool one search away', () => {
  test('an AI sees the everyday tools, find_tools, the doors, and every tool that removes something, and little else', async () => {
    const lean = await connect(false);
    const full = await connect(true);
    const few = (await lean.listTools()).tools;
    const every = (await full.listTools()).tools;
    const names = few.map((t) => t.name);
    for (const name of [...FRONT, 'find_tools', ...Object.values(DOORS).map((d) => d.name)])
      expect([name, names.includes(name)]).toEqual([name, true]);
    for (const t of every)
      if (t.annotations?.destructiveHint) expect([t.name, names.includes(t.name)]).toEqual([t.name, true]);
    // Under the 40 some apps cap at, with room to spare, and a small part of what every conversation used to
    // carry.
    expect(few.length).toBeLessThanOrEqual(25);
    expect(JSON.stringify(few).length).toBeLessThan(JSON.stringify(every).length * 0.4);
    await lean.close();
    await full.close();
  });

  test('each door is labelled exactly like the tools behind it, so an app still asks before a change', async () => {
    const lean = await connect(false);
    const tools = new Map((await lean.listTools()).tools.map((t) => [t.name, t.annotations]));
    expect(tools.get('use_tool')).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(tools.get('use_web_tool')).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    });
    expect(tools.get('change_tool')).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(tools.get('change_web_tool')).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    });
    expect(tools.get('find_tools')).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    await lean.close();
  });

  test('every tool not listed is found by find_tools, which names its door, and only that door runs it', async () => {
    const lean = await connect(false);
    const full = await connect(true);
    const listed = new Set((await lean.listTools()).tools.map((t) => t.name));
    // A card's own tool is not for the AI at all: cards.test.ts holds that nothing names it.
    const forCard = (t: { _meta?: unknown }) =>
      (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility?.join() === 'app';
    const hidden = (await full.listTools()).tools.filter((t) => !listed.has(t.name) && !forCard(t));
    expect(hidden.length).toBeGreaterThan(40);
    for (const t of hidden) {
      const door = doorOf(t.annotations);
      const found = JSON.parse(
        text(await lean.callTool({ name: 'find_tools', arguments: { words: t.name.replaceAll('_', ' ') } })),
      ) as { tools: Array<{ name: string; how: string; args: unknown }> };
      const hit = found.tools.find((x) => x.name === t.name);
      expect([t.name, hit?.how]).toEqual([t.name, `call ${door} with tool "${t.name}" and its args`]);
      expect([t.name, typeof hit?.args]).toEqual([t.name, 'object']);
      // The wrong door turns it away and names the right one, before anything runs.
      const wrong = Object.values(DOORS).find((d) => d.name !== door)!.name;
      const refused = await lean.callTool({ name: wrong, arguments: { tool: t.name, args: {} } });
      expect([t.name, refused.isError, text(refused).includes(`goes through ${door}`)]).toEqual([t.name, true, true]);
    }
    await lean.close();
    await full.close();
  });

  test('a call through a door answers like the tool itself, and wrong arguments are named plainly', async () => {
    const lean = await connect(false);
    const direct = text(await lean.callTool({ name: 'list_sites', arguments: {} }));
    expect(text(await lean.callTool({ name: 'use_tool', arguments: { tool: 'list_sites' } }))).toBe(direct);
    const missing = await lean.callTool({ name: 'use_tool', arguments: { tool: 'get_visit', args: {} } });
    expect([missing.isError, text(missing)]).toEqual([
      true,
      'get_visit needs different arguments. session_id: this is required.',
    ]);
    const typo = await lean.callTool({
      name: 'use_tool',
      arguments: { tool: 'get_timeseries', args: { start_date: '2026-11-01' } },
    });
    expect(text(typo)).toStartWith(
      'get_timeseries needs different arguments. No argument called start_date. This tool takes: site, period',
    );
    const none = await lean.callTool({ name: 'use_tool', arguments: { tool: 'get_everything' } });
    expect(text(none)).toBe(
      'There is no tool called get_everything. Call find_tools with a few words for what you want.',
    );
    const destroys = await lean.callTool({ name: 'change_tool', arguments: { tool: 'disconnect_payment', args: {} } });
    expect(text(destroys)).toBe(
      'disconnect_payment removes or replaces something the owner set up, so it is called by its own name: call disconnect_payment.',
    );
    await lean.close();
  });

  test('a tool left off the list still answers to its exact name, as it always did', async () => {
    const lean = await connect(false);
    const names = (await lean.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('list_funnels');
    const direct = await lean.callTool({ name: 'list_funnels', arguments: { site: 'nowhere.example' } });
    const door = await lean.callTool({
      name: 'use_tool',
      arguments: { tool: 'list_funnels', args: { site: 'nowhere.example' } },
    });
    expect(text(direct)).not.toContain('not found');
    expect(text(direct)).toBe(text(door));
    await lean.close();
  });

  test('a few words find the right tool first', async () => {
    const lean = await connect(false);
    const first = async (words: string) =>
      (
        JSON.parse(text(await lean.callTool({ name: 'find_tools', arguments: { words } }))) as {
          tools: Array<{ name: string }>;
        }
      ).tools[0]?.name;
    expect(await first('where do I rank')).toBe('get_rankings');
    expect(await first('funnel')).toBe('run_funnel');
    expect(await first('competitor gaps')).toBe('find_competitor_gaps');
    expect(await first('competitor keywords')).toBe('get_competitor_keywords');
    expect(await first('report for a client')).toBe('make_client_report');
    await lean.close();
  });
});
