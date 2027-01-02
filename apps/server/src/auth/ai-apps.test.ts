import { describe, expect, test } from 'bun:test';
import { aiOfApp, aiOfKey } from './ai-apps';

describe('which AI a connection is', () => {
  test('signed-in apps, by name and by where they are sent back', () => {
    expect(aiOfApp('Claude', '["https://claude.ai/api/mcp/auth_callback"]')).toBe('claude');
    expect(aiOfApp('MCP client', '["https://claude.com/api/mcp/auth_callback"]')).toBe('claude');
    expect(aiOfApp('ChatGPT', '["https://chatgpt.com/connector_platform_oauth_redirect"]')).toBe('chatgpt');
    expect(aiOfApp('Claude Code (ranktape)', '["http://localhost:53124/callback"]')).toBe('code');
    expect(aiOfApp('Cursor', '["cursor://anysphere.cursor-retrieval/oauth/user-ranktape/callback"]')).toBe('cursor');
    expect(aiOfApp('Visual Studio Code', '["http://127.0.0.1:33418","https://vscode.dev/redirect"]')).toBe('vscode');
    expect(aiOfApp('Codex', '["http://127.0.0.1:1455/callback"]')).toBe('codex');
    expect(aiOfApp('Gemini CLI MCP Client', '["http://localhost:7777/oauth/callback"]')).toBe('gemini');
    expect(aiOfApp('Lovable', '["https://lovable.dev/oauth/callback"]')).toBe('lovable');
    expect(aiOfApp('Grok Build', '["cursor://anysphere.cursor-mcp/oauth/callback"]')).toBe('cursor');
    expect(aiOfApp('MCP client', '["https://www.perplexity.ai/rest/connections/oauth_callback"]')).toBe('perplexity');
    expect(aiOfApp('mcp', '["https://antigravity.google/oauth-callback"]')).toBe('antigravity');
    expect(aiOfApp('GitHub Copilot CLI')).toBe('copilot');
    expect(aiOfApp('GitHub Copilot')).toBe('vscode');
    // Words that only hold a name are not that app.
    for (const n of ['Lightning Bolt CRM helper', 'Organized agent', 'Inclined', 'claudette'])
      expect([n, aiOfApp(n)]).toEqual([n, 'other']);
    expect(aiOfApp('Some agent', '["http://localhost:9000/cb"]')).toBe('other');
  });

  test('keys the CLI made inside an AI', () => {
    expect(aiOfKey("Sam's MacBook · Claude Code")).toBe('code');
    expect(aiOfKey('build-box · Cursor')).toBe('cursor');
    // Was 'other': the server's own list had no Codex, though the screen offered it.
    expect(aiOfKey('laptop · Codex')).toBe('codex');
    expect(aiOfKey('laptop · ranktape CLI')).toBeNull();
    expect(aiOfKey('My script key')).toBeNull();
  });
});
