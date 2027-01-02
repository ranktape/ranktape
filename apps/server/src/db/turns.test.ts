import { afterEach, describe, expect, test } from 'bun:test';
import { changedTable, changes, command } from './clickhouse';

const real = changes.run;
afterEach(() => {
  changes.run = real;
});

/** A database stand-in that notes how many commands it works on at once, per table. */
function watch(ms = 15) {
  const now = new Map<string, number>();
  const most = new Map<string, number>();
  const order: string[] = [];
  changes.run = async (sql: string) => {
    const t = changedTable(sql) ?? 'other';
    now.set(t, (now.get(t) ?? 0) + 1);
    most.set(t, Math.max(most.get(t) ?? 0, now.get(t)!));
    order.push(`start ${sql.slice(0, 40)}`);
    await Bun.sleep(ms);
    now.set(t, now.get(t)! - 1);
    order.push(`end ${sql.slice(0, 40)}`);
  };
  return { most, order };
}

describe('changes to saved rows take turns', () => {
  test('which commands change saved rows, and in which table', () => {
    expect(changedTable("DELETE FROM ranktape.events WHERE site_id = {site:String} AND type = 'revenue'")).toBe(
      'ranktape.events',
    );
    expect(changedTable('  delete from ranktape.recordings WHERE 1')).toBe('ranktape.recordings');
    expect(changedTable('ALTER TABLE ranktape.gsc DELETE WHERE site_id = {site:String}')).toBe('ranktape.gsc');
    expect(changedTable("ALTER TABLE ranktape.events UPDATE user_id = '' WHERE 1")).toBe('ranktape.events');
    // Adding a column or a setting changes no saved row.
    expect(
      changedTable("ALTER TABLE ranktape.events ADD COLUMN IF NOT EXISTS lang LowCardinality(String) DEFAULT ''"),
    ).toBeNull();
    expect(
      changedTable('ALTER TABLE ranktape.events MODIFY SETTING non_replicated_deduplication_window = 1000'),
    ).toBeNull();
    expect(changedTable('DROP DATABASE IF EXISTS x')).toBeNull();
  });

  test('two deletes in one table never run at the same moment (ClickHouse 26.8 can lose one)', async () => {
    const w = watch();
    await Promise.all(Array.from({ length: 6 }, (_, i) => command(`DELETE FROM ranktape.events WHERE n = ${i}`)));
    expect(w.most.get('ranktape.events')).toBe(1);
  });

  test('other tables, and commands that change nothing saved, do not wait', async () => {
    const w = watch();
    await Promise.all([
      command('DELETE FROM ranktape.events WHERE n = 1'),
      command('DELETE FROM ranktape.signals WHERE n = 1'),
      command("ALTER TABLE ranktape.events ADD COLUMN IF NOT EXISTS x String DEFAULT ''"),
    ]);
    // All three started before any ended.
    expect(w.order.slice(0, 3).every((s) => s.startsWith('start'))).toBe(true);
  });

  test('a change that fails hands the turn on, and says it failed', async () => {
    let n = 0;
    changes.run = async () => {
      if (n++ === 0) throw new Error('database away');
    };
    const [a, b] = await Promise.allSettled([
      command('DELETE FROM ranktape.events WHERE n = 1'),
      command('DELETE FROM ranktape.events WHERE n = 2'),
    ]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('fulfilled');
  });
});
