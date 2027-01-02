import { afterAll, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createApp } from '../app';
import { createApiKey, createTeam, createUser } from '../auth/accounts';
import type { Principal } from '../auth/middleware';
import { createSite, db } from '../db/app';
import { buildServer } from './server';

// Loading the app loads every route file, and each one adds its tools.
createApp({ trackerJs: '', widgetJs: '', viewJs: '' });

const made = { users: [] as string[], teams: [] as string[], sites: [] as string[] };
afterAll(async () => {
  for (const id of made.sites) await db.run('DELETE FROM sites WHERE id = ?', id);
  for (const id of made.teams) {
    await db.run('DELETE FROM api_keys WHERE team_id = ?', id);
    await db.run('DELETE FROM memberships WHERE team_id = ?', id);
    await db.run('DELETE FROM teams WHERE id = ?', id);
  }
  for (const id of made.users) await db.run('DELETE FROM users WHERE id = ?', id);
});

type Schema = {
  type?: string | string[];
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  minLength?: number;
  pattern?: string;
  minimum?: number;
  minItems?: number;
  anyOf?: Schema[];
  default?: unknown;
};

/** The smallest answer each argument accepts, so the tool itself runs instead of the argument check. */
function sample(s: Schema | undefined): unknown {
  if (!s) return 'x';
  if (s.enum?.length) return s.enum[0];
  if (s.anyOf?.length) return sample(s.anyOf[0]);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'number' || type === 'integer') return Math.max(1, s.minimum ?? 1);
  if (type === 'boolean') return false;
  if (type === 'array') return Array.from({ length: s.minItems ?? 0 }, () => sample(s.items));
  if (type === 'object') return Object.fromEntries((s.required ?? []).map((k) => [k, sample(s.properties?.[k])]));
  // A written shape (a month): the first of these that fits it, so the tool runs and not only its argument
  // check.
  const fits = s.pattern && ['28d', '2026-11', '2026-11-01'].find((v) => new RegExp(s.pattern!).test(v));
  if (fits) return fits;
  return 'x'.repeat(Math.max(1, s.minLength ?? 1));
}

test('every AI tool refuses a site in another workspace, and no answer carries it', async () => {
  const stamp = Date.now().toString(36);
  const mine = await createUser({
    email: `mine-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  const theirs = await createUser({
    email: `theirs-${stamp}@example.com`,
    password: 'a long enough password',
    verified: true,
  });
  made.users.push(mine.id, theirs.id);
  const myTeam = await createTeam('Mine', mine.id);
  const theirTeam = await createTeam('Theirs', theirs.id);
  made.teams.push(myTeam.id, theirTeam.id);
  const own = await createSite({ domain: `own-${stamp}.example`, teamId: myTeam.id });
  const other = await createSite({ domain: `other-${stamp}.example`, teamId: theirTeam.id });
  made.sites.push(own.id, other.id);
  const key = await createApiKey(myTeam.id, 'stranger test', 'write', mine.id);
  const principal: Principal = { kind: 'key', key: key.apiKey };

  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(principal, { all: true }).connect(a);
  const client = new Client({ name: 'strangers-test', version: '1' });
  await client.connect(b);
  const tools = (await client.listTools()).tools;
  expect(tools.length).toBeGreaterThan(60);

  const leaks: string[] = [];
  const answered: string[] = [];
  for (const t of tools) {
    const schema = t.inputSchema as Schema;
    const props = schema.properties ?? {};
    const args = Object.fromEntries((schema.required ?? []).map((k) => [k, sample(props[k])])) as Record<
      string,
      unknown
    >;
    const named = 'site' in props;
    for (const ask of named ? [other.domain, other.id] : [undefined]) {
      if (ask) args.site = ask;
      let text = '';
      let refused = false;
      try {
        const r = await client.callTool({ name: t.name, arguments: args });
        text = ((r.content as Array<{ text?: string }> | undefined) ?? []).map((x) => x.text ?? '').join('\n');
        refused = Boolean(r.isError);
      } catch (e) {
        text = (e as Error).message;
        refused = true;
      }
      // The other site's name may be repeated back in a refusal ("No site ..."), never its id, and never in
      // an answer.
      if (text.includes(other.id) && ask !== other.id) leaks.push(`${t.name}: its answer has the other site's id`);
      if (named && !(refused && /No site|No access/.test(text)))
        answered.push(`${t.name} (${ask === other.id ? 'by id' : 'by name'}): ${text.slice(0, 120)}`);
      if (!named && text.includes(other.domain)) leaks.push(`${t.name}: its answer names the other site`);
    }
  }
  await client.close();
  expect(leaks).toEqual([]);
  expect(answered).toEqual([]);
}, 120_000);
