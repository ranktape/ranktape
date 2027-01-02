import { Hono, type Context } from 'hono';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiCatalog, CARD_TYPE, CATALOG_TYPE, serverCard, skillHead, skillsIndex } from '@ranktape/shared/src/mcp-card';
import { config } from '../config';
import { SKILLS_FOLDER } from './skills';

/**
 * What an AI app may read about us without signing in: who we are, where to connect, and three skills. All of
 * it is public already (the MCP registry, our plugins); nothing here knows any website or person.
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
};

/** The same few hundred bytes for everybody: kept for an hour, and an app that has them already is told so. */
function give(c: Context, type: string, body: string): Response {
  const etag = `"${Bun.hash(body).toString(36)}"`;
  const headers = { ...CORS, 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', ETag: etag };
  const has = (c.req.header('if-none-match') ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  return has.includes(etag) || has.includes('*') ? c.body(null, 304, headers) : c.body(body, 200, headers);
}
const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`;

const card = json(serverCard({ app: config.appUrl, version: config.version }));
const catalog = json(aiCatalog({ app: config.appUrl }));
/**
 * Read once. Without the files the tools still work, and the list is simply not there (skills.ts says so in
 * the log).
 */
const files = new Map<string, string>();
try {
  for (const n of readdirSync(SKILLS_FOLDER).filter((x) => !x.startsWith('.'))) {
    const text = readFileSync(join(SKILLS_FOLDER, n, 'SKILL.md'), 'utf8');
    files.set(skillHead(text).name, text);
  }
} catch (e) {
  console.error('[mcp] the public list of skills could not be made:', (e as Error).message);
}
const skills = json(skillsIndex(config.appUrl, [...files.values()]));

/** Beside the MCP address itself, where the standard wants it: /mcp/server-card. */
export const cardRoutes = new Hono();
cardRoutes.options('/server-card', (c) => c.body(null, 204, CORS));
cardRoutes.get('/server-card', (c) => give(c, CARD_TYPE, card));

export const aboutUsRoutes = new Hono();
aboutUsRoutes.get('/ai-catalog.json', (c) => give(c, CATALOG_TYPE, catalog));
// Two addresses from before the standard was settled. Some directories and checkers still look there.
aboutUsRoutes.get('/mcp.json', (c) => give(c, 'application/json', card));
aboutUsRoutes.get('/mcp/server-card.json', (c) => give(c, 'application/json', card));
aboutUsRoutes.get('/agent-skills/index.json', (c) =>
  files.size ? give(c, 'application/json', skills) : c.text('Not found', 404),
);
aboutUsRoutes.get('/agent-skills/:name/SKILL.md', (c) => {
  const text = files.get(c.req.param('name'));
  return text ? give(c, 'text/markdown; charset=utf-8', text) : c.text('Not found', 404);
});
// A password manager's "Change password" button leads here, on every website.
aboutUsRoutes.get('/change-password', (c) => c.redirect('/?view=settings&tab=account', 302));
aboutUsRoutes.get('/security.txt', (c) => c.redirect('https://ranktape.com/.well-known/security.txt', 302));
// Anything else here isn't there, and a program must be able to tell. It used to get the dashboard's page and
// a 200.
aboutUsRoutes.all('*', (c) => c.text('Not found', 404));
