import { useEffect, useState } from 'react';
import { getJSON, send } from '../api';
import { useApp } from '../context';

/**
 * An AI the owner connected to the site: an app signed in over MCP, or a command-line key from approving a
 * computer.
 */
export interface Agent {
  name: string;
  via: 'mcp' | 'cli';
  at: number;
}

/** What to call it on a button. */
export function agentName(a: Agent): string {
  const n = a.name;
  if (/claude/i.test(n)) return 'Claude';
  if (/chatgpt|openai/i.test(n)) return 'ChatGPT';
  if (/cursor/i.test(n)) return 'Cursor';
  if (/codex/i.test(n)) return 'Codex';
  if (/gemini/i.test(n)) return 'Gemini';
  if (/windsurf/i.test(n)) return 'Windsurf';
  if (/copilot|vs ?code/i.test(n)) return 'Copilot';
  return 'your AI';
}

// One look per site a minute, however many buttons are on the screen.
const known = new Map<string, { at: number; answer: Promise<Agent | null> }>();
function connected(base: string): Promise<Agent | null> {
  const hit = known.get(base);
  if (hit && Date.now() - hit.at < 60_000) return hit.answer;
  const answer = getJSON<{ agents?: Agent[] }>(`${base}/agents`)
    .then((r) => r.agents?.[0] ?? null)
    .catch(() => null);
  known.set(base, { at: Date.now(), answer });
  return answer;
}

/** A short line for the owner: the first sentence of the request. */
function gist(request: string): string {
  const first =
    request
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(?<=[.!?])\s/)[0] ?? request;
  return first.length > 140 ? `${first.slice(0, 137)}…` : first;
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * The AI connected to this site, if there is one. Then a job goes straight onto its list, and it does it the
 * next time the owner talks to it (our MCP tells it to look), instead of the owner copying and pasting a
 * prompt.
 */
export function useAgent() {
  const { base, canEdit, isShare, isDemo } = useApp();
  const [agent, setAgent] = useState<Agent | null>(null);
  useEffect(() => {
    if (!base || !canEdit || isShare || isDemo) return;
    let live = true;
    void connected(base).then((a) => live && setAgent(a));
    return () => {
      live = false;
    };
  }, [base, canEdit, isShare, isDemo]);
  const name = agent ? agentName(agent) : null;
  const handOver = async (request: string) => {
    if (!base || !name) return;
    const line = gist(request);
    // Copied too, quietly, for an owner who would rather paste it somewhere else.
    void navigator.clipboard?.writeText(request).catch(() => undefined);
    await send('POST', `${base}/setup/log`, {
      step: 'ask',
      status: 'start',
      text: `On ${name}'s list: ${line}`.slice(0, 1000),
      todo: { key: `ask:${hash(request)}`, who: 'ai', text: line, ai: request.slice(0, 4000) },
    });
  };
  return { agent, name, handOver };
}
