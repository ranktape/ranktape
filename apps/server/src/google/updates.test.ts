import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-google-updates-'));

const { db, kvSet } = await import('../db/app');
const {
  BUNDLED,
  FEED,
  googleToday,
  googleUpdates,
  mergeUpdates,
  parseComing,
  parseIncidents,
  planGoogleUpdates,
  refreshGoogleUpdates,
  updatesBetween,
  useUpdatesFetch,
} = await import('./updates');
const { jobOf } = await import('../ops/queue');

const DAY = 86_400_000;
const RANKING = [{ title: 'Ranking', id: 'rGHU1u87FJnkP6W2GwMi' }];

const FIXTURE = [
  {
    id: 'fU879N8NogSGvAqh2dqp',
    begin: '2026-12-16T18:00:00+00:00',
    external_desc: 'January 2027 core update',
    updates: [
      {
        when: '2026-12-16T22:51:05+00:00',
        text: 'Preannounced the January 2027 core update, which focuses on … This update is scheduled to be released in January 2027.',
        status: 'SERVICE_INFORMATION',
      },
    ],
    affected_products: RANKING,
    uri: 'incidents/fU879N8NogSGvAqh2dqp',
  },
  {
    id: 'AXrqxXXdtSjj3672ux7X',
    begin: '2026-11-24T15:02:00+00:00',
    end: '2026-12-18T10:10:00+00:00',
    external_desc: 'December 2026 core update',
    updates: [
      {
        when: '2026-12-18T10:09:53+00:00',
        text: 'The rollout was complete as of December 18, 2026.',
        status: 'AVAILABLE',
      },
      {
        when: '2026-12-16T16:35:47+00:00',
        text: 'Released the December 2026 core update on December 2, 2026. This core update applies to all locations and languages …',
        status: 'SERVICE_INFORMATION',
      },
      {
        when: '2026-11-24T15:03:11+00:00',
        text: 'Preannounced the December 2026 core update, which focuses on …',
        status: 'SERVICE_INFORMATION',
      },
    ],
    affected_products: RANKING,
    uri: 'incidents/AXrqxXXdtSjj3672ux7X',
  },
  {
    id: 'WLxcJyC6jMWMfryxsKMc',
    begin: '2026-11-10T18:06:00+00:00',
    end: '2026-11-24T14:03:00+00:00',
    external_desc: 'November 2026 core update',
    updates: [
      {
        when: '2026-11-24T14:03:26+00:00',
        text: 'The rollout was complete as of November 24, 2026.',
        status: 'AVAILABLE',
      },
      {
        when: '2026-11-10T18:07:10+00:00',
        text: 'Released the November 2026 core update <https://developers.google.com/search/docs/appearance/core-updates>, which applies globally …',
        status: 'SERVICE_INFORMATION',
      },
    ],
    affected_products: RANKING,
    uri: 'incidents/WLxcJyC6jMWMfryxsKMc',
  },
  {
    id: 'TZF4pLmbzFdoBPP6o3iv',
    begin: '2026-02-25T03:55:00+00:00',
    end: '2026-02-25T04:10:00+00:00',
    external_desc: 'Serving was experiencing an issue',
    updates: [
      { when: '2026-02-25T06:33:39+00:00', text: 'Serving was experiencing an issue.', status: 'SERVICE_DISRUPTION' },
    ],
    affected_products: [{ title: 'Serving', id: 'pKUD9XkLn3TBLquSpQMD' }],
    uri: 'incidents/TZF4pLmbzFdoBPP6o3iv',
  },
  {
    // Made up from the real shape: one that is still rolling out has no end yet.
    id: 'RollingNow000000000a',
    begin: '2026-12-20T16:00:00+00:00',
    external_desc: 'A spam update still rolling out',
    updates: [
      {
        when: '2026-12-20T16:01:00+00:00',
        text: 'Released the spam update. The rollout may take a few weeks to complete.',
        status: 'SERVICE_INFORMATION',
      },
    ],
    affected_products: RANKING,
    uri: 'incidents/RollingNow000000000a',
  },
];

let answer: { status: number; text: string } | Error = { status: 200, text: JSON.stringify(FIXTURE) };
const asked: string[] = [];

beforeEach(async () => {
  await db.run("DELETE FROM kv WHERE k LIKE 'google:%'");
  await db.run('DELETE FROM jobs');
  asked.length = 0;
  answer = { status: 200, text: JSON.stringify(FIXTURE) };
  useUpdatesFetch(async (url) => {
    asked.push(url);
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterAll(() => useUpdatesFetch(null));

describe("Google's ranking updates, from its Search Status Dashboard", () => {
  test('reads the ranking updates that have begun, with the day each really started', () => {
    expect(parseIncidents(FIXTURE)).toEqual([
      {
        name: 'A spam update still rolling out',
        start: '2026-12-20',
        end: null,
        url: 'https://status.search.google.com/incidents/RollingNow000000000a',
      },
      // Preannounced on 24 Nov, released on 2 Dec: it started on the 2nd.
      {
        name: 'December 2026 core update',
        start: '2026-12-02',
        end: '2026-12-18',
        url: 'https://status.search.google.com/incidents/AXrqxXXdtSjj3672ux7X',
      },
      {
        name: 'November 2026 core update',
        start: '2026-11-10',
        end: '2026-11-24',
        url: 'https://status.search.google.com/incidents/WLxcJyC6jMWMfryxsKMc',
      },
    ]);
    // Only preannounced, and a serving problem: neither is a ranking update rolling out.
    expect(parseIncidents(FIXTURE).map((u) => u.name)).not.toContain('January 2027 core update');
    expect(parseIncidents(FIXTURE).map((u) => u.name)).not.toContain('Serving was experiencing an issue');
    expect(() => parseIncidents({ incidents: [] })).toThrow('not a list');
  });

  test('the bundled list: every ranking update of 2025 and 2026, each with its dashboard page', () => {
    expect(BUNDLED.length).toBe(14);
    for (const u of BUNDLED) {
      expect(u.url).toMatch(/^https:\/\/status\.search\.google\.com\/incidents\/[A-Za-z0-9]+$/);
      expect(u.start >= '2025-01-01' && u.start <= '2026-12-31').toBe(true);
      expect(u.end! >= u.start).toBe(true);
    }
    expect([...BUNDLED].sort((a, b) => b.start.localeCompare(a.start))).toEqual(BUNDLED);
    // The same dates the feed gives for the ones it still lists.
    for (const fresh of parseIncidents(FIXTURE)) {
      const same = BUNDLED.find((u) => u.url === fresh.url);
      if (same) expect(same).toEqual(fresh);
    }
  });

  test('before anything was read, and when the read fails, the bundled dates stand', async () => {
    expect(await googleUpdates()).toEqual(BUNDLED);
    answer = { status: 503, text: '' };
    await expect(refreshGoogleUpdates()).rejects.toThrow('answered 503');
    answer = new Error('status.search.google.com took longer than 20 seconds to answer.');
    await expect(refreshGoogleUpdates()).rejects.toThrow('longer than 20 seconds');
    answer = { status: 200, text: '[]' };
    await expect(refreshGoogleUpdates()).rejects.toThrow('listed no ranking updates');
    answer = { status: 200, text: '<html>moved</html>' };
    await expect(refreshGoogleUpdates()).rejects.toThrow();
    expect(await googleUpdates()).toEqual(BUNDLED);
    expect(asked.every((u) => u === FEED)).toBe(true);
  });

  test('a good read is kept, over the bundled list: older dates the feed no longer has stay', async () => {
    expect(await refreshGoogleUpdates()).toBe(3);
    const list = await googleUpdates();
    expect(list[0]!.name).toBe('A spam update still rolling out');
    expect(list.map((u) => u.name)).toContain('March 2025 core update');
    expect(list.filter((u) => u.name === 'December 2026 core update').length).toBe(1);
    expect(list).toEqual(mergeUpdates(parseIncidents(FIXTURE)));
    // A later failed read leaves the good one in place.
    answer = { status: 500, text: '' };
    await expect(refreshGoogleUpdates()).rejects.toThrow();
    useUpdatesFetch(async () => answer as { status: number; text: string });
    expect((await googleUpdates())[0]!.name).toBe('A spam update still rolling out');
  });

  test('read once a day through the job queue; after a failure, tried again the next day, not every hour', async () => {
    const now = Date.parse('2026-12-22T09:00:00Z');
    expect(await planGoogleUpdates(now)).toBe(true);
    expect((await jobOf(`google-updates:day:${Math.floor(now / DAY)}`))?.kind).toBe('google-updates');
    expect(await planGoogleUpdates(now + 60_000)).toBe(false);
    // The job ran and the read failed.
    await db.run('DELETE FROM jobs');
    answer = { status: 500, text: '' };
    await expect(refreshGoogleUpdates(now + 120_000)).rejects.toThrow();
    expect(await planGoogleUpdates(now + 3_600_000)).toBe(false);
    expect(await planGoogleUpdates(now + DAY + 200_000)).toBe(true);
    // A good read: nothing more until a day has passed.
    await db.run('DELETE FROM jobs');
    answer = { status: 200, text: JSON.stringify(FIXTURE) };
    await refreshGoogleUpdates(now + DAY + 300_000);
    expect(await planGoogleUpdates(now + DAY + 20 * 3_600_000)).toBe(false);
    expect(await planGoogleUpdates(now + 2 * DAY + 400_000)).toBe(true);
  });

  test('what was kept before we read what is coming is read again at once', async () => {
    const now = Date.parse('2026-12-23T09:00:00Z');
    await kvSet('google:updates', { at: now - 60_000, list: BUNDLED });
    expect(await planGoogleUpdates(now)).toBe(true);
  });

  test("what Google announced and hasn't started, in its own words", () => {
    expect(parseComing(FIXTURE)).toMatchObject([{ name: 'January 2027 core update', said: '2026-12-16' }]);
    expect(parseComing('nonsense')).toEqual([]);
    const said = (updates: Array<{ when: string; text: string }>, end: string | null = null) => [
      {
        external_desc: 'January 2027 core update',
        begin: '2026-12-16T18:00:00+00:00',
        end,
        uri: 'incidents/abc',
        affected_products: [{ id: 'rGHU1u87FJnkP6W2GwMi' }],
        updates,
      },
    ];
    const first = {
      when: '2026-12-16T22:51:05+00:00',
      text: 'Preannounced the January 2027 core update, which focuses on improving how our systems evaluate content, including freshness, especially when people ask longer, more complex questions. This core update applies to all locations.',
    };
    expect(parseComing(said([first]))[0]!.about).toBe(
      'improving how our systems evaluate content, including freshness, especially when people ask longer, more complex questions',
    );
    // Out, or over: no longer coming.
    expect(
      parseComing(said([first, { when: '2027-01-12T10:00:00+00:00', text: 'Released the January 2027 core update.' }])),
    ).toEqual([]);
    expect(parseComing(said([first], '2027-01-01T00:00:00+00:00'))).toEqual([]);
  });

  test('today, for the sign-in page: moving, quiet, or honestly unknown', async () => {
    const now = Date.parse('2026-12-23T09:00:00Z');
    expect(await googleToday(now)).toMatchObject({
      state: 'unknown',
      coming: null,
      update: { name: 'December 2026 core update' },
    });
    await refreshGoogleUpdates(now);
    expect(await googleToday(now)).toMatchObject({
      state: 'moving',
      update: { name: 'A spam update still rolling out' },
      coming: { name: 'January 2027 core update' },
    });
    answer = {
      status: 200,
      text: JSON.stringify(
        (FIXTURE as Array<{ external_desc: string }>).filter((i) => !/still rolling/.test(i.external_desc)),
      ),
    };
    await refreshGoogleUpdates(now);
    expect(await googleToday(now)).toMatchObject({ state: 'quiet', update: { end: '2026-12-18' } });
    // Not read for two days: we don't say what we don't know.
    expect(await googleToday(now + 3 * DAY)).toMatchObject({ state: 'unknown', coming: null });
  });

  test('which updates were rolling out between two days (both counted; one with no end runs on)', () => {
    const list = parseIncidents(FIXTURE);
    expect(updatesBetween(list, '2026-11-25', '2026-12-01').map((u) => u.name)).toEqual([]);
    expect(updatesBetween(list, '2026-11-24', '2026-12-01').map((u) => u.name)).toEqual(['November 2026 core update']);
    expect(updatesBetween(list, '2026-12-18', '2026-12-19').map((u) => u.name)).toEqual(['December 2026 core update']);
    expect(updatesBetween(list, '2027-01-10', '2027-01-20').map((u) => u.name)).toEqual([
      'A spam update still rolling out',
    ]);
  });
});
