import { Hono, type Context } from 'hono';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiCatalog, CARD_TYPE, CATALOG_TYPE, serverCard, skillHead, skillsIndex } from '@ranktape/shared/src/mcp-card';
import { config } from '../config';
import { SKILLS_FOLDER } from './skills';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
};

function give(c: Context, type: string, body: string): Response {
  const etag = `"${Bun.hash(body).toString(36)}"`;
  const headers = { ...CORS, 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', ETag: etag };
  const has = (c.req.header('if-none-match') ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  return has.includes(etag) || has.includes('*') ? c.body(null, 304, headers) : c.body(body, 200, headers);
}
const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`;

const card = json(serverCard({ app: config.appUrl, version: config.version }));
const catalog = json(aiCatalog({ app: config.appUrl }));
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

export const cardRoutes = new Hono();
cardRoutes.options('/server-card', (c) => c.body(null, 204, CORS));
cardRoutes.get('/server-card', (c) => give(c, CARD_TYPE, card));

export const aboutUsRoutes = new Hono();
aboutUsRoutes.get('/ai-catalog.json', (c) => give(c, CATALOG_TYPE, catalog));
aboutUsRoutes.get('/mcp.json', (c) => give(c, 'application/json', card));
aboutUsRoutes.get('/mcp/server-card.json', (c) => give(c, 'application/json', card));
aboutUsRoutes.get('/agent-skills/index.json', (c) =>
  files.size ? give(c, 'application/json', skills) : c.text('Not found', 404),
);
aboutUsRoutes.get('/agent-skills/:name/SKILL.md', (c) => {
  const text = files.get(c.req.param('name'));
  return text ? give(c, 'text/markdown; charset=utf-8', text) : c.text('Not found', 404);
});
aboutUsRoutes.get('/change-password', (c) => c.redirect('/?view=settings&tab=account', 302));
aboutUsRoutes.get('/security.txt', (c) => c.redirect('https://ranktape.com/.well-known/security.txt', 302));
aboutUsRoutes.all('*', (c) => c.text('Not found', 404));
