import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Principal } from '../auth/middleware';
import { buildServer } from './server';

/**
 * Every tool as an AI app is told about it, asked over the same protocol an AI app uses. For the docs and the
 * tests. Load the app first (createApp): each route file adds its own tools.
 */
export async function everyTool() {
  const me = {
    kind: 'key',
    key: { id: 'listing', name: 'listing', teamId: 'listing', scopes: ['read', 'write'] },
  } as unknown as Principal;
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await buildServer(me, { all: true }).connect(ours);
  const client = new Client({ name: 'listing', version: '1' });
  await client.connect(theirs);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}
