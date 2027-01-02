import { createHash } from 'node:crypto';

export const CARD_TYPE = 'application/mcp-server-card+json';
export const CATALOG_TYPE = 'application/ai-catalog+json';

export const MCP_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** The mark an AI app shows beside our name: on the card, and from the server itself. */
export const mcpIcons = (app: string) =>
  [192, 512].map((n) => ({ src: `${app}/assets/app-${n}.v2.png`, mimeType: 'image/png', sizes: [`${n}x${n}`] }));

/** Who we are and where to connect. Never the tools: an app asks the server for those once it is let in. */
export const serverCard = (o: { app: string; version: string }) => ({
  $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
  name: 'com.ranktape/ranktape',
  title: 'RankTape',
  description: 'Ask about your website: visits, sales, Google searches, AI answers, and what to fix next.',
  version: o.version,
  websiteUrl: 'https://ranktape.com/docs/ai/',
  icons: mcpIcons(o.app),
  remotes: [{ type: 'streamable-http', url: `${o.app}/mcp`, supportedProtocolVersions: [...MCP_VERSIONS] }],
});

export const aiCatalog = (o: { app: string }) => ({
  specVersion: '1.0',
  entries: [{ identifier: 'urn:air:ranktape.com:mcp:ranktape', type: CARD_TYPE, url: `${o.app}/mcp/server-card` }],
});

/** A skill's own name and what it is for, as its file says them. */
export function skillHead(text: string): { name: string; description: string } {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const of = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim() ?? '';
  return { name: of('name'), description: of('description') };
}

export const skillsIndex = (base: string, files: string[]) => ({
  $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
  skills: files.map((text) => {
    const { name, description } = skillHead(text);
    return {
      name,
      type: 'skill-md',
      description,
      url: `${base}/.well-known/agent-skills/${name}/SKILL.md`,
      digest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
    };
  }),
});
