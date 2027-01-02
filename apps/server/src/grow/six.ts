import { FIRST_COUNT, FIRST_KINDS } from '@ranktape/shared/src/first-links';
import { z } from 'zod';
import { firstFor } from '../linkmap/first';
import { addTools, toolArgs, ToolError } from '../mcp/server';
import { limits } from '../lib/ratelimit';
import { scoreOf } from '@ranktape/engine';
import { shutOut, startWebTest, testJob } from './jobs';
import { loopState } from './loop';
import { changeResults } from './results';
import { markDeploy, releasesOf } from './routes';
import { MEASURES, PredictionError } from './predictions';
import { shipCheck } from './shipcheck';
import { weekKept } from '../brain/mine';
import { waitingOffer } from '../night/night';
import { latestTest } from './store';
import { briefWithOwner } from './interview';
import { trafficView } from './traffic';

/**
 * The six main tools: next, check, places, draft, ship and prove. An AI chooses better from a short list than
 * from 78, so these six are the front door for growing a site, and the rest stay one find_tools away. Each is
 * the plain question an owner asks, answered from what RankTape already knows, in one call.
 */

const DAY = 86_400_000;

addTools(({ tool, access }) => {
  tool(
    'next',
    {
      title: 'What to do for growth today',
      description:
        "One thing to do now, the one most worth it: a job the owner handed you first, else what was prepared overnight, else this week's job, else the first step of the growth plan, else the next move of the loop (map, check, fix, measure). With why, who does it (the AI, the owner, or both), the exact steps, and the first sign it worked.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const [v, loop, week] = await Promise.all([trafficView(s), loopState(s), weekKept(s.id)]);
      const job = week?.answer?.what !== 'done' ? (week?.job ?? null) : null;
      const weekly = job && {
        one_thing: job.title,
        id: job.id,
        why: job.why,
        who: 'both',
        how: job.how,
        ...(job.win ? { could_win: job.win } : {}),
        this_weeks_job: true,
      };
      const handed = v.plan.find((p) => p.state === 'ai') ?? null;
      const handedPlace = v.recommend.find((r) => r.state === 'ai') ?? null;
      const open = v.plan.filter((p) => p.state === 'open');
      if (handed)
        return {
          one_thing: handed.title,
          id: `plan:${handed.id}`,
          why: handed.why,
          who: handed.who,
          how: handed.prompt,
          sign: handed.sign,
          handed_by_owner: true,
        };
      if (handedPlace)
        return {
          one_thing: handedPlace.title,
          id: handedPlace.id,
          why: handedPlace.why,
          who: 'ai',
          how: handedPlace.how,
          where: handedPlace.href,
          words: handedPlace.draft,
          handed_by_owner: true,
        };
      if (weekly && week?.answer?.what === 'ai') return { ...weekly, handed_by_owner: true };
      // What the night crew prepared and guarded, while the owner hasn't answered it.
      const ready = await waitingOffer(s.id);
      if (ready)
        return {
          one_thing: ready.title,
          id: ready.id,
          why: ready.why,
          who: ready.who,
          how: ready.how,
          where: ready.page?.url ?? ready.href,
          ...(ready.words ? { words: ready.words } : {}),
          ...(ready.sign ? { sign: ready.sign } : {}),
          checked_overnight: ready.checks.map((c) => c.says),
          after: open.slice(0, 2).map((p) => p.title),
          loop: loop.at,
        };
      if (weekly) return { ...weekly, after: open.slice(0, 2).map((p) => p.title), loop: loop.at };
      const first = open[0];
      if (first)
        return {
          one_thing: first.title,
          id: `plan:${first.id}`,
          why: first.why,
          who: first.who,
          how: first.prompt,
          sign: first.sign,
          after: open.slice(1, 3).map((p) => p.title),
          loop: loop.at,
        };
      return {
        one_thing: loop.next,
        loop: loop.at,
        why: 'Nothing in the growth plan is open: the loop says what comes next.',
      };
    },
  );

  tool(
    'check',
    {
      title: 'Check the site',
      description:
        'How findable the site is now: its score out of 100, the fixes in order (each with the exact change), and checks that failed. A test older than a day starts again by itself (it takes a few minutes); until then this answers with the last one and says a new one is running. The next call reads it. Changes nothing on the site.',
      web: true,
      write: true,
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site, 'member');
      const [latest, running] = await Promise.all([latestTest(s.id), testJob(s.id)]);
      let started = false;
      if (!running && (!latest || Date.now() - latest.at > DAY) && limits.growTest.take(s.id)) {
        await startWebTest(s);
        started = true;
      }
      const test = running ?? (started ? await testJob(s.id) : null);
      if (!latest)
        return {
          score: null,
          testing: test ? test.step : 'not started',
          next: 'The first test is running. Call check again in a few minutes.',
        };
      const r = latest.report;
      const shut = await shutOut(s.id);
      return {
        tested: new Date(latest.at).toISOString(),
        // A page that never opened has no score: 0 would say "bad" about something nobody saw.
        score: scoreOf(r),
        ...(shut ? { could_not_open: { at: new Date(shut.at).toISOString(), why: shut.why } } : {}),
        sections: r.sections,
        fixes: r.fixes.slice(0, 10),
        failed: r.checks
          .filter((c) => c.status === 'fail')
          .slice(0, 20)
          .map((c) => ({ id: c.id, title: c.title, evidence: c.evidence })),
        ...(test
          ? { testing: test.step, next: 'A new test is running: call check again in a few minutes for fresh results.' }
          : {}),
      };
    },
  );

  tool(
    'places',
    {
      outside: true,
      title: 'Where to show up',
      description:
        "Places this site can be seen next, best first: listings and directories that fit it, the places that link to new websites first and which of them link here already, pages that rank or that AI answers lean on and name its rivals but not it, and threads where people ask for what it does. Each says where, why this one, how (the place's own way in), and words the owner can use to post it themselves. Page names and words are from other websites.",
    },
    { ...toolArgs.siteArg, limit: z.number().int().min(1).max(50).optional().describe('How many, 10 unless you say') },
    async ({ site, limit }) => {
      const { site: s } = await access(site);
      const [v, first] = await Promise.all([trafficView(s), firstFor(s)]);
      const open = v.recommend.filter((r) => r.state === 'open' && r.kind !== 'ask-google');
      const doors = first?.places.filter((p) => !p.there && !p.state) ?? [];
      return {
        places: open.slice(0, limit ?? 10).map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title,
          where: r.where ?? r.href,
          why: r.why,
          how: r.how,
          ...(r.rivals?.length ? { names_rivals: r.rivals } : {}),
          ...(r.draft ? { words: r.draft } : {}),
        })),
        more: Math.max(0, open.length - (limit ?? 10)),
        ai_answers_lean_on: v.ai.sources.slice(0, 10).map((x) => x.url),
        ...(first
          ? {
              first_links: {
                what: `Directories and launch sites that link to new websites, counted on ${FIRST_COUNT.launches.toLocaleString('en-US')} launches in the public link map of ${FIRST_COUNT.map}. Most new websites since July first.`,
                link_here_already: first.places.filter((p) => p.there).map((p) => p.name),
                open: doors.slice(0, limit ?? 10).map((p) => ({
                  id: `map:${p.host}`,
                  name: p.name,
                  add: p.add,
                  for: p.for === 'any' ? 'any product' : FIRST_KINDS[p.for],
                  new_websites_since_july: p.since,
                  ...(p.cost
                    ? {
                        costs:
                          p.cost === 'free' ? 'nothing, its page says' : 'a link back, which Google counts for little',
                      }
                    : {}),
                })),
                more: Math.max(0, doors.length - (limit ?? 10)),
              },
            }
          : {}),
        next: open.length
          ? 'Pick one with the owner. When it is live, call finish_growth_task with its id and the page as proof.'
          : 'Nothing open yet: start_site_research reads the web for places, then call places again.',
      };
    },
  );

  tool(
    'draft',
    {
      title: 'Brief for a page',
      description:
        "Before writing or improving a page for a search: what the top pages cover, the questions they answer, what this site's page is missing, outside sources worth citing (each opened by RankTape), and the rules to follow. Needs saved search results for that search; it says so if there are none. The owner's own AI writes the page from it.",
      web: true,
      write: true,
    },
    {
      ...toolArgs.siteArg,
      query: z.string().min(2).max(200).describe('The search the page should answer'),
      page: z.string().max(500).optional().describe("The site's page for it, if it has one"),
    },
    async ({ site, query, page }) => {
      const { site: s } = await access(site, 'member');
      if (!limits.heavy.take(`brief:${s.id}`)) throw new ToolError('One moment. Try again in a few seconds.');
      try {
        return await briefWithOwner(s, query, page);
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    },
  );

  tool(
    'ship',
    {
      title: 'Ship Check, then mark the release',
      description:
        'Before a release: send the pages it removes (paths; "/tools/*" for a section), moves (from, to, and whether a 301 redirect is in place) or rewrites, or `after`: every page the site will have. Ship Check answers go, careful or stop, with the Google views, clicks, visits from search and AI, and sales those pages brought in 28 days, and what to do. It changes nothing. With live: true and a message, for a release the owner approved that is now live, it records the release, so its results are measured from today, and says which pages broke. With live, the pages in changed (and moved) are watched until each AI has read them, and their visits are measured against the rest of the site. With live, one prediction (predict) agreed with the owner can be locked: the measure, up or down, the smallest size in percent, the page, and 7, 14 or 28 days. It can\'t be changed afterwards, and only it is graded: right, wrong or can\'t tell yet.',
      write: true,
    },
    {
      ...toolArgs.siteArg,
      removed: z.array(z.string().max(500)).max(2000).optional().describe('Pages the release deletes'),
      moved: z
        .array(z.object({ from: z.string().max(500), to: z.string().max(500), redirect: z.boolean().optional() }))
        .max(2000)
        .optional()
        .describe('Pages that move'),
      changed: z.array(z.string().max(500)).max(2000).optional().describe('Pages rewritten a lot'),
      after: z
        .array(z.string().max(500))
        .max(20000)
        .optional()
        .describe('Every page the site will have after the release'),
      live: z.boolean().optional().describe('true once the release is live: records it'),
      message: z.string().max(300).optional().describe('With live: what went live'),
      sha: z.string().max(64).optional(),
      predict: z
        .object({
          measure: z
            .enum(MEASURES)
            .describe(
              'page_visits: visits that opened the page · google: visits from Google search, whole site · ai: visits from AI answers, whole site · sales: money from sales, whole site',
            ),
          direction: z.enum(['up', 'down']),
          size: z
            .number()
            .int()
            .min(1)
            .max(1000)
            .describe('The smallest move, in whole percent: 20 means at least 20%'),
          page: z.string().max(500).describe('The page the release is about, like /pricing'),
          days: z
            .union([z.literal(7), z.literal(14), z.literal(28)])
            .optional()
            .describe('Graded after 7, 14 or 28 days; 28 unless you say'),
        })
        .optional()
        .describe('With live: the one prediction to lock for this release, agreed with the owner'),
    },
    async ({ site, removed, moved, changed, after, live, message, sha, predict }) => {
      if (live) {
        const { site: s } = await access(site, 'member');
        if (!message?.trim()) throw new ToolError('Say what went live in message.');
        const pages = [...(changed ?? []), ...(moved ?? []).map((m) => m.to)];
        try {
          return await markDeploy(s, message, sha, {
            pages,
            predict: predict ? { ...predict, days: predict.days ?? 28 } : undefined,
          });
        } catch (e) {
          if (e instanceof PredictionError) throw new ToolError(`predict: ${e.message} Nothing was recorded.`);
          throw e;
        }
      }
      if (predict) throw new ToolError('A prediction is locked when the release is live: send it with live: true.');
      const { site: s } = await access(site);
      if (!removed?.length && !moved?.length && !changed?.length && !after?.length)
        throw new ToolError(
          'Send the pages the release removes, moves or rewrites (or `after`: every page it will have).',
        );
      return shipCheck(s, { removed, moved, changed, after });
    },
  );

  tool(
    'prove',
    {
      title: 'What each release did',
      description:
        "Every release RankTape knows of in the last 90 days (added when it is recorded as live), judged at 7, 14 and 28 days: helped, hurt, no_change (no clear change), too_early (ready_on says when) or too_few (too small to tell: smallest is the least change this site's visits could show). Visits are set against the 4 weeks before, robust to one-day spikes, and count only past a line set from the site's own quiet days; a release that named its pages is measured against the site's other pages (control: pages). said gives it in one sentence and names any Google ranking update in those days (google). These are links in time, not proof of cause, unless the owner ran a real A/B test. Each release also says which AIs have read its pages since (ai_read), and the prediction locked for it, if any, graded right, wrong or can't_tell (why says it in words; hash is its receipt). Only the predicted measure is graded; anything else that moved is not what was predicted.",
    },
    { ...toolArgs.siteArg },
    async ({ site }) => {
      const { site: s } = await access(site);
      const changes = await changeResults(s);
      if (!changes.length)
        return {
          changes,
          next: 'Nothing went live in the last 90 days that RankTape knows of. After the owner approves going live, call ship with live: true.',
        };
      // The results stand on their own: if the crawler log or the registry can't be read just now, they still
      // come back.
      const r = await releasesOf(s).catch(
        (e) => (console.error('[prove] releases', s.domain, (e as Error).message), null),
      );
      if (!r)
        return {
          changes,
          predictions: "RankTape couldn't read the predictions and AI reads just now. Ask again in a minute.",
        };
      const of = new Map(r.releases.map((x) => [x.day, x]));
      const out = changes.map((c) => {
        const x = of.get(c.day);
        return {
          ...c,
          ai_read: [...(x?.pages.map((p) => p.say) ?? []), ...(x?.blind ? [x.blind] : [])],
          predictions: (x?.predictions ?? []).map((p) => ({
            says: p.words,
            grade: p.grade,
            why: p.why,
            before: p.before,
            after: p.after,
            change: p.change,
            ready_on: p.ready_on,
            locked_at: new Date(p.at).toISOString(),
            by: p.author,
            hash: p.hash,
            intact: p.intact,
          })),
        };
      });
      return {
        changes: out,
        ...(r.registry_intact
          ? {}
          : {
              warning:
                "Something in this site's record of predictions was changed or removed outside RankTape: a prediction that no longer matches is not graded.",
            }),
        ...(out.some((c) => c.predictions.length)
          ? {}
          : {
              next: 'No release has a prediction yet. Next time, agree one with the owner and lock it with ship (live: true, predict).',
            }),
      };
    },
  );
});
