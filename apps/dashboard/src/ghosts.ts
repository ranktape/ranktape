/** What GET /:site/ai/ghosts answers (apps/server/src/analytics/ghosts.ts). */
export interface Ghost {
  path: string;
  asked: number;
  reads: number;
  people: number;
  apps: string[];
  last: number;
  once: boolean;
  to: { path: string; how: 'page' | 'section' } | null;
}
export interface Ghosts {
  rows: Ghost[];
  caught: Array<{ path: string; since: number }>;
}

/** The whole job for the owner's AI: a redirect where there is a page, a question where there is none. */
export function jobFor(domain: string, rows: Ghost[]): string {
  const go = rows.filter((r) => r.to?.how === 'page');
  const open = rows.filter((r) => r.to?.how !== 'page');
  return [
    `AI apps open these addresses on ${domain} for people who ask about it, and they don't exist.`,
    go.length &&
      `Add a permanent redirect for each, the way this project already does redirects (next.config, vercel.json, _redirects, the server's routes, or the host's own redirect list):\n${go.map((r) => `${r.path} → ${r.to!.path}`).join('\n')}`,
    open.length &&
      `For these there is no page like it. Tell me, for each, whether to write the page or where to send people, and wait for my answer. Don't invent facts about the product:\n${open.map((r) => `${r.path} (opened ${r.asked} ${r.asked === 1 ? 'time' : 'times'})${r.to ? `, or send it to ${r.to.path}` : ''}`).join('\n')}`,
    'Check the pairs make sense before you add them, then request each address and make sure it ends on a page that answers 200. Show me what changed before you deploy.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
