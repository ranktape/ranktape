import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createApp } from '../app';
import type { Principal } from '../auth/middleware';
import { config } from '../config';
import { shownTo } from './routes';
import { buildServer, CHAT, INSTRUCTIONS, type Shown } from './server';

/**
 * What Claude's connector directory checks before it lists a connector: every tool named, titled and labelled
 * for what it does; the server's name and mark; sign-in with Claude's own return addresses; a 401 that says
 * where to sign in; a privacy policy and a page on how to connect. Each one is checked here, so a change that
 * would get RankTape turned away fails before it ships.
 */

const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const call = (path: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:3300' + path, init));

async function connect(shown: Shown) {
  const principal = {
    kind: 'key',
    key: { id: 'k', name: 'test', teamId: 't', scopes: ['read', 'write'] },
  } as unknown as Principal;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(principal, shown).connect(a);
  const client = new Client({ name: 'directory-test', version: '1' });
  await client.connect(b);
  const { tools } = await client.listTools();
  const info = client.getServerVersion();
  await client.close();
  return { tools, info };
}

describe("ready for Claude's connector directory", () => {
  test('every tool, in the short list and the full one, has a fair name, a title, and says whether it reads or changes', async () => {
    for (const shown of [{}, { all: true }, { chat: true }, { all: true, cloud: true }]) {
      const { tools } = await connect(shown);
      expect(tools.length).toBeGreaterThan(0);
      for (const t of tools) {
        const a = t.annotations ?? {};
        expect([t.name, /^[a-zA-Z0-9_-]{1,64}$/.test(t.name)]).toEqual([t.name, true]);
        expect([t.name, Boolean(t.title?.trim())]).toEqual([t.name, true]);
        // Claude's submission form reads the title from the annotations, and flags a tool that has it only
        // above them.
        expect([t.name, a.title]).toEqual([t.name, t.title!]);
        expect([t.name, Boolean(t.description?.trim())]).toEqual([t.name, true]);
        expect([t.name, t.description!.length <= 1200]).toEqual([t.name, true]);
        expect([t.name, typeof a.readOnlyHint, typeof a.destructiveHint]).toEqual([t.name, 'boolean', 'boolean']);
        // A tool can't both only read and destroy.
        expect([t.name, a.readOnlyHint && a.destructiveHint]).toEqual([t.name, false]);
        // ChatGPT asks for this one too: does it reach outside RankTape?
        expect([t.name, typeof a.openWorldHint]).toEqual([t.name, 'boolean']);
        // A description says what the tool does. Both directories refuse one that tells the AI how to behave,
        // sends it to other tools, or has it take orders from outside.
        expect([
          t.name,
          t.description!.match(
            /\bfollow (them|these|the rules)\b|\byour own (web )?search\b|\bignore (all|any|previous)\b|\bsystem prompt\b|\binstead of (other|another) (tool|app)s?\b/i,
          )?.[0] ?? null,
        ]).toEqual([t.name, null]);
      }
      // No two tools share a name (a directory listing would hide one).
      expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    }
  });

  // The form's own tick box: "Tool descriptions contain no instructions about model behavior, other tools, or
  // external instruction sources". How to word an answer belongs in the server's instructions, not in a
  // tool's description.
  const ORDERS =
    /\bnever (as )?instructions\b|\bserver instructions\b|\b(tell|ask) the owner\b|\bgive (them|the owner)\b|\bsay so\b|\bcall (this|it|again|them)\b|\bdon't (explain|send|ask|answer|judge)\b|\bnever (take|suggest|cite|publish|promise|fill|add|post|give|write|invent|call|buy)\b|\bopen it yourself\b|\bbefore you\b|[.:;] (say|tell|ask|quote|report|word|call|treat|link|never|don't|start here)\b|^(say|tell|call)\b/i;

  test('no description tells the AI how to behave, or names another tool', async () => {
    const found: string[] = [];
    for (const shown of [{ all: true }, { all: true, cloud: true }, { chat: true }]) {
      const { tools } = await connect(shown);
      const names = tools.map((t) => t.name).filter((n) => n.includes('_'));
      const all = (await connect({ all: true })).tools.map((t) => t.name).filter((n) => n.includes('_'));
      for (const t of tools) {
        const params = Object.entries((t.inputSchema.properties ?? {}) as Record<string, { description?: string }>);
        for (const [where, text] of [
          [t.name, t.description ?? ''],
          ...params.map(([k, v]) => [`${t.name}.${k}`, v.description ?? '']),
        ] as Array<[string, string]>) {
          const order = text.match(ORDERS)?.[0];
          const other = [...names, ...all].find((n) => n !== t.name && new RegExp(`\\b${n}\\b`).test(text));
          if (order || other) found.push(`${where}: ${order ?? other}`);
        }
      }
    }
    expect([...new Set(found)].sort()).toEqual([]);
  });

  test('an answer with words strangers wrote says they are not orders, now that no description does', async () => {
    const src = [...new Bun.Glob('**/*.ts').scanSync(`${import.meta.dir}/..`)]
      .filter((f) => !f.endsWith('.test.ts'))
      .map((f) => readFileSync(`${import.meta.dir}/../${f}`, 'utf8'))
      .join('\n');
    const { tools } = await connect({ all: true });
    const theirs = tools.filter((t) =>
      /other people's words|words from (outside|other websites)|are from (outside|other websites)|written by other people/.test(
        t.description!,
      ),
    );
    expect(theirs.length).toBeGreaterThan(12);
    const unmarked = theirs
      .filter((t) => !new RegExp(`tool\\(\\s*'${t.name}',\\s*\\{\\s*outside: true`).test(src))
      .map((t) => t.name);
    expect(unmarked).toEqual([]);
  });

  test('the server says its name and shows its mark', async () => {
    const { info } = await connect({});
    expect(info).toMatchObject({ name: 'RankTape', title: 'RankTape' });
    expect(info?.icons?.length).toBeGreaterThan(0);
    for (const i of info?.icons ?? []) expect(i.src.startsWith(`${config.appUrl}/assets/`)).toBe(true);
  });

  const register = async (name: string, uri: string) => {
    const res = await call('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [uri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    return { status: res.status, id: ((await res.json()) as { client_id: string }).client_id };
  };
  const viaApp = (clientId: string) =>
    ({ kind: 'oauth', grant: { clientId, userId: 'u', teamId: 't', scope: 'read' } }) as unknown as Principal;

  test("Claude's own return addresses can register, and so can Claude Code's on this computer", async () => {
    for (const uri of [
      'https://claude.ai/api/mcp/auth_callback',
      'https://claude.com/api/mcp/auth_callback',
      'http://localhost:53682/callback',
    ]) {
      expect([uri, (await register('Claude', uri)).status]).toEqual([uri, 201]);
    }
  });

  test('Claude gets every tool by its own name and no catch-all doors, ChatGPT its own list; other apps keep the short list', async () => {
    const claude = await register('Claude', 'https://claude.ai/api/mcp/auth_callback');
    const other = await register('Some AI', 'http://127.0.0.1:40111/callback');
    const chatgpt = await register('ChatGPT', 'https://chatgpt.com/connector/oauth/abc123');
    const cloud = await register('Some AI in a browser', 'https://ai.example.com/mcp/callback');
    expect(await shownTo(viaApp(claude.id), undefined)).toEqual({ all: true, cloud: true });
    expect(await shownTo(viaApp(chatgpt.id), undefined)).toEqual({ chat: true, cloud: true });
    expect(await shownTo(viaApp(chatgpt.id), 'all')).toEqual({ all: true, cloud: true });
    expect(await shownTo(viaApp(cloud.id), undefined)).toEqual({ cloud: true });
    expect(await shownTo(viaApp(other.id), undefined)).toEqual({ cloud: false });
    expect(await shownTo(viaApp(other.id), 'all')).toEqual({ all: true, cloud: false });
    expect(await shownTo(viaApp('nobody'), undefined)).toEqual({ cloud: true });
    for (const shown of [{ all: true }, { chat: true }]) {
      const names = (await connect(shown)).tools.map((t) => t.name);
      for (const door of ['use_tool', 'use_web_tool', 'change_tool', 'change_web_tool', 'find_tools'])
        expect([door, names.includes(door)]).toEqual([door, false]);
    }
  });

  test("ChatGPT's list is real tools, holds every one the guide sends it to, and stays under the size it can take", async () => {
    const { tools } = await connect({ chat: true });
    expect(tools.map((t) => t.name).sort()).toEqual([...CHAT].sort());
    const every = (await connect({ all: true })).tools.map((t) => t.name);
    for (const name of every)
      if (new RegExp(`\\b${name}\\b`).test(INSTRUCTIONS) && name.includes('_'))
        expect([name, CHAT.includes(name)]).toEqual([name, true]);
    expect(JSON.stringify(tools).length).toBeLessThan(90_000);
  });

  test('an AI on its maker’s computers has nowhere to put a secret; one on the owner’s own computer may pass on the webhook’s', async () => {
    const asks = (tools: Array<{ name: string; inputSchema: unknown }>) =>
      tools
        .filter((t) =>
          Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).some((k) =>
            /secret|password|passcode|token|api_?key|credential/i.test(k),
          ),
        )
        .map((t) => t.name);
    expect(asks((await connect({ chat: true })).tools)).toEqual([]);
    expect(asks((await connect({ all: true, cloud: true })).tools)).toEqual([]);
    expect(asks((await connect({ all: true })).tools)).toEqual(['connect_payment']);
    const words = (await connect({ chat: true })).tools.find((t) => t.name === 'connect_payment')!.description!;
    expect(words).toContain('no secret is ever typed in a chat');
  });

  test('asking without a sign-in gets a 401 that says where to sign in, and the sign-in server describes itself', async () => {
    const res = await call('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(
      /^Bearer resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource[^"]*"/,
    );
    const resource = (await (await call('/.well-known/oauth-protected-resource/mcp')).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource.resource).toBe(`${config.appUrl}/mcp`);
    expect(resource.authorization_servers).toEqual([config.appUrl]);
    const as = (await (await call('/.well-known/oauth-authorization-server')).json()) as Record<
      string,
      string[] | string
    >;
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.registration_endpoint).toBe(`${config.appUrl}/oauth/register`);
    expect(as.grant_types_supported).toContain('refresh_token');
    expect(as.token_endpoint_auth_methods_supported).toContain('none');
  });
});
