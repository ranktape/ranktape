import { describe, expect, test } from 'bun:test';
import {
  STUCK_SQL,
  UNSURE_SQL,
  VERDICT_SQL,
  VERDICTS,
  isStuck,
  isUnsure,
  verdictOf,
  type Verdict,
  type VisitFacts,
} from './verdict';

const visit = (f: Partial<VisitFacts> = {}): VisitFacts => ({
  revenue: 0,
  events: 0,
  rc: 0,
  dc: 0,
  er: 0,
  hz: 0,
  key_pv: 0,
  intent: 0,
  pages: 1,
  sc: 0,
  ms: 0,
  duration_s: 0,
  ta: 0,
  quiet_s: 3600,
  ...f,
});

describe('what a visit was', () => {
  test('came from ChatGPT, looked for 48 s, went back to ChatGPT: in another tab, not hesitating', () => {
    const f = visit({ ms: 48_000, duration_s: 612, ta: 2, sc: 30 });
    expect(isUnsure(f)).toBe(false);
    expect(verdictOf(f)).toBe('away');
  });

  test('one pause on a button while reading for three minutes is reading', () => {
    expect(verdictOf(visit({ hz: 1, ms: 180_000, duration_s: 200, sc: 80 }))).toBe('read');
  });

  test('two pauses, or one in a visit that saw pricing, is hesitating', () => {
    expect(verdictOf(visit({ hz: 2, ms: 40_000, duration_s: 50 }))).toBe('unsure');
    expect(verdictOf(visit({ hz: 1, key_pv: 1, pages: 2, ms: 40_000, duration_s: 50 }))).toBe('unsure');
  });

  test('an error on its own is not getting stuck; a click that did nothing plus an error is', () => {
    expect(isStuck({ rc: 0, dc: 0, er: 3 })).toBe(false);
    expect(isStuck({ rc: 0, dc: 1, er: 0 })).toBe(false);
    expect(verdictOf(visit({ dc: 1, er: 1, ms: 20_000, duration_s: 30 }))).toBe('stuck');
    expect(verdictOf(visit({ rc: 1, ms: 20_000, duration_s: 30 }))).toBe('stuck');
  });

  test('money and actions come first', () => {
    expect(verdictOf(visit({ revenue: 29, rc: 2, hz: 3 }))).toBe('bought');
    expect(verdictOf(visit({ events: 1, hz: 3 }))).toBe('acted');
  });

  test('nothing measured yet is "just arrived" for three minutes, then a plain look, never "left in seconds"', () => {
    expect(verdictOf(visit({ quiet_s: 20 }))).toBe('here');
    expect(verdictOf(visit({ quiet_s: 600 }))).toBe('looked');
    expect(verdictOf(visit({ ms: 4000, duration_s: 4 }))).toBe('left');
  });

  test('pages and attention', () => {
    expect(verdictOf(visit({ pages: 4, ms: 45_000, duration_s: 60 }))).toBe('explored');
    expect(verdictOf(visit({ pages: 4, ms: 9000, duration_s: 12 }))).toBe('looked');
    expect(verdictOf(visit({ ms: 50_000, sc: 70, duration_s: 55 }))).toBe('read');
    expect(verdictOf(visit({ intent: 70, key_pv: 1, pages: 2, ms: 70_000, duration_s: 80 }))).toBe('close');
  });

  test('reading a long time with the tab open the whole while is reading, not away', () => {
    expect(verdictOf(visit({ ms: 300_000, duration_s: 320, ta: 1 }))).toBe('read');
  });

  test('the database gets the same ladder', () => {
    const all: Verdict[] = [
      'bought',
      'acted',
      'stuck',
      'unsure',
      'close',
      'explored',
      'read',
      'away',
      'here',
      'left',
      'looked',
    ];
    for (const v of all) expect(VERDICT_SQL).toContain(`'${v}'`);
    // The list the People filter and the AI tools accept is the same set of words.
    expect([...VERDICTS].sort()).toEqual([...all].sort());
    expect(VERDICT_SQL.startsWith('multiIf(')).toBe(true);
    expect(VERDICT_SQL).toContain(STUCK_SQL);
    expect(VERDICT_SQL).toContain(UNSURE_SQL);
    // Order matters: bought is checked before stuck, stuck before hesitating.
    expect(VERDICT_SQL.indexOf("'bought'")).toBeLessThan(VERDICT_SQL.indexOf("'stuck'"));
    expect(VERDICT_SQL.indexOf("'stuck'")).toBeLessThan(VERDICT_SQL.indexOf("'unsure'"));
  });
});
