import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAIMS, claimOf, counts } from '@ranktape/engine/rulebook';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rt-audit-'));

const { ISSUES, inTodaysWords } = await import('./audit');

const MYTHS: Record<string, RegExp> = {
  'd-word-count': /under \d{3,} words|at least \d+ words|thin pages?|word count/i,
  'd-keyword-density': /keyword density|repeat (the|your) (main )?keyword/i,
  'd-keyword-domain': /keywords? in (the|your) (domain|address|url)/i,
  'd-meta-keywords': /meta keywords|keywords meta/i,
  'd-eeat-factor': /e-?e-?a-?t/i,
  'd-heading-order': /headings? (are )?(out of|in the wrong) order/i,
  'd-duplicate-penalty': /penal(ty|ise|ize)/i,
  'd-lang-for-google': /so (google|search engines) knows? (the|your|its) language/i,
  'd-robots-hides': /robots\.txt (hides|keeps)/i,
  'd-faq-rich': /faqs?\b/i,
  'd-howto-rich': /howto schema/i,
  'd-llms-for-google': /llms\.txt/i,
  'd-fid': /first input delay|\bFID\b/,
  'd-fresh-churn': /look fresh/i,
  'd-schema-for-ai': /(schema|structured data|json-ld)[^.]{0,60}\b(AI|ChatGPT)\b/i,
  'd-faq-for-ai': /faqs?\b[^.]{0,60}\b(AI|ChatGPT)\b/i,
  'd-chunks-for-ai': /\bchunks?\b/i,
  'd-google-bans-ai': /Google (bans|punishes|hates) AI/i,
  'd-tool-knows-google': /Google's (own|secret|internal) score/i,
  'd-domain-score': /domain (authority|rating)|\b(DA|DR)\b/,
};

describe('Site check tips', () => {
  test('never repeat what our own rulebook calls false', () => {
    // A new false claim needs its own line above, or this check would not know it.
    expect(Object.keys(MYTHS).sort()).toEqual(
      CLAIMS.filter((c) => c.grade === 'D')
        .map((c) => c.id)
        .sort(),
    );
    const caught = Object.entries(ISSUES).flatMap(([type, i]) =>
      Object.entries(MYTHS)
        .filter(([, re]) => re.test(`${i.title} ${i.fix}`))
        .map(([id]) => `${type}: ${id}`),
    );
    expect(caught).toEqual([]);
    // Small sites need not think about crawl budget (g-crawl-budget-small), so no tip is sold on it.
    expect(Object.values(ISSUES).filter((i) => /crawl budget/i.test(i.fix))).toEqual([]);
    // Google: no limit on the length of a title or a description, so no tip gives one as a rule.
    expect(Object.values(ISSUES).filter((i) => /\d+\s*-\s*\d+ characters|under about \d+/i.test(i.fix))).toEqual([]);
  });

  test('stand on a claim that exists, is true and is still fresh', () => {
    const wrong = Object.entries(ISSUES).flatMap(([type, i]) => {
      const c = i.rule ? claimOf(i.rule) : null;
      return i.rule && (!c || c.grade === 'D' || !counts(c)) ? [`${type}: ${i.rule}`] : [];
    });
    expect(wrong).toEqual([]);
  });

  test('a check made before a tip was corrected reads in the corrected words, without the kinds we dropped', () => {
    const page = { url: 'https://acme.com/', pageviews: 3, revenue: 0 };
    const old = {
      score: 90,
      pages: 2,
      errors: 1,
      warnings: 0,
      notices: 5,
      sitemapUrls: 2,
      limited: false,
      issues: [
        {
          type: 'missing_title',
          severity: 'error' as const,
          title: 'Old title',
          fix: 'main keyword first',
          count: 1,
          priority: 10,
          pages: [page],
        },
        {
          type: 'thin',
          severity: 'notice' as const,
          title: 'Very little text (under 200 words)',
          fix: 'Thin pages rarely rank.',
          count: 2,
          priority: 2,
          pages: [page],
        },
        {
          type: 'orphan',
          severity: 'notice' as const,
          title: 'No internal links point here',
          fix: 'rarely rank',
          count: 3,
          priority: 3,
          pages: [page],
        },
      ],
    };
    const now = inTodaysWords(old);
    expect(now.issues!.map((i) => i.type)).toEqual(['missing_title', 'orphan']);
    expect(now.issues![0]).toMatchObject({
      fix: ISSUES.missing_title!.fix,
      rule: 'g-title-every-page',
      count: 1,
      pages: [page],
    });
    expect(now).toMatchObject({ score: 90, errors: 1, warnings: 0, notices: 3 });
    expect(inTodaysWords({})).toEqual({});
  });
});
