import { z } from 'zod';
import { checkDraft, type DraftReport } from '@ranktape/engine';
import { resolvePeriod, type Period } from '../api/period';
import type { Site } from '../db/app';
import { pageSearches, type PageSearches } from '../gsc/gsc';
import { orElse } from '../lib/fellback';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { leftOut, toldAbout, toldOf } from './interview';
import { stem, stemsIn, wordsThatCount } from './words';

/**
 * check_writing: the open-source draft check, plus what only RankTape knows about the page: the searches that
 * already bring it clicks from Google, and whether the draft still uses their words, and what the owner said
 * about it in an interview (interview.ts). The draft's own eleven tests run the same here as on the owner's
 * computer; nothing is sent anywhere else.
 */

/**
 * The words of a search the draft never uses (plurals count as the same word). An empty list: every word is
 * there.
 */
export function wordsMissing(search: string, draft: string): string[] {
  const have = stemsIn(draft);
  return wordsThatCount(search).filter((w) => !have.has(stem(w)));
}

interface WritingSearches {
  /** the days Google's numbers cover (it shares them 2-3 days late) */
  from: string;
  to: string;
  rows: Array<{ query: string; clicks: number; impressions: number; words_missing: string[] }>;
  /** clicks from Google's AI answers to this page; Google doesn't say which searches */
  ai_clicks: number;
}

export interface WritingCheck extends DraftReport {
  /** the search the answer-first and make-the-call tests read, and where it came from */
  query: { text: string; from: 'you' | 'search_console' } | null;
  /** null: no page given, or no Search Console numbers for this site */
  searches: WritingSearches | null;
  /** what the owner said about it in an interview, and which of it the draft doesn't use */
  only_you_know: {
    owner_said: number;
    not_in_the_draft?: Array<{ question: string; owner_said: string }>;
    how?: string;
  };
  next: string;
}

export const writingReads = {
  searches: (site: Site, p: Period, path: string): Promise<PageSearches | null> => pageSearches(site, p, path, 10),
};

/** A path on this site, from a path or a full address on its own domain. */
export function pathOn(site: Site, page: string): string {
  const raw = page.trim();
  if (raw.startsWith('/')) return raw.split(/[?#]/)[0] || '/';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ToolError(`page: give a path like /pricing, or a full address on ${site.domain}.`);
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host !== site.domain.replace(/^www\./, ''))
    throw new ToolError(`page: ${host} isn't ${site.domain}. Give a page of this site.`);
  return url.pathname || '/';
}

export async function writingCheck(
  site: Site,
  input: { text: string; page?: string; query?: string; subject?: string; rivals?: string[]; before?: string },
  now = new Date(),
): Promise<WritingCheck> {
  const path = input.page ? pathOn(site, input.page) : null;
  const found = path ? await writingReads.searches(site, resolvePeriod('30d', site.timezone, now), path) : null;
  const top = found?.rows[0]?.query;
  const query = input.query?.trim()
    ? { text: input.query.trim(), from: 'you' as const }
    : top
      ? { text: top, from: 'search_console' as const }
      : null;
  const report = checkDraft({
    text: input.text,
    query: query?.text,
    subject: input.subject,
    rivals: input.rivals,
    before: input.before,
  });
  const searches: WritingSearches | null = found
    ? {
        from: found.from,
        to: found.to,
        ai_clicks: found.aiClicks,
        rows: found.rows.map((r) => ({
          query: r.query,
          clicks: r.clicks,
          impressions: r.impressions,
          words_missing: wordsMissing(r.query, input.text),
        })),
      }
    : null;
  const told = toldAbout(
    await toldOf(site.id).catch(orElse([], "[interview] the owner's answers", site.domain)),
    query?.text ?? input.subject?.trim() ?? null,
    path,
  );
  const left = leftOut(told, input.text).slice(0, 5);
  const only_you_know = told.length
    ? {
        owner_said: told.length,
        ...(left.length ? { not_in_the_draft: left.map((t) => ({ question: t.ask, owner_said: t.answer })) } : {}),
      }
    : { owner_said: 0, how: 'interview has questions about it that only the owner can answer.' };
  const dropped = searches?.rows.filter((r) => r.clicks > 0 && r.words_missing.length) ?? [];
  const failed = report.tests.filter((t) => t.verdict === 'fix').length;
  const next =
    report.verdict === 'fix'
      ? `Fix the ${failed === 1 ? 'failed test' : `${failed} failed tests`} line by line, then call check_writing again.`
      : dropped.length
        ? `Every test passes, but searches that bring this page clicks lost their words: ${dropped.map((r) => `"${r.query}" (${r.words_missing.join(', ')})`).join('; ')}. Answer them on the page, or say why not.`
        : `Ready. ${left.length ? `The owner said ${left.length === 1 ? 'one thing' : `${left.length} things`} about it that ${left.length === 1 ? "isn't" : "aren't"} in the draft (not_in_the_draft). ` : ''}Show the owner the draft and this result, then run ranktape pace before it goes live.`;
  return { ...report, query, searches, only_you_know, next };
}

addTools(({ tool, access }) => {
  tool(
    'check_writing',
    {
      title: 'Check a draft page before it goes live',
      description:
        "For a page that was written or rewritten, before it goes live. Eleven tests, each with the line and the fix: answer first, sentence rhythm, something new, paragraph openers, the swap test, cut the padding, make the call, facts with sources, honest dates, sections that stand alone, machine phrases. page (a path like /blog/x) adds the searches that brought that page clicks from Google in the last 30 days, and the words of each the draft no longer uses; the top one is read as the search when you give none. rivals: the text of the pages that rank, to find what the draft only repeats. before: the live page's text, to catch a date changed with nothing else. verdict fix means it isn't ready. Changes nothing.",
    },
    {
      ...toolArgs.siteArg,
      text: z.string().min(1).max(150_000).describe('The draft, as Markdown or HTML'),
      page: z.string().max(500).optional().describe('The page it is for, like /pricing or its full address'),
      query: z
        .string()
        .max(200)
        .optional()
        .describe('The search it should answer, like "how much does a website cost"'),
      subject: z.string().max(200).optional().describe('What it is about, for the swap test, like "Folk CRM"'),
      rivals: z
        .array(z.string().max(100_000))
        .max(5)
        .optional()
        .describe('The text of up to 5 pages that rank for the search'),
      before: z.string().max(150_000).optional().describe("The live page's text, when this rewrites it"),
    },
    async ({ site, ...input }) => {
      const { site: s } = await access(site);
      return writingCheck(s, input);
    },
  );
});
