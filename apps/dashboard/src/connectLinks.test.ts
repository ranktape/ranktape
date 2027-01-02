import { describe, expect, test } from 'bun:test';
import { AI_APP_IDS, CLAUDE_PAGE, OUR_MCP } from '@ranktape/shared/src/ai-apps';
import {
  ALL_APPS,
  appOf,
  byHand,
  claudeCodeLine,
  cursorLink,
  MORE_APPS,
  startWay,
  vscodeLink,
  wayIn,
} from './connectLinks';

const URL_ = 'https://app.example/mcp';

describe('one press to connect an AI app', () => {
  test("Cursor's install link carries the server entry the way Cursor documents it", () => {
    const link = new URL(cursorLink(URL_));
    expect(link.protocol).toBe('cursor:');
    expect(link.host + link.pathname).toBe('anysphere.cursor-deeplink/mcp/install');
    expect(link.searchParams.get('name')).toBe('ranktape');
    // base64 of the entry alone (no outer name), read back through the address's own decoding
    expect(JSON.parse(atob(link.searchParams.get('config')!))).toEqual({ url: URL_ });
  });

  test("VS Code's install link is the JSON it accepts, with the name inside", () => {
    const link = vscodeLink(URL_);
    expect(link.startsWith('vscode:mcp/install?')).toBe(true);
    expect(JSON.parse(decodeURIComponent(link.slice('vscode:mcp/install?'.length)))).toEqual({
      name: 'ranktape',
      type: 'http',
      url: URL_,
    });
  });

  test('an address with characters that need care survives both links', () => {
    const odd = 'https://app.example/mcp?team=a+b&x=é';
    const bytes = Uint8Array.from(atob(new URL(cursorLink(odd)).searchParams.get('config')!), (c) => c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(bytes)).url).toBe(odd);
    expect(JSON.parse(decodeURIComponent(vscodeLink(odd).split('?').slice(1).join('?'))).url).toBe(odd);
  });

  test('every app has exactly one press, and it does something', () => {
    for (const [app] of ALL_APPS) {
      const w = wayIn(app, URL_);
      expect(w.button.length).toBeGreaterThan(3);
      expect(w.then.length).toBeGreaterThan(10);
      // A link to follow, or something to copy: never a button that does nothing.
      expect(Boolean(w.href) || Boolean(w.copy)).toBe(true);
      if (w.page) expect(w.page.startsWith('https://')).toBe(true);
    }
    // The real RankTape has its own page in Claude. A copy on another address is added by that address.
    expect(wayIn('claude', OUR_MCP)).toMatchObject({ href: CLAUDE_PAGE, copy: OUR_MCP });
    const claude = wayIn('claude', URL_);
    const link = new URL(claude.href!);
    expect(link.origin + link.pathname).toBe('https://claude.ai/customize/connectors');
    expect(Object.fromEntries(link.searchParams)).toEqual({
      modal: 'add-custom-connector',
      connectorName: 'RankTape',
      connectorUrl: URL_,
    });
    expect(claude.copy).toBe(URL_);
    expect(wayIn('chatgpt', URL_)).toMatchObject({ page: 'https://chatgpt.com/plugins', copy: URL_ });
    expect(wayIn('code', URL_).copy).toBe(claudeCodeLine(URL_));
    expect(claudeCodeLine(URL_)).toBe('claude mcp add --transport http ranktape https://app.example/mcp');
    expect(wayIn('codex', URL_).copy).toBe('codex mcp add ranktape --url https://app.example/mcp');
    expect(wayIn('gemini', URL_).copy).toBe('gemini mcp add --transport http ranktape https://app.example/mcp');
    expect(wayIn('lovable', URL_)).toMatchObject({ page: 'https://lovable.dev/dashboard?connectors', copy: URL_ });
  });

  test('the apps under Other: the makers’ own link, line or form, and our address in each', () => {
    const replit = new URL(wayIn('replit', URL_).href!);
    expect(replit.origin + replit.pathname).toBe('https://replit.com/integrations');
    expect(JSON.parse(atob(replit.searchParams.get('mcp')!))).toEqual({ displayName: 'RankTape', baseUrl: URL_ });
    expect(wayIn('copilot', URL_).copy).toBe('copilot mcp add --transport http ranktape https://app.example/mcp');
    expect(wayIn('opencode', URL_).copy).toBe('opencode mcp add ranktape --global --url https://app.example/mcp');
    // This one's settings file calls the address by another name.
    expect(JSON.parse(wayIn('windsurf', URL_).copy!)).toEqual({ mcpServers: { ranktape: { serverUrl: URL_ } } });
    expect(JSON.parse(wayIn('kiro', URL_).copy!)).toEqual({ mcpServers: { ranktape: { url: URL_ } } });
    for (const [app] of MORE_APPS)
      expect([app, wayIn(app, URL_).copy?.includes(URL_), wayIn(app, URL_).then.length < 190]).toEqual([
        app,
        true,
        true,
      ]);
  });

  test('every app known by name has its place on the screen, once', () => {
    const shown = ALL_APPS.map(([id]) => id);
    expect(new Set(shown).size).toBe(shown.length);
    // JetBrains is recognised when it connects, but its page says nothing about signing in, so no way in is
    // promised.
    expect(AI_APP_IDS.filter((id) => !shown.includes(id))).toEqual(['jetbrains']);
  });

  test('by hand, each editor gets its own file and shape', () => {
    expect(byHand('cursor', URL_).file).toBe('~/.cursor/mcp.json');
    expect(JSON.parse(byHand('cursor', URL_).text)).toEqual({ mcpServers: { ranktape: { url: URL_ } } });
    expect(JSON.parse(byHand('vscode', URL_).text)).toEqual({ servers: { ranktape: { type: 'http', url: URL_ } } });
  });
});

describe('one press to start an AI app on a job', () => {
  const ASK =
    'Run RankTape for café.example: call the RankTape tool run_checks (or run `npx --yes https://app.example/cli/ranktape.tgz run` in a terminal) and do every job it lists.';

  test('Claude Code and Cursor open with the request typed in, by their own documented links', () => {
    const code = new URL(startWay('code', ASK).href!);
    expect(code.protocol).toBe('claude-cli:');
    expect(code.host).toBe('open');
    expect(code.searchParams.get('q')).toBe(ASK);
    const cursor = new URL(startWay('cursor', ASK).href!);
    expect(cursor.protocol).toBe('cursor:');
    expect(cursor.host + cursor.pathname).toBe('anysphere.cursor-deeplink/prompt');
    expect(cursor.searchParams.get('text')).toBe(ASK);
    // Both makers cap the length of a link: ours is far under the smaller cap (5,000 characters).
    expect(startWay('code', ASK).href!.length).toBeLessThan(2000);
  });

  test('Claude and ChatGPT open their own page, and the request is on the clipboard in case the box stays empty', () => {
    for (const [app, host] of [
      ['claude', 'claude.ai'],
      ['chatgpt', 'chatgpt.com'],
    ] as const) {
      const w = startWay(app, ASK);
      const page = new URL(w.page!);
      expect(page.protocol).toBe('https:');
      expect(page.host).toBe(host);
      expect(page.searchParams.get('q')).toBe(ASK);
      expect(w.copy).toBe(ASK);
      expect(w.then).toContain('paste');
    }
  });

  test('every app has one press that does something, and the request is always copied', () => {
    for (const [app] of ALL_APPS) {
      const w = startWay(app, ASK);
      expect(w.copy).toBe(ASK);
      expect(w.button.length).toBeGreaterThan(3);
      expect(w.then.length).toBeGreaterThan(10);
    }
  });

  test('which app a connected AI is, from the name it signed in with', () => {
    expect(appOf({ name: 'Claude', via: 'mcp' })).toBe('claude');
    expect(appOf({ name: 'Claude Code', via: 'mcp' })).toBe('code');
    expect(appOf({ name: 'claude on my mac', via: 'cli' })).toBe('code');
    expect(appOf({ name: 'ChatGPT', via: 'mcp' })).toBe('chatgpt');
    expect(appOf({ name: 'Cursor', via: 'mcp' })).toBe('cursor');
    expect(appOf({ name: 'Grok Build', via: 'mcp' })).toBe('cursor');
    expect(appOf({ name: 'Visual Studio Code', via: 'mcp' })).toBe('vscode');
    expect(appOf({ name: 'Codex', via: 'mcp' })).toBe('codex');
    expect(appOf({ name: 'Gemini CLI MCP Client', via: 'mcp' })).toBe('gemini');
    expect(appOf({ name: 'Lovable', via: 'mcp' })).toBe('lovable');
    expect(appOf({ name: 'My laptop', via: 'cli' })).toBe('other');
    expect(appOf(null)).toBeNull();
  });
});
