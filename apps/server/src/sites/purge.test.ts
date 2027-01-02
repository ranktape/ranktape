import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSite, db } from '../db/app';
import { ch, changes } from '../db/clickhouse';
import { startDb } from '../db/start';
import { userKey } from '@ranktape/shared/src/identity';
import { identify } from '../ingest/identity';
import { HOUSE_TABLES, PERSON_TABLES, purgePerson, SITE_TABLES } from './purge';

/**
 * "Delete the website" means all of it. Every table that says which site a row belongs to is emptied for that
 * site, in both databases, or stands here with the reason it may stay.
 */
const HOUSE_STAYS: Record<string, string> = {};
const APP_STAYS: Record<string, string> = {
  api_keys: 'ended in the same step (revoked_at); the row stays so the owner sees which AI had a key, and until when',
  proxy_domains: 'removeDomain takes it out, after telling Cloudflare to stop serving it',
  spend: 'what we paid a supplier, on which day: our own bill, with nothing of the site or its visitors in it',
};

const made = [
  ...readFileSync(join(import.meta.dir, '../db/clickhouse.ts'), 'utf8').matchAll(
    /CREATE TABLE IF NOT EXISTS \$\{DB\}\.(\w+) \(([\s\S]*?)\n  \) ENGINE/g,
  ),
].map((m) => ({
  name: m[1]!,
  own: /^\s*site_id\b/m.test(m[2]!),
  person: /^\s*visitor_id\b/m.test(m[2]!),
}));
const names = (tables: string[]) => new Set(tables.map((t) => t.split('.').at(-1)!));

beforeAll(() => startDb());

describe('a deleted website leaves nothing behind', () => {
  test('ClickHouse: every table with a site_id is emptied', () => {
    expect(made.length).toBeGreaterThan(10);
    const emptied = names(HOUSE_TABLES);
    expect(made.filter((t) => t.own && !emptied.has(t.name) && !HOUSE_STAYS[t.name]).map((t) => t.name)).toEqual([]);
  });

  test('Postgres: every table with a site_id is emptied', async () => {
    const made = await db.all<{ t: string }>(
      "SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables b ON b.table_name = c.table_name AND b.table_schema = c.table_schema WHERE c.table_schema = current_schema() AND c.column_name = 'site_id' AND b.table_type = 'BASE TABLE' ORDER BY 1",
    );
    expect(made.length).toBeGreaterThan(30);
    expect(made.map((r) => r.t).filter((t) => !SITE_TABLES.includes(t) && !APP_STAYS[t])).toEqual([]);
  });
});

describe('a person who asks to be forgotten leaves nothing behind', () => {
  test('ClickHouse: every table whose rows name a visitor is emptied of them', () => {
    expect(made.filter((t) => t.person).length).toBeGreaterThan(4);
    expect(made.filter((t) => t.person && !names(PERSON_TABLES).has(t.name)).map((t) => t.name)).toEqual([]);
  });

  test('every id they ever had goes, however many days they came, and so does what ties the ids to them', async () => {
    const site = await createSite({ domain: 'forgotten.example' });
    const key = await userKey('ana-7');
    // Without cookies a person has a new id every day: seventy days, seventy ids.
    const ids = Array.from({ length: 70 }, (_, i) => `day-${String(i).padStart(2, '0')}`);
    for (const id of ids) await identify(site.id, id, { key, email: null, roles: [], box: null });
    await identify(site.id, 'somebody-else', { key: await userKey('ben-1'), email: null, roles: [], box: null });
    // One id is only known from a page they opened while signed in.
    const read = spyOn(ch, 'query').mockImplementation((async () => ({
      json: async () => [{ id: 'day-00' }, { id: 'only-in-events' }],
    })) as never);
    const asked: Array<{ table: string; ids: unknown; users: unknown }> = [];
    const run = spyOn(changes, 'run').mockImplementation(
      async (sql, params) =>
        void asked.push({ table: /FROM \S+\.(\w+)/.exec(sql)![1]!, ids: params.ids, users: params.users }),
    );
    try {
      expect(await purgePerson(site.id, `user:${key}`)).toBe(71);
    } finally {
      run.mockRestore();
      read.mockRestore();
    }
    for (const t of [...names(PERSON_TABLES), 'set_aside'])
      expect([t, [...((asked.find((a) => a.table === t)?.ids as string[] | undefined) ?? [])].sort()]).toEqual([
        t,
        [...ids, 'only-in-events'],
      ]);
    // Pages opened while signed in carry their fingerprint too.
    expect(asked.some((a) => a.table === 'events' && (a.users as string[]).includes(key))).toBe(true);
    expect(
      (await db.all<{ visitor_id: string }>('SELECT visitor_id FROM identities WHERE site_id = ?', site.id)).map(
        (r) => r.visitor_id,
      ),
    ).toEqual(['somebody-else']);
    expect(await db.all('SELECT user_id FROM profiles WHERE site_id = ? AND user_id = ?', site.id, key)).toEqual([]);
  });
});
