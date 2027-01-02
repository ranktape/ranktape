import { Hono } from 'hono';
import { z } from 'zod';
import { CHANNEL_LABELS, type Channel } from '@ranktape/shared';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { HttpError } from '../lib/http';
import { directSplit, type DirectSplit } from '../api/direct';
import { resolvePeriod } from '../api/period';
import { countedBefore, firstVisitAt } from '../api/stats';
import { addTools, toolArgs } from '../mcp/server';
import { sourcesReport, type SourceKind } from './sources';

export const sourceRoutes = new Hono<AppEnv>();

sourceRoutes.get('/:site/sources', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  if (!c.get('principal')) throw new HttpError(403, 'Links are not part of shared dashboards.');
  const q = c.req.query();
  const p = resolvePeriod(q.period, site.timezone, new Date(), { from: q.from, to: q.to });
  const held = countedBefore(await firstVisitAt(site), p) ? { from: p.prevFrom, to: p.prevTo } : undefined;
  return c.json(await sourcesReport(site, p.from, p.to, Math.min(Math.max(Number(q.limit) || 300, 1), 500), held));
});

const HOW: Record<SourceKind, string> = {
  tracked: 'one of your tracked links',
  page: 'the exact page',
  short: "the platform's short link for one post or message",
  site: 'the website only: it hides which page',
  app: 'the Android app',
  in_app: "inside the app's own browser",
  tag: 'a tag on the link',
  click: 'an id the platform put on the link',
  direct: 'no clue: typed in, a bookmark, or an app that hides itself',
};

/** "Direct" for an AI: the same three groups the owner sees, with what each one means. */
export function directInWords(d: DirectSplit | null) {
  if (!d)
    return {
      note: 'This site is too large to split Direct in time. Use places (landing_page) to see where these visits started.',
    };
  const g = (id: DirectSplit['groups'][number]['id']) => d.groups.find((x) => x.id === id);
  const link = g('link');
  const [back, shared, typed] = [g('back')!, g('shared')!, g('typed')!];
  return {
    what: 'Direct is not a place: it is every visit that arrived with no trail (no site sent it, no link was tagged). These are the same visits, split by what is known about each. Shares are of all direct visits.',
    visits: d.total,
    came_back: {
      visits: back.visits,
      share_pct: back.share,
      meaning:
        'They had visited before. first_brought_by is where each of them came from the first time: that source earned this visit.',
      first_brought_by: [
        ...back.top.map((t) => ({ source: t.name, visits: t.visits })),
        ...(back.own ? [{ source: 'by themselves', visits: back.own }] : []),
      ].sort((a, b) => b.visits - a.visits),
      ...(back.open
        ? {
            had_it_open: {
              visits: back.open,
              meaning:
                'Of those who came back, these never left: your site was still open in a tab, and they picked it up again after a break of 30 minutes or more. Nobody arrived; do not count them as new interest.',
            },
          }
        : {}),
    },
    ...(link
      ? {
          pressed_a_link_that_hides_its_name: {
            visits: link.visits,
            share_pct: link.share,
            meaning:
              "New here, and known for a fact: the browser told the site's server that a link on another website opened the page, but that website hides its name. AI apps opened in a browser do this (Claude, ChatGPT for work and Copilot did in a test of December 2026).",
            pages: link.top.map((t) => ({ page: t.name, visits: t.visits })),
          },
        }
      : {}),
    were_sent_a_link: {
      visits: shared.visits,
      share_pct: shared.share,
      meaning:
        'New here, and landed on a page inside the site. Nobody types such an address: somebody passed them the link in a chat, an email or a document, places that never say where a click came from.',
      pages: shared.top.map((t) => ({ page: t.name, visits: t.visits })),
    },
    typed_the_address: {
      visits: typed.visits,
      share_pct: typed.share,
      meaning:
        'New here, and landed on the home page: they knew the name (word of mouth, something they saw or heard).',
    },
    ...(d.remembers
      ? {}
      : {
          caution:
            'This site forgets visitors overnight (the tag keeps no id), so someone who returns on another day is counted as new. came_back only holds same-day returns. The owner can turn on "Remember visitors for a year" in Settings, Install.',
        }),
    next: 'To give these visits a trail, the owner shares tracked links instead of the plain address (create_link).',
  };
}

addTools(({ tool, access: toolAccess }) => {
  tool(
    'get_sources',
    {
      title: 'Where visitors came from',
      description:
        'Every platform, website and exact link that sent visitors in the period, with visitors, revenue, the page they landed on and whether the place is new (its first visit ever happened in this period). Includes tracked links, tagged links, app and in-app visits. "known" tells how each row was identified. Use it to answer "which link brought people" and "what is new". For "what is Direct?" pass source: "Direct": the answer then has direct_explained (who came back and what first brought them, who was sent a link, who typed the address).',
    },
    {
      ...toolArgs.siteArg,
      ...toolArgs.periodArgs,
      source: z.string().max(120).optional().describe('Only one platform, like Reddit'),
      only_new: z.boolean().optional().describe('Only places first seen in this period'),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async (a) => {
      const { site } = await toolAccess(a.site);
      const p = toolArgs.periodOf(site, a);
      const report = await sourcesReport(site, p.from, p.to, 500);
      const wanted = a.source?.toLowerCase();
      return {
        ...toolArgs.periodInfo(p),
        total: report.total,
        ...(wanted === 'direct' ? { direct_explained: directInWords(await directSplit(site, p, {})) } : {}),
        channels: report.channels.map((c) => ({ ...c, channel: CHANNEL_LABELS[c.channel as Channel] ?? c.channel })),
        platforms: report.platforms.slice(0, 40),
        places: report.rows
          .filter((r) => (!wanted || r.source.toLowerCase() === wanted) && (!a.only_new || r.new))
          .slice(0, a.limit ?? 50)
          .map((r) => ({
            platform: r.source,
            channel: CHANNEL_LABELS[r.channel as Channel] ?? r.channel,
            place: r.tracked?.label || r.url || r.host || r.campaign || r.source,
            known: HOW[r.kind],
            campaign: r.campaign || undefined,
            landing_page: r.landing || undefined,
            visitors: r.visitors,
            revenue: r.revenue,
            new: r.new,
            first_seen: new Date(r.first_seen).toISOString(),
            last_seen: new Date(r.last_seen).toISOString(),
          })),
      };
    },
  );
});
