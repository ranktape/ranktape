import { aiOfApp, type AiApp } from '@ranktape/shared/src/ai-apps';
export { aiOfApp, type AiApp };

export const isOurCli = (agent: string): boolean => agent === 'ranktape CLI' || agent === 'ranktape CLI';

export function aiOfKey(name: string): AiApp | null {
  const i = name.lastIndexOf(' · ');
  if (i < 0) return null;
  const agent = name.slice(i + 3).trim();
  if (!agent || isOurCli(agent)) return null;
  return aiOfApp(agent);
}
