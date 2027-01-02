import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { createSite, type Site } from '../db/app';
import { createTeam, createUser, type User } from '../auth/accounts';
import { deleteAccount } from '../auth/erase';
import { sentForTests } from '../lib/email';
import { createAlert, listAlerts, offerDailyPdf, runAlerts, testAlert } from '../alerts/alerts';
import * as daily from './daily';
import { niceTop, nothingToSay, renderDailyPdf, story, tiles } from './daily';
import { sampleDay } from './sample';
import { stopwatch } from '../../../../packages/engine/src/broken.testing';

/**
 * The daily PDF: yesterday on one A4 page, by email, for paying customers. Its words only call a change a
 * change when it beats chance (the dashboard's own rules), the page survives any data, and only paying
 * workspaces get it.
 */

const pdfText = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const pages = (b: Uint8Array) => (pdfText(b).match(/\/Type \/Page\b/g) ?? []).length;

describe('the words', () => {
  test('a real rise is called a rise, a wobble is not', () => {
    const d = sampleDay();
    expect(story(d)).toBe('1,295 people visited yesterday, 17% more than the day before. 9 people bought, for $544.');
    const small = sampleDay({
      now: { ...d.now, visitors: 23, customers: 0, revenue: 0 },
      before: { ...d.before, visitors: 19 },
    });
    // 23 against 19 is well inside chance: no "21% more" on a site that small.
    expect(story(small)).toBe('23 people visited yesterday, about as many as the day before. AI assistants sent 143.');
    expect(story(sampleDay({ now: { ...d.now, visitors: 0, revenue: 0 } }))).toBe('Nobody visited yesterday.');
    expect(
      story(
        sampleDay({
          now: { ...d.now, visitors: 1, customers: 0, revenue: 0 },
          before: { ...d.before, visitors: 0 },
          ai: { visitors: 0, before: 0, engines: [] },
        }),
      ),
    ).toBe('1 person visited yesterday.');
  });

  test('money boxes for a site that sells, reading boxes for one that does not', () => {
    expect(tiles(sampleDay()).map((t) => t.label)).toEqual(['Visitors', 'Revenue', 'Sales', 'Bought']);
    const reads = sampleDay({
      days: sampleDay().days.map((x) => ({ ...x, revenue: 0 })),
      now: { ...sampleDay().now, revenue: 0 },
      before: { ...sampleDay().before, revenue: 0 },
    });
    expect(tiles(reads).map((t) => t.label)).toEqual(['Visitors', 'Pages opened', 'Pages a visitor', 'Time on site']);
  });

  test('arrows only for a change bigger than chance', () => {
    const [visitors, revenue, sales] = tiles(sampleDay());
    expect(visitors).toMatchObject({ move: 'up', change: '17%' });
    // $544 on 11 sales against $310 on 6: money that thin wobbles that much by itself.
    expect(revenue!.move).toBe('same');
    expect(sales!.move).toBe('same');
  });

  test('chart lines land on round numbers with a whole middle', () => {
    expect(niceTop(2450)).toBe(3000);
    expect(niceTop(22)).toBe(30);
    expect(niceTop(7)).toBe(8);
    expect(niceTop(0)).toBe(4);
    for (const n of [1, 3, 9, 11, 47, 101, 999, 12345, 987654]) {
      const t = niceTop(n);
      expect(t).toBeGreaterThanOrEqual(n);
      expect(Number.isInteger(t / 2)).toBe(true);
    }
  });

  test('a month with nothing in it is not sent', () => {
    const none = sampleDay({
      days: sampleDay().days.map((x) => ({ ...x, visitors: 0, revenue: 0 })),
      now: { ...sampleDay().now, visitors: 0, revenue: 0 },
    });
    expect(nothingToSay(none)).toBe(true);
    expect(nothingToSay(sampleDay())).toBe(false);
  });
});

describe('the page', () => {
  test('one A4 page, the fonts inside, quickly', async () => {
    const took = stopwatch();
    const pdf = await renderDailyPdf(sampleDay());
    expect(took()).toBeLessThan(1500);
    const s = pdfText(pdf);
    expect(s.startsWith('%PDF-')).toBe(true);
    expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pages(pdf)).toBe(1);
    expect(s).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(s).toMatch(/\/FontName \/[A-Z]{6}\+Inter-SemiBold/);
    expect(pdf.length).toBeLessThan(150_000);
    // "Open your dashboard" is a real link.
    expect(s).toContain('/URI (https://app.ranktape.com/?site=clipfen.com&view=overview)');
  });

  test('worst-case data still makes one clean page', async () => {
    const long = 'x'.repeat(300);
    const d = sampleDay({
      domain: `a-very-long-subdomain-name.${'example'.repeat(8)}.com`,
      currency: 'JPY',
      now: { ...sampleDay().now, visitors: 12_345_678, pageviews: 98_765_432, revenue: -420, orders: 0, customers: 0 },
      sources: [
        { name: `${long}.com`, visitors: 9_999_999, revenue: 123_456_789 },
        { name: '微信 WeChat', visitors: 3, revenue: 0 },
        { name: '', visitors: 1, revenue: 0 },
      ],
      pages: [
        { name: `/${long}`, visitors: 5 },
        { name: '/ページ/料金', visitors: 2 },
      ],
      ai: { visitors: 3, before: 0, engines: [{ name: long, visitors: 3 }] },
      insight: { title: long, text: `${long} ${long} ${long}` },
      days: Array.from({ length: 30 }, (_, i) => ({
        day: `2026-11-${String(i + 1).padStart(2, '0')}`,
        visitors: i % 2 ? 0 : 12_345_678,
        revenue: i === 29 ? -420 : 0,
      })),
    });
    const pdf = await renderDailyPdf(d);
    expect(pages(pdf)).toBe(1);
    // A single day of data, and none at all, draw without dividing by zero.
    expect(pages(await renderDailyPdf(sampleDay({ days: [{ day: '2026-12-20', visitors: 4, revenue: 0 }] })))).toBe(1);
    expect(pages(await renderDailyPdf(sampleDay({ days: [], sources: [], pages: [], insight: null })))).toBe(1);
  });
});

// who gets it

const stamp = Date.now().toString(36);
const people: User[] = [];

async function workspace(tag: string): Promise<{ user: User; site: Site; teamId: string }> {
  const user = await createUser({ email: `pdf-${tag}-${stamp}@example.com`, password: 'a long test password' });
  people.push(user);
  const team = await createTeam('PDF test', user.id);
  const site = await createSite({ domain: `pdf-${tag}-${stamp}.example.com`, teamId: team.id });
  return { user, site, teamId: team.id };
}

afterAll(async () => {
  for (const u of people) {
    await deleteAccount(u);
  }
});

describe('who gets it', () => {
  test('switched on once for each site, to whoever gets the report', async () => {
    const { user, site, teamId } = await workspace('first');
    await createAlert(
      site,
      { kind: 'report', config: { cadence: 'weekly' }, channels: [{ type: 'email', to: [user.email] }] },
      user.id,
    );
    expect(await offerDailyPdf(teamId)).toBe(1);
    expect(await offerDailyPdf(teamId)).toBe(0);
    const pdf = (await listAlerts(site.id)).filter((a) => a.kind === 'pdf_report');
    expect(pdf).toHaveLength(1);
    expect(pdf[0]).toMatchObject({
      name: 'Daily PDF',
      config: { hour: 8 },
      channels: [{ type: 'email', to: [user.email] }],
      enabled: true,
    });
  });

  test('the morning check: after the hour, once a day, with the PDF attached', async () => {
    const { user, site } = await workspace('morning');
    const { alert } = await createAlert(
      site,
      { kind: 'pdf_report', config: { hour: 0 }, channels: [{ type: 'email', to: [user.email] }] },
      user.id,
    );
    // Unit tests have no visits database: the numbers come from the sample.
    const gather = spyOn(daily, 'gatherDaily').mockImplementation(async () => sampleDay({ domain: site.domain }));
    try {
      const only = (a: { id: string }) => a.id === alert.id;
      const before = sentForTests.length;
      expect(await runAlerts(Date.now(), only)).toBe(1);
      const mail = sentForTests.at(-1)!;
      expect(sentForTests.length).toBe(before + 1);
      expect(mail.to).toEqual([user.email]);
      expect(mail.subject).toBe(`Yesterday, on one page · ${site.domain}`);
      expect(mail.text).toContain('The page is attached as a PDF.');
      expect(mail.attachments).toHaveLength(1);
      expect(mail.attachments![0]!.filename).toMatch(
        new RegExp(`^${site.domain.replace(/\./g, '\\.')} \\d{4}-\\d{2}-\\d{2}\\.pdf$`),
      );
      expect(pdfText(mail.attachments![0]!.content).startsWith('%PDF-')).toBe(true);
      // Once a day.
      expect(await runAlerts(Date.now(), only)).toBe(0);
      // "Send a test" sends the real page, not a placeholder line.
      await testAlert(site, alert);
      expect(sentForTests.at(-1)!.subject).toBe(`Test: Yesterday, on one page · ${site.domain}`);
      expect(pdfText(sentForTests.at(-1)!.attachments![0]!.content).startsWith('%PDF-')).toBe(true);
    } finally {
      gather.mockRestore();
    }
  });
});
