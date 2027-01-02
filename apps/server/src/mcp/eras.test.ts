import { beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import { createSite } from '../db/app';
import { SKILLS_FOLDER } from './skills';

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const NEW = '2026-07-28';
let key = '';

beforeAll(async () => {
  const user = await createUser({ email: 'eras@example.com', password: 'a long enough password', verified: true });
  const teamId = (await createTeam('Eras', user.id)).id;
  await createSite({ domain: 'eras.example', teamId });
  key = (await createApiKey(teamId, 'eras', 'read', user.id)).key;
});

/** Every request the newest app sends, and what came back. */
async function newestApp(path = '/mcp?tools=all') {
  const seen: Array<{ method: string; status: number; type: string }> = [];
  const client = new Client({ name: 'newest', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3300' + path), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (url, init) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { method?: string }) : {};
      const res = await app.fetch(new Request(String(url), init as RequestInit));
      seen.push({
        method: body.method ?? String(init?.method),
        status: res.status,
        type: res.headers.get('content-type') ?? '',
      });
      return res;
    },
  });
  await client.connect(transport);
  return { client, seen };
}

async function olderApp(method: string, params: object, version?: string) {
  const res = await app.fetch(
    new Request('http://localhost:3300/mcp?tools=all', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(version ? { 'mcp-protocol-version': version } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
    }),
  );
  return { status: res.status, type: res.headers.get('content-type') ?? '', json: (await res.json()) as any };
}

describe('the newest AI apps (28 July 2026)', () => {
  test('find us without a greeting, see every tool, and get an answer', async () => {
    const { client, seen } = await newestApp();
    expect(client.getNegotiatedProtocolVersion()).toBe(NEW);
    expect(client.getServerVersion()?.name).toBe('RankTape');
    expect(client.getInstructions()).toContain('RankTape');
    // Our lists only change with a release, so no app is invited to hold a line open and wait for a change.
    const can = client.getServerCapabilities()!;
    expect([can.tools?.listChanged, can.prompts?.listChanged, can.resources?.listChanged]).toEqual([
      false,
      false,
      false,
    ]);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(100);
    expect(tools.every((t) => t.annotations?.title)).toBe(true);
    const r = await client.callTool({ name: 'list_sites', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect((r.content as Array<{ text: string }>)[0]!.text).toContain('eras.example');
    // Not one greeting, and one plain answer to each request: nothing is held open.
    expect(seen.map((s) => s.method)).toEqual(['server/discover', 'tools/list', 'tools/call']);
    expect(seen.every((s) => s.status === 200 && s.type.includes('application/json'))).toBe(true);
    await client.close();
  });

  test('a wrong name and a wrong argument read as plain sentences', async () => {
    const { client } = await newestApp();
    const said = async (name: string, args: object) =>
      (
        (await client.callTool({ name, arguments: args as Record<string, unknown> })).content as Array<{ text: string }>
      )[0]!.text;
    expect(await said('get_visitors', {})).toStartWith('There is no tool called get_visitors.');
    expect(await said('get_overview', { site: 'eras.example', start: 'x' })).toStartWith(
      'get_overview needs different arguments. No argument called start.',
    );
    await client.close();
  });

  test('take our three ways of working (skills) straight from the connector', async () => {
    const { client } = await newestApp();
    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    const { skills: list, invalid } = await skills.list();
    expect(invalid).toEqual([]);
    const names = readdirSync(SKILLS_FOLDER).filter((n) => !n.startsWith('.'));
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(list.map((s) => s.frontmatter.name).sort()).toEqual(names.sort());
    for (const s of list) {
      const file = await skills.read(s);
      expect(file.verified).toBe(true);
      expect(file.text).toBe(readFileSync(join(SKILLS_FOLDER, String(s.frontmatter.name), 'SKILL.md'), 'utf8'));
    }
    await client.close();
  });

  test('a skill only names tools we have', async () => {
    const { client } = await newestApp();
    // These are parts of an answer the skills point at, not tools.
    const known = new Set([...(await client.listTools()).tools.map((t) => t.name), 'how', 'unread', 'how_to_install']);
    for (const n of readdirSync(SKILLS_FOLDER).filter((x) => !x.startsWith('.'))) {
      const named = [
        ...readFileSync(join(SKILLS_FOLDER, n, 'SKILL.md'), 'utf8').matchAll(/`([a-z]+(?:_[a-z]+)*)`/g),
      ].map((m) => m[1]!);
      expect(named.filter((x) => !known.has(x))).toEqual([]);
    }
    await client.close();
  });
});

describe('AI apps from before', () => {
  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
    test(`${version}: the greeting, the list and a tool, each one plain answer`, async () => {
      const hello = await olderApp('initialize', {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'older', version: '1' },
      });
      expect(hello.json.result.protocolVersion).toBe(version);
      expect(hello.json.result.serverInfo.title).toBe('RankTape');
      expect(hello.json.result.instructions).toContain('RankTape');
      const list = await olderApp('tools/list', {}, version);
      expect(list.json.result.tools.length).toBeGreaterThan(100);
      const r = await olderApp('tools/call', { name: 'list_sites', arguments: {} }, version);
      expect(r.json.result.content[0].text).toContain('eras.example');
      for (const x of [hello, list, r]) expect([x.status, x.type.includes('application/json')]).toEqual([200, true]);
    });
  }

  test('one that asks for a version nobody has gets the newest it can greet with', async () => {
    const hello = await olderApp('initialize', {
      protocolVersion: '1999-01-01',
      capabilities: {},
      clientInfo: { name: 'older', version: '1' },
    });
    expect(hello.json.result.protocolVersion).toBe('2025-11-25');
  });
});

describe('what is not a good request gets a clear no', () => {
  const send = (body: string, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request('http://localhost:3300/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body,
      }),
    );

  test('broken JSON, no JSON, too big, and an unknown method', async () => {
    expect((await send('{"jsonrpc":')).status).toBe(400);
    expect((await send('hello', { 'content-type': 'text/plain' })).status).toBe(415);
    expect(
      (
        await send(
          JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { x: 'y'.repeat(1_100_000) } }),
        )
      ).status,
    ).toBe(413);
    const res = await send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'nothing/here', params: {} }));
    expect(((await res.json()) as any).error.code).toBe(-32601);
  });

  test('a line we never open is refused at once, not left hanging', async () => {
    const { client } = await newestApp();
    const started = Date.now();
    await expect(client.listen({ toolsListChanged: true } as never)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
    await client.close();
  });
});
