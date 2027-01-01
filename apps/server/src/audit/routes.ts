import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/app';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError } from '../lib/http';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { ISSUES, auditPages, getAudit, listAudits, startAudit } from './audit';

const MAX_PER_DAY = 10;

async function canStart(siteId: string): Promise<boolean> {
  const n =
    (
      await db.get<{ n: number }>(
        "SELECT count(*) AS n FROM audits WHERE site_id = ? AND trigger = 'manual' AND started_at > ?",
        siteId,
        Date.now() - 86_400_000,
      )
    )?.n ?? 0;
  return n < MAX_PER_DAY;
}

export const auditRoutes = new Hono<AppEnv>();

auditRoutes.get('/:site/audits', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const [audits, latest] = await Promise.all([listAudits(site.id), getAudit(site.id, 'latest')]);
  return c.json({ audits, latest, issueTypes: ISSUES });
});

auditRoutes.post('/:site/audits', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'member');
  if (!(await canStart(site.id))) throw new HttpError(429, `Up to ${MAX_PER_DAY} audits a day per site.`);
  return c.json({ id: await startAudit(site, 'manual') }, 202);
});

auditRoutes.get('/:site/audits/:id', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const a = await getAudit(site.id, c.req.param('id'));
  if (!a) throw new HttpError(404, 'Audit not found');
  return c.json(a);
});

auditRoutes.get('/:site/audits/:id/pages', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const a = await getAudit(site.id, c.req.param('id'));
  if (!a) throw new HttpError(404, 'Audit not found');
  return c.json(
    await auditPages(String(a.id), {
      issue: c.req.query('issue') || undefined,
      limit: Number(c.req.query('limit')) || 100,
      offset: Number(c.req.query('offset')) || 0,
    }),
  );
});

addTools(({ tool, access }) => {
  tool(
    'run_site_audit',
    {
      web: true,
      title: 'Run site audit',
      description:
        'Start crawling the site for SEO and technical problems (broken pages and links, titles, descriptions, headings, speed, mobile, structured data, sitemap/robots conflicts). Takes a few minutes; the results then show in the site audit.',
      write: true,
    },
    { ...toolArgs.siteArg },
    async (a) => {
      const { site } = await access(a.site, 'member');
      if (!(await canStart(site.id))) throw new ToolError(`Up to ${MAX_PER_DAY} audits a day per site.`);
      return { id: await startAudit(site, 'manual'), status: 'started', next: 'Call get_site_audit in a few minutes.' };
    },
  );

  tool(
    'get_site_audit',
    {
      title: 'Site audit results',
      description:
        'Latest site audit: health score (weighted by traffic), issues ranked by severity × traffic × revenue with the fix for each and the most valuable affected pages, new and fixed issues since the last audit. Pass issue to list every page with that issue.',
    },
    {
      ...toolArgs.siteArg,
      issue: z.string().max(40).optional().describe('Issue type, e.g. broken_links, missing_title'),
    },
    async (a) => {
      const { site } = await access(a.site);
      const audit = await getAudit(site.id, 'latest');
      if (!audit) throw new ToolError('No audit yet. Call run_site_audit first.');
      if (a.issue)
        return {
          audit: { id: audit.id, status: audit.status },
          ...(await auditPages(String(audit.id), { issue: a.issue, limit: 100 })),
        };
      const s = audit.summary;
      return {
        id: audit.id,
        status: audit.status,
        started_at: new Date(Number(audit.started_at)).toISOString(),
        pages_crawled: audit.pages_crawled,
        score: audit.score,
        errors: s.errors,
        warnings: s.warnings,
        notices: s.notices,
        newIssues: s.newIssues,
        fixedIssues: s.fixedIssues,
        limited: s.limited,
        issues: (s.issues ?? []).slice(0, 25).map((i) => ({ ...i, pages: i.pages.slice(0, 10) })),
      };
    },
  );
});
