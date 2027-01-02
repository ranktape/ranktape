/**
 * The AI apps we know by name. One list for the server (which app a connection is), the dashboard (Settings,
 * Connect AI: the tick on the one that is connected, and the way in for each) and the website's guide.
 */
export const AI_APP_IDS = [
  'claude',
  'chatgpt',
  'code',
  'cursor',
  'vscode',
  'codex',
  'gemini',
  'lovable',
  'replit',
  'antigravity',
  'perplexity',
  'windsurf',
  'copilot',
  'bolt',
  'mistral',
  'opencode',
  'zed',
  'jetbrains',
  'kiro',
  'cline',
  'other',
] as const;
export type AiApp = (typeof AI_APP_IDS)[number];

export const CLAUDE_PAGE = 'https://claude.ai/plugins/id/plugin_01FU76Gm8GiUS6ciHbbyaWCf?via=directory';
export const OUR_MCP = 'https://app.ranktape.com/mcp';

/**
 * What an app calls itself when it signs in, and the address it asks to be sent back to. The first that fits
 * wins, so the narrower name stands before the wider one (Claude Code before Claude, Copilot CLI before
 * Copilot in VS Code).
 */
const KNOWN: Array<[AiApp, name: RegExp, back?: RegExp]> = [
  ['code', /claude[ -]?code/],
  ['claude', /^claude\b/, /claude\.(ai|com)/],
  ['chatgpt', /chatgpt|openai(?!.*codex)/, /chatgpt\.com|openai\.com/],
  ['codex', /codex/],
  ['cursor', /cursor|grok build/, /"cursor:\/\//],
  ['copilot', /copilot[ -]?cli/],
  ['vscode', /visual studio code|vs ?code|copilot/, /vscode/],
  ['antigravity', /antigravity/, /antigravity\.google/],
  ['gemini', /gemini/],
  ['lovable', /lovable/, /lovable\.(dev|app)/],
  ['replit', /replit/, /replit\.com/],
  ['perplexity', /perplexity/, /perplexity\.ai/],
  // Windsurf is becoming Devin Desktop.
  ['windsurf', /windsurf|devin/, /"windsurf:\/\/|windsurf\.com|devin\.ai/],
  ['bolt', /^bolt\b|bolt\.new|stackblitz/, /bolt\.new|stackblitz\.com/],
  ['mistral', /mistral|le chat/, /mistral\.ai/],
  ['opencode', /opencode/],
  ['zed', /^zed\b/],
  ['jetbrains', /jetbrains|intellij|pycharm|webstorm|phpstorm|goland|rubymine|\brider\b|junie/, /jetbrains/],
  ['kiro', /\bkiro\b/, /"kiro:\/\/|kiro\.dev/],
  ['cline', /\bcline\b/],
];

/** Which app a name and its return addresses (a JSON list) belong to. */
export function aiOfApp(name: string, redirectUris = ''): AiApp {
  const n = name.trim().toLowerCase();
  const r = redirectUris.toLowerCase();
  return KNOWN.find(([, own]) => own.test(n))?.[0] ?? KNOWN.find(([, , back]) => back?.test(r))?.[0] ?? 'other';
}
