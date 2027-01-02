import { aiOfApp, CLAUDE_PAGE, OUR_MCP, type AiApp } from '@ranktape/shared/src/ai-apps';
export type { AiApp };

/** [id, the name people know it by, its logo] */
type App = [AiApp, string, string | null];
export const AI_APPS: App[] = [
  ['claude', 'Claude', 'Claude'],
  ['chatgpt', 'ChatGPT', 'ChatGPT'],
  ['code', 'Claude Code', 'Claude'],
  ['cursor', 'Grok Build', 'Cursor'],
  ['vscode', 'VS Code', 'VS Code'],
  ['codex', 'Codex', 'ChatGPT'],
  ['gemini', 'Gemini CLI', 'Gemini'],
  ['lovable', 'Lovable', 'Lovable'],
  ['other', 'Other', null],
];
/** Under "Other": the rest whose own way in we have read on their makers' pages. */
export const MORE_APPS: App[] = [
  ['replit', 'Replit', 'Replit'],
  ['perplexity', 'Perplexity', 'Perplexity'],
  ['antigravity', 'Antigravity', null],
  ['windsurf', 'Windsurf', 'Windsurf'],
  ['bolt', 'Bolt', null],
  ['copilot', 'Copilot CLI', 'Copilot'],
  ['mistral', 'Mistral', 'Mistral'],
  ['opencode', 'OpenCode', 'OpenCode'],
  ['zed', 'Zed', 'Zed'],
  ['kiro', 'Kiro', null],
  ['cline', 'Cline', 'Cline'],
];
/** Every one that is an app of its own, for finding which is connected. */
export const ALL_APPS: App[] = [...AI_APPS.slice(0, -1), ...MORE_APPS, AI_APPS.at(-1)!];

const NAME = 'ranktape';

const base64 = (text: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

export const cursorLink = (url: string): string =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(base64(JSON.stringify({ url })))}`;

export const vscodeLink = (url: string): string =>
  `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: NAME, type: 'http', url }))}`;

/** Claude shows the name to the person, so it is our name as people write it. */
const claudeLink = (url: string): string =>
  `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=RankTape&connectorUrl=${encodeURIComponent(url)}`;

export const claudeCodeLine = (url: string): string => `claude mcp add --transport http ${NAME} ${url}`;

const codexLine = (url: string): string => `codex mcp add ${NAME} --url ${url}`;

const geminiLine = (url: string): string => `gemini mcp add --transport http ${NAME} ${url}`;

const copilotLine = (url: string): string => `copilot mcp add --transport http ${NAME} ${url}`;

const opencodeLine = (url: string): string => `opencode mcp add ${NAME} --global --url ${url}`;

const replitLink = (url: string): string =>
  `https://replit.com/integrations?mcp=${encodeURIComponent(base64(JSON.stringify({ displayName: 'RankTape', baseUrl: url })))}`;

/** By hand: the file to put it in, and what to put. */
export function byHand(app: 'cursor' | 'vscode' | 'windsurf' | 'kiro', url: string): { file: string; text: string } {
  const json = (o: unknown) => JSON.stringify(o, null, 2);
  switch (app) {
    case 'cursor':
      return { file: '~/.cursor/mcp.json', text: json({ mcpServers: { [NAME]: { url } } }) };
    case 'vscode':
      return { file: '.vscode/mcp.json', text: json({ servers: { [NAME]: { type: 'http', url } } }) };
    case 'windsurf':
      return { file: 'mcp_config.json', text: json({ mcpServers: { [NAME]: { serverUrl: url } } }) };
    case 'kiro':
      return { file: '~/.kiro/settings/mcp.json', text: json({ mcpServers: { [NAME]: { url } } }) };
  }
}

export interface Way {
  /** what the one button says */
  button: string;
  /** a link the button follows (an app's own install link) */
  href?: string;
  /** a page the button opens in a new tab, after copying `copy` */
  page?: string;
  /** what the press puts on the clipboard; beside an `href`, the address to type by hand if the link fails */
  copy?: string;
  /** the one line under the button: what happens next, in the app's own words for its buttons */
  then: string;
}

/** The one press for each app, and what the person does after it. */
export function wayIn(app: AiApp, url: string): Way {
  switch (app) {
    case 'claude':
      if (url === OUR_MCP)
        return {
          button: 'Add to Claude',
          href: CLAUDE_PAGE,
          copy: url,
          then: 'RankTape’s own page in Claude opens. Add it there, and sign in.',
        };
      return {
        button: 'Add to Claude',
        href: claudeLink(url),
        copy: url,
        then: 'Claude opens with everything filled in. Press “Continue”, then “Add”, and sign in.',
      };
    case 'chatgpt':
      return {
        button: 'Copy and open ChatGPT',
        page: 'https://chatgpt.com/plugins',
        copy: url,
        then: 'In ChatGPT press “+”, then “Add custom MCP server”. Paste, and sign in.',
      };
    case 'code':
      return {
        button: 'Copy the line',
        copy: claudeCodeLine(url),
        then: 'Paste it in your terminal. Then type /mcp in Claude Code and sign in.',
      };
    case 'cursor':
      return {
        button: 'Add to Grok Build',
        href: cursorLink(url),
        then: 'Grok Build (it was Cursor) opens and asks to add RankTape. Say yes, then sign in.',
      };
    case 'vscode':
      return {
        button: 'Add to VS Code',
        href: vscodeLink(url),
        then: 'VS Code opens and asks to add RankTape. Say yes, then sign in.',
      };
    case 'codex':
      return {
        button: 'Copy the line',
        copy: codexLine(url),
        then: `Paste it in your terminal, then run \`codex mcp login ${NAME}\` and sign in.`,
      };
    case 'gemini':
      return {
        button: 'Copy the line',
        copy: geminiLine(url),
        then: `Paste it in your terminal. Then type \`/mcp auth ${NAME}\` in Gemini CLI and sign in.`,
      };
    case 'lovable':
      return {
        button: 'Copy and open Lovable',
        page: 'https://lovable.dev/dashboard?connectors',
        copy: url,
        then: 'In Lovable press “Add custom”, then “MCP server”. Name it RankTape, paste the address, press “Add & authorize”.',
      };
    case 'replit':
      return {
        button: 'Add to Replit',
        href: replitLink(url),
        copy: url,
        then: 'Replit opens with everything filled in. Press “Test & save”, and sign in.',
      };
    case 'perplexity':
      return {
        button: 'Copy and open Perplexity',
        page: 'https://www.perplexity.ai/computer/plugins',
        copy: url,
        then: 'In Perplexity press “Add custom”, then “Add MCP connector”. Choose “Remote”, paste, press “Add as plugin”, then “Connect”.',
      };
    case 'antigravity':
      return {
        button: 'Copy the address',
        copy: url,
        then: 'In Antigravity open Plugins, then Installed. Beside MCP Servers press “+”, then “Custom”. Paste, press “Add”, then “Authenticate”.',
      };
    case 'windsurf':
      return {
        button: 'Copy these lines',
        copy: byHand('windsurf', url).text,
        then: 'In Windsurf’s MCP menu press “Open MCP config file”. Paste them there, and sign in when it asks.',
      };
    case 'bolt':
      return {
        button: 'Copy the address',
        copy: url,
        then: 'In Bolt press “+”, “Connectors”, “Manage connectors”, then “Custom MCP server”. Paste, choose “MCP OAuth”, and press “Connect”.',
      };
    case 'copilot':
      return {
        button: 'Copy the line',
        copy: copilotLine(url),
        then: 'Paste it in your terminal. Then open Copilot CLI and sign in when it asks.',
      };
    case 'mistral':
      return {
        button: 'Copy the address',
        copy: url,
        then: 'In Mistral open Connectors, press “Add Connector”, then “Custom MCP Connector”. Name it RankTape, paste, and sign in.',
      };
    case 'opencode':
      return {
        button: 'Copy the line',
        copy: opencodeLine(url),
        then: 'Paste it in your terminal. Then type `/mcps` in OpenCode, choose RankTape, and sign in.',
      };
    case 'zed':
      return {
        button: 'Copy the address',
        copy: url,
        then: 'In Zed open Settings, AI, MCP Servers. Press “Add Server”, then “Add Remote Server”. Paste, and sign in.',
      };
    case 'kiro':
      return {
        button: 'Copy these lines',
        copy: byHand('kiro', url).text,
        then: 'Paste them in `~/.kiro/settings/mcp.json`, and sign in when Kiro asks.',
      };
    case 'cline':
      return {
        button: 'Copy the address',
        copy: url,
        then: 'In Cline open MCP Servers, then “Remote Servers”. Name it RankTape, paste, choose “Streamable HTTP”, and sign in.',
      };
    default:
      return {
        button: 'Copy the address',
        copy: url,
        then: 'Add it in your AI app as a connector (MCP). Then sign in.',
      };
  }
}

export function startWay(app: AiApp, ask: string): Way {
  const q = encodeURIComponent(ask);
  switch (app) {
    case 'claude':
      return {
        button: 'Open Claude',
        page: `https://claude.ai/new?q=${q}`,
        copy: ask,
        then: 'Claude opens with the request typed in. Press Enter. If the box is empty, paste.',
      };
    case 'chatgpt':
      return {
        button: 'Open ChatGPT',
        page: `https://chatgpt.com/?q=${q}`,
        copy: ask,
        then: 'ChatGPT opens with the request typed in. Press Enter. If the box is empty, paste.',
      };
    case 'code':
      return {
        button: 'Open Claude Code',
        href: `claude-cli://open?q=${q}`,
        copy: ask,
        then: 'A terminal opens with the request typed in. Press Enter. If nothing opens, paste it in Claude Code.',
      };
    case 'cursor':
      return {
        button: 'Open Grok Build',
        href: `cursor://anysphere.cursor-deeplink/prompt?text=${q}`,
        copy: ask,
        then: 'Grok Build opens with the request typed in. Confirm it. If nothing opens, paste it there.',
      };
    case 'vscode':
      return { button: 'Copy the request', copy: ask, then: 'Paste it in your AI chat in VS Code.' };
    default:
      return { button: 'Copy the request', copy: ask, then: 'Paste it to your AI.' };
  }
}

/**
 * Which app a connected AI is, from the name it gave when it signed in. A key from a computer is some AI in a
 * terminal.
 */
export function appOf(agent: { name: string; via: 'mcp' | 'cli' } | null): AiApp | null {
  if (!agent) return null;
  const app = aiOfApp(agent.name);
  return app === 'claude' && agent.via === 'cli' ? 'code' : app;
}
