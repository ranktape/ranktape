import { describe, expect, test } from 'bun:test';
import { readFor } from './releases';
import {
  blindSentence,
  ENGINES,
  marksFor,
  pagesSeen,
  seenSentence,
  type EngineId,
  type Mark,
  type ReadRow,
} from './seen';

const DAY = 86_400_000;
const LIVE = Date.parse('2026-12-01T10:00:00Z');
const ALL = new Set<EngineId>(['chatgpt', 'claude', 'perplexity', 'google']);
const row = (bot: string, first: number, reads = 1, lastBefore = 0, p = '/pricing', s = LIVE): ReadRow => ({
  p,
  s: String(s),
  bot,
  first_at: String(first),
  reads: String(reads),
  last_before: String(lastBefore),
});
const byEngine = (marks: Mark[]) => Object.fromEntries(marks.map((m) => [m.engine, m]));

describe('the Seen-It Clock', () => {
  test('each engine is seen from its first read after the release, in whole days, by its crawler or a live fetch', () => {
    const m = byEngine(
      marksFor(
        { page: '/pricing', since: LIVE },
        [
          row('OAI-SearchBot', LIVE + 2 * DAY + 3_600_000, 2),
          // ChatGPT opened it live for someone before its crawler came: that is when ChatGPT first saw it.
          row('ChatGPT-User', LIVE + DAY + 60_000, 1),
          row('Googlebot', LIVE + 3_600_000, 5),
          // Perplexity read it only before the release: not yet.
          row('PerplexityBot', 0, 0, LIVE - 10 * DAY),
        ],
        ALL,
      ),
    );
    expect([m.chatgpt!.state, m.chatgpt!.days_after, m.chatgpt!.by, m.chatgpt!.reads, m.chatgpt!.label]).toEqual([
      'seen',
      1,
      'live',
      3,
      'Seen 1 day after',
    ]);
    expect([m.google!.state, m.google!.days_after, m.google!.label]).toEqual(['seen', 0, 'Seen within a day']);
    expect([m.perplexity!.state, m.perplexity!.at, m.perplexity!.last_before, m.perplexity!.label]).toEqual([
      'not_yet',
      null,
      LIVE - 10 * DAY,
      'Not yet',
    ]);
    expect([m.claude!.state, m.claude!.label]).toEqual(['not_yet', 'Not yet']);
  });

  test('an engine RankTape can\'t see on the site is "can\'t see", never "not yet"', () => {
    const m = byEngine(marksFor({ page: '/pricing', since: LIVE }, [], new Set<EngineId>(['google'])));
    expect([m.chatgpt!.state, m.chatgpt!.label, m.google!.state]).toEqual(['unknown', "Can't see", 'not_yet']);
    // A read of this very page before the release shows RankTape does see that engine here.
    expect(
      marksFor({ page: '/pricing', since: LIVE }, [row('Claude-SearchBot', 0, 0, LIVE - DAY)], new Set())[1]!.state,
    ).toBe('not_yet');
  });

  test('a page changed twice: each release gets the first read after it, not after the other', () => {
    const later = LIVE + 5 * DAY;
    const rows = [
      row('OAI-SearchBot', LIVE + 2 * DAY, 2, 0, '/pricing', LIVE),
      row('OAI-SearchBot', 0, 0, LIVE + 2 * DAY, '/pricing', later),
    ];
    const [first, second] = pagesSeen(
      [
        { page: '/pricing', since: LIVE },
        { page: '/pricing', since: later },
      ],
      rows,
      ALL,
      later + DAY,
    );
    expect(first!.marks[0]!.state).toBe('seen');
    expect(second!.marks[0]!.state).toBe('not_yet');
  });

  test('the sentence: who has not read it, why that is normal, and the usual waits from the study', () => {
    const now = LIVE + 3 * DAY;
    const marks = (seen: EngineId[], unknown: EngineId[] = []) =>
      marksFor(
        { page: '/pricing', since: LIVE },
        seen.map((e) => row(ENGINES.find((x) => x.id === e)!.bots[0]!, LIVE + DAY)),
        new Set([...ALL].filter((e) => !unknown.includes(e))),
      );
    expect(seenSentence('/pricing', LIVE, marks(['claude', 'perplexity', 'google']), now)).toBe(
      "ChatGPT hasn't read the new /pricing yet, so its answers can't reflect it. That's normal: ChatGPT re-reads half of pages within 28 days.",
    );
    expect(seenSentence('/pricing', LIVE, marks(['google']), now)).toBe(
      "ChatGPT, Claude and Perplexity haven't read the new /pricing yet, so their answers can't reflect it. That's normal: ChatGPT re-reads half of pages within 28 days and Perplexity takes more than 90 days to re-read half of pages.",
    );
    expect(seenSentence('/pricing', LIVE, marks(['chatgpt', 'perplexity']), now)).toBe(
      "Claude and Google haven't read the new /pricing yet, so their answers and results can't reflect it. That's normal: Google re-reads half of pages within 13 days.",
    );
    expect(seenSentence('/pricing', LIVE, marks(['chatgpt', 'claude', 'perplexity', 'google']), now)).toBe(
      'ChatGPT, Claude, Perplexity and Google have read the new /pricing.',
    );
    // Engines it can't see are said once for the release, not on every page.
    const blindToo = marks(['chatgpt', 'google'], ['claude', 'perplexity']);
    expect(seenSentence('/pricing', LIVE, blindToo, now)).toBe('ChatGPT and Google have read the new /pricing.');
    expect(blindSentence([{ marks: blindToo }, { marks: marks(['chatgpt'], ['google']) }])).toBe(
      "RankTape can't see Claude, Perplexity and Google reading this site yet: turn on AI reads from your server (AI, AI crawls).",
    );
    expect(blindSentence([{ marks: marks(['chatgpt']) }])).toBe('');
  });

  test('past the usual wait, "not yet" stops being called normal and says what to check', () => {
    const marks = marksFor(
      { page: '/pricing', since: LIVE },
      [row('Claude-SearchBot', LIVE + DAY), row('PerplexityBot', LIVE + DAY), row('Googlebot', LIVE + DAY)],
      ALL,
    );
    expect(seenSentence('/pricing', LIVE, marks, LIVE + 40 * DAY)).toBe(
      "ChatGPT hasn't read the new /pricing yet, so its answers can't reflect it. It's been 40 days, longer than the 28 in which ChatGPT re-reads half of pages: check that robots.txt lets it in.",
    );
    // Perplexity's usual wait is "more than 90 days", so 120 days is still not late for it.
    const slow = marksFor(
      { page: '/pricing', since: LIVE },
      [row('OAI-SearchBot', LIVE + DAY), row('Claude-SearchBot', LIVE + DAY), row('Googlebot', LIVE + DAY)],
      ALL,
    );
    expect(seenSentence('/pricing', LIVE, slow, LIVE + 120 * DAY)).toContain(
      "That's normal: Perplexity takes more than 90 days",
    );
  });

  test('what a prediction about AI answers or Google is told: the first read by those engines, or nothing if unseen', () => {
    const marks = marksFor(
      { page: '/pricing', since: LIVE },
      [row('PerplexityBot', LIVE + 4 * DAY), row('Claude-User', LIVE + 2 * DAY)],
      new Set<EngineId>(['chatgpt', 'claude', 'perplexity']),
    );
    expect(readFor('ai', marks)).toEqual({ at: LIVE + 2 * DAY });
    expect(readFor('google', marks)).toBeNull();
    expect(readFor('page_visits', marks)).toBeNull();
    expect(readFor('ai', marksFor({ page: '/pricing', since: LIVE }, [], ALL))).toEqual({ at: null });
    expect(readFor('ai', marksFor({ page: '/pricing', since: LIVE }, [], new Set()))).toBeNull();
  });
});
