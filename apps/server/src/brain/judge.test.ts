import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WeekMeasure } from '@ranktape/shared';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-judge-'));
const { judge, judgeFrom, WAIT } = await import('./judge');
type Reading = import('./judge').Reading;

const run = (
  what: WeekMeasure['what'],
  was: number,
  reading: Reading | null | undefined,
  over: { of?: string; today?: string; update?: string | null } = {},
) =>
  judge({
    job: {
      title: 'A job',
      look: 'place',
      measure: { what, of: over.of ?? 'gst invoice', was, less: what !== 'clicks' && what !== 'named' },
    },
    week: '2026-W50',
    done: '2026-12-01',
    today: over.today ?? '2027-01-15',
    reading,
    update: over.update ?? null,
  });

describe('what came of a job', () => {
  test('says nothing before enough days have passed, and names the day it will look', () => {
    // Google's days are final three days later, so a place is looked at after two weeks and three days.
    expect(judgeFrom('place', '2026-12-01')).toBe('2026-12-18');
    expect(judgeFrom('presses', '2026-12-01')).toBe('2026-12-08');
    for (const what of Object.keys(WAIT) as Array<WeekMeasure['what']>) {
      const r = run(what, 10, { days: 40, now: 1, of: 500 }, { today: '2026-12-01' });
      expect([what, r.verdict, r.now]).toEqual([what, 'early', null]);
    }
    expect(run('place', 13, { days: 3, now: 2, of: 500 }, { today: '2026-12-17' }).says).toBe(
      'Too early to say. We look on 18 December.',
    );
    // The calendar says yes, but Google's own days stop earlier.
    expect(run('place', 13, { days: 9, now: 2, of: 500 }).verdict).toBe('early');
  });

  test('a place that climbed, slipped or stayed', () => {
    expect(run('place', 13, { days: 20, now: 8.2, of: 300 })).toMatchObject({
      verdict: 'better',
      says: '“gst invoice” climbed from place 13 to 8.',
      was: 13,
      now: 8.2,
      week: '2026-W50',
      done: '2026-12-01',
    });
    expect(run('place', 8, { days: 20, now: 11, of: 300 })).toMatchObject({
      verdict: 'worse',
      says: '“gst invoice” slipped from place 8 to 11.',
    });
    // One place at place 13 is Google breathing.
    expect(run('place', 13, { days: 20, now: 12, of: 300 })).toMatchObject({
      verdict: 'same',
      says: '“gst invoice” is still around place 12.',
    });
    expect(run('place', 13, { days: 20, now: 5, of: 6 })).toMatchObject({
      verdict: 'unknown',
      says: 'Too few times on Google since then to judge.',
    });
  });

  test('a page for a search Google never showed the site for: any place is a new one, and none yet is no failure for six weeks', () => {
    expect(run('place', 0, { days: 30, now: 41.6, of: 60 }, { of: 'late fee calculator' })).toMatchObject({
      verdict: 'better',
      says: "Google shows you for “late fee calculator” now, around place 42. Before, it didn't.",
    });
    expect(run('place', 0, { days: 41, now: 0, of: 0 }, { of: 'late fee calculator' })).toMatchObject({
      verdict: 'early',
      says: "Google hasn't shown you for it yet. A new page takes weeks.",
      now: null,
    });
    expect(run('place', 0, { days: 42, now: 0, of: 3 }, { of: 'late fee calculator' })).toMatchObject({
      verdict: 'same',
      says: 'Google still hardly shows you for “late fee calculator”.',
    });
    // Known before, and gone since: that is not the same thing.
    expect(run('place', 13, { days: 42, now: 0, of: 0 }).verdict).toBe('unknown');
  });

  test("Google's own update in between is said beside places and clicks, and nowhere else", () => {
    expect(run('place', 13, { days: 20, now: 8, of: 300 }, { update: 'December 2026 core update' }).says).toEndWith(
      "Google's December 2026 core update ran in between.",
    );
    expect(
      run(
        'left',
        40,
        { days: 20, now: 10, of: 200, before: { left: 80, of: 200 } },
        { update: 'December 2026 core update' },
      ).says,
    ).not.toContain('Google');
  });

  test('clicks have to move further than chance does', () => {
    expect(run('clicks', 25, { days: 30, now: 60, of: 0 }, { of: '/pricing' })).toMatchObject({
      verdict: 'better',
      says: '/pricing gets 60 clicks in 4 weeks now, up from 25.',
    });
    expect(run('clicks', 300, { days: 30, now: 210, of: 0 }, { of: '' })).toMatchObject({
      verdict: 'worse',
      says: 'Google brings 210 clicks in 4 weeks now, down from 300.',
    });
    expect(run('clicks', 25, { days: 30, now: 31, of: 0 }, { of: '/' })).toMatchObject({
      verdict: 'same',
      says: 'Your home page gets 31 clicks in 4 weeks, about the same as before (25).',
    });
    expect(run('clicks', 0, { days: 30, now: 3, of: 0 }, { of: '/a' }).verdict).toBe('same');
  });

  test('a press that did nothing: gone, fewer, the same, and too rare to tell', () => {
    expect(run('presses', 41, { days: 7, now: 0, of: 0 })).toMatchObject({
      verdict: 'better',
      says: 'Nobody has pressed it in vain since.',
    });
    expect(run('presses', 41, { days: 14, now: 4, of: 0 })).toMatchObject({
      verdict: 'better',
      says: 'Pressed in vain in 4 visits since. About 21 would be usual.',
    });
    expect(run('presses', 41, { days: 14, now: 19, of: 0 })).toMatchObject({
      verdict: 'same',
      says: 'Still pressed in vain, in 19 visits since.',
    });
    expect(run('presses', 5, { days: 7, now: 0, of: 0 }).verdict).toBe('unknown');
  });

  test('people who leave right away are compared with the four weeks before, counted the same way', () => {
    expect(run('left', 40, { days: 20, now: 20, of: 200, before: { left: 80, of: 200 } })).toMatchObject({
      verdict: 'better',
      says: '20% leave right away there now. It was 40%.',
    });
    expect(run('left', 40, { days: 20, now: 36, of: 60, before: { left: 24, of: 60 } })).toMatchObject({
      verdict: 'same',
      says: 'Still 36% leave right away there. It was 40%.',
    });
    expect(run('left', 40, { days: 20, now: 0, of: 9, before: { left: 24, of: 60 } })).toMatchObject({
      verdict: 'unknown',
      says: 'Too few visits since then to judge.',
    });
    expect(run('left', 40, { days: 20, now: 20, of: 200 }).verdict).toBe('same');
  });

  test('named by AI apps, and copies left', () => {
    expect(run('named', 21, { days: 20, now: 40, of: 30 })).toMatchObject({
      verdict: 'better',
      says: 'AI apps name you in 40% of answers now. It was 21%.',
    });
    expect(run('named', 21, { days: 20, now: 27, of: 30 }).verdict).toBe('same');
    expect(run('named', 21, { days: 20, now: 100, of: 2 }).verdict).toBe('unknown');
    expect(run('copies', 14, { days: 2, now: 0, of: 0 })).toMatchObject({ verdict: 'better', says: 'No copies left.' });
    expect(run('copies', 14, { days: 2, now: 9, of: 0 }).says).toBe('9 copies left of 14.');
    expect(run('copies', 14, { days: 2, now: 14, of: 0 })).toMatchObject({
      verdict: 'same',
      says: 'All 14 are still there.',
    });
    expect(run('shut', 1, { days: 1, now: 0, of: 1 }, { of: 'OAI-SearchBot' })).toMatchObject({
      verdict: 'better',
      says: 'They can read you now.',
    });
    expect(run('shut', 1, { days: 2, now: 1, of: 1 }, { of: 'OAI-SearchBot' })).toMatchObject({
      verdict: 'same',
      says: 'Still kept out: OAI-SearchBot.',
    });
    expect(run('shut', 1, null)).toMatchObject({ verdict: 'early', says: 'The next check of your pages will say.' });
  });

  test('a link: there with what it did, not there yet, and still not there after four weeks', () => {
    const link = (now: number, days: number, moved?: Reading['moved']) =>
      run('links', 0, { days, now, of: 1, ...(moved ? { moved } : {}) }, { of: 'gstdiary.example' });
    expect(link(1, 3, { from: 1_702_290, to: 1_522_195 })).toMatchObject({
      verdict: 'better',
      says: 'gstdiary.example links to you. It moved you from #1,702,290 to #1,522,195.',
    });
    expect(link(1, 40)).toMatchObject({ verdict: 'better', says: 'gstdiary.example links to you.' });
    expect(link(0, 12)).toMatchObject({ verdict: 'early', says: 'No link there yet. We look every day.' });
    expect(link(0, 28)).toMatchObject({ verdict: 'same', says: 'Still no link from gstdiary.example.' });
  });

  test("what couldn't be read is not a result", () => {
    expect(run('clicks', 25, undefined)).toMatchObject({
      verdict: 'unknown',
      says: "We couldn't read it just now.",
      now: null,
    });
    expect(run('copies', 14, null)).toMatchObject({ verdict: 'early', says: 'The next check of your pages will say.' });
  });
});
