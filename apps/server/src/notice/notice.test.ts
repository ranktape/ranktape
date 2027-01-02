import { afterAll, describe, expect, test } from 'bun:test';
import { createSite, type Site } from '../db/app';
import { db } from '../db/sql';
import { dayToJudge, noticedIn, planNotice, receiptFor, saveNight } from './notice';
import type { Finding, Night } from './think';

/** A night is kept with its receipt, read back for "what we noticed", and planned once per site per day. */

const stamp = Date.now().toString(36);
const sites: Site[] = [];
afterAll(async () => {
  for (const s of sites)
    for (const t of ['notice_days', 'notice_findings', 'jobs'])
      await db.run(`DELETE FROM ${t} WHERE site_id = ?`, s.id);
});

const finding = (id: string, day: string): Finding =>
  ({
    id,
    day,
    metric: 'visits',
    level: 'likely',
    insight: { id, kind: 'warning', title: `Visits fell 41% on ${day}`, detail: 'I think this is real.', receipt: id },
    receipt: {
      facts: { kind: 'change', day } as never,
      checks: [],
      detection: null,
      diagnosis: null,
      queries: [{ sql: 'SELECT 1', params: {} }],
      verdict: { ok: true, problems: [] },
      hash: 'h',
    },
  }) as Finding;
const nightOf = (findings: Finding[]): Night => ({
  findings,
  fired: findings.length,
  rejected: 0,
  skipped: [],
  bar: 3,
  perMonth: 0.4,
});

describe('kept and read back', () => {
  test('findings inside the dates come back newest first; the receipt by its id; outside the dates nothing', async () => {
    const site = await createSite({ domain: `notice-keep-${stamp}.example.com` });
    sites.push(site);
    await saveNight(site.id, '2026-12-20', nightOf([finding('visits-down-2026-12-20', '2026-12-20')]));
    await saveNight(site.id, '2026-12-21', nightOf([finding('visits-down-2026-12-21', '2026-12-21')]));
    expect((await noticedIn(site.id, '2026-12-15', '2026-12-22')).map((i) => i.id)).toEqual([
      'visits-down-2026-12-21',
      'visits-down-2026-12-20',
    ]);
    expect(await noticedIn(site.id, '2026-12-22', '2026-12-31')).toEqual([]);
    expect((await receiptFor(site.id, 'visits-down-2026-12-21'))?.queries[0]?.sql).toBe('SELECT 1');
    expect(await receiptFor(site.id, 'nothing')).toBeNull();
    // Saving the same night again replaces it, never doubles it.
    await saveNight(site.id, '2026-12-21', nightOf([finding('visits-down-2026-12-21', '2026-12-21')]));
    expect(
      (await db.get<{ n: number }>('SELECT count(*) AS n FROM notice_findings WHERE site_id = ?', site.id))?.n,
    ).toBe(2);
  });
});

describe('planned once per site per day, after 03:00 in the site’s own time zone', () => {
  test('yesterday is judged only once it is past 03:00 there', () => {
    const now = Date.UTC(2026, 11, 22, 1, 0);
    expect(dayToJudge({ timezone: 'Europe/London' }, now)).toBeNull();
    expect(dayToJudge({ timezone: 'Asia/Kolkata' }, now)).toBe('2026-12-21');
  });

  test('sent once; not again while in line; not again once the day is kept', async () => {
    const india = await createSite({ domain: `notice-plan-in-${stamp}.example.com`, timezone: 'Asia/Kolkata' });
    const london = await createSite({ domain: `notice-plan-uk-${stamp}.example.com`, timezone: 'Europe/London' });
    sites.push(india, london);
    const now = Date.UTC(2026, 11, 22, 1, 0);
    expect(await planNotice(now, [india, london])).toBe(1);
    const job = await db.get<{ id: string; payload: string }>(
      "SELECT id, payload FROM jobs WHERE kind = 'notice' AND site_id = ?",
      india.id,
    );
    expect(job?.id).toBe(`notice:${india.id}:2026-12-21`);
    expect(JSON.parse(job!.payload)).toEqual({ day: '2026-12-21' });
    expect(await planNotice(now, [india, london])).toBe(0);
    await db.run('DELETE FROM jobs WHERE site_id = ?', india.id);
    await saveNight(india.id, '2026-12-21', nightOf([]));
    expect(await planNotice(now, [india, london])).toBe(0);
  });
});
