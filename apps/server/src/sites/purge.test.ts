import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db/app';
import { startDb } from '../db/start';
import { HOUSE_TABLES, SITE_TABLES } from './purge';

const HOUSE_STAYS: Record<string, string> = {};
const APP_STAYS: Record<string, string> = {
  api_keys: 'ended in the same step (revoked_at); the row stays so the owner sees which AI had a key, and until when',
  proxy_domains: 'removeDomain takes it out, after telling Cloudflare to stop serving it',
  spend: 'what we paid a supplier, on which day: our own bill, with nothing of the site or its visitors in it',
};

beforeAll(() => startDb());

describe('a deleted website leaves nothing behind', () => {
  test('ClickHouse: every table with a site_id is emptied', () => {
    const code = readFileSync(join(import.meta.dir, '../db/clickhouse.ts'), 'utf8');
    const made = [...code.matchAll(/CREATE TABLE IF NOT EXISTS \$\{DB\}\.(\w+) \(([\s\S]*?)\n  \) ENGINE/g)].map(
      (m) => ({ name: m[1]!, own: /^\s*site_id\b/m.test(m[2]!) }),
    );
    expect(made.length).toBeGreaterThan(10);
    const emptied = new Set(HOUSE_TABLES.map((t) => t.split('.').at(-1)!));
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
