import { useEffect, useState } from 'react';
import { getJSON, send } from '../api';
import { useApp } from '../context';

export interface Agent {
  name: string;
  via: 'mcp' | 'cli';
  at: number;
}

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
