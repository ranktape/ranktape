import { aiOfApp, type AiApp } from '@ranktape/shared/src/ai-apps';
export { aiOfApp, type AiApp };

/**
 * Which AI a connection belongs to, so Settings → Connect AI can show "Connected" on the right one. A
 * signed-in AI app is known by the name it registered with and where it asked to be sent back; a key the CLI
 * made is named "computer · AI" (see agentName in the CLI's connect command).
 */

/** How the CLI names itself on a key when no AI runs it. */
export const isOurCli = (agent: string): boolean => agent === 'ranktape CLI';

/** A key the CLI made for an AI it ran inside. Keys made by hand, or by the CLI on its own, aren't an AI. */
export function aiOfKey(name: string): AiApp | null {
  const i = name.lastIndexOf(' · ');
  if (i < 0) return null;
  const agent = name.slice(i + 3).trim();
  if (!agent || isOurCli(agent)) return null;
  return aiOfApp(agent);
}
