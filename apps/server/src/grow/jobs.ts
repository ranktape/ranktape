import { resolve as dnsResolve } from 'node:dns/promises';
import { runTest, toldContext, type Fetcher, type Note, type SiteContext } from '@ranktape/engine';
import { findSite, type Site } from '../db/app';
import { HttpError } from '../lib/http';
import { activeJob, defineJob, enqueue, jobOf, type Job, type JobContext } from '../ops/queue';
import { siteBase } from '../links/routes';
import { publish } from '../live/live';
import { engineFetcher } from './fetcher';
import { contextWith, getProfile } from './profile';
import { STAYS, latestTest, saveTest } from './store';

/**
 * Running the test from the dashboard. It's the same engine as `npx ranktape test`, so results match.
 *
 * Each test is a job in the queue (ops/queue.ts), named after its site, so asking twice runs it once, at most
 * two run at once on a server and the rest wait their turn, and a test cut off by a deploy starts again on
 * the new version.
 */
export interface TestJob {
  siteId: string;
  startedAt: number;
  step: string;
  detail: string;
  done?: number;
  of?: number;
  /** what it has found so far */
  notes: Note[];
}

/** How the test reaches the internet. Tests hand in a pretend one. */
export const testWeb: { fetcher: Fetcher; pauseMs?: number } = { fetcher: engineFetcher };

const KIND = 'site-test';
const jobId = (siteId: string) => `test:${siteId}`;

async function resolves(domain: string): Promise<boolean | null> {
  try {
    await dnsResolve(domain);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? false : null;
  }
}

const asView = (siteId: string, j: Job): TestJob => {
  const p = j.progress ?? {};
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    siteId,
    startedAt: j.createdAt,
    step:
      typeof p.step === 'string'
        ? p.step
        : j.state === 'waiting'
          ? j.tries
            ? 'Trying again'
            : 'Waiting its turn'
          : 'Starting',
    detail: typeof p.detail === 'string' ? p.detail : '',
    ...(n(p.done) !== undefined ? { done: n(p.done) } : {}),
    ...(n(p.of) !== undefined ? { of: n(p.of) } : {}),
    notes: Array.isArray(p.notes) ? (p.notes as Note[]) : [],
  };
};

/** The site's test while it waits or runs; null when none is. */
export async function testJob(siteId: string): Promise<TestJob | null> {
  const j = await activeJob(jobId(siteId));
  return j ? asView(siteId, j) : null;
}

/**
 * The last test never got into the site, so an older reading is on the screen: when that was, and why. Null
 * when all is well.
 */
export async function shutOut(siteId: string): Promise<{ at: number; why: string } | null> {
  const j = await jobOf(jobId(siteId));
  return j?.state === 'failed' && j.error.endsWith(STAYS)
    ? { at: j.updatedAt, why: j.error.slice(0, -STAYS.length - 2) }
    : null;
}

/**
 * `soon`: somebody is watching, so it goes in front of every test that nobody waits for. `category`: the
 * owner told us what the site is, which every later test keeps (toldContext).
 */
export async function startWebTest(site: Site, opts: { soon?: boolean; category?: string } = {}): Promise<TestJob> {
  const { id } = await enqueue(KIND, {
    id: jobId(site.id),
    siteId: site.id,
    ...(opts.category ? { payload: { category: opts.category } } : {}),
    ...(opts.soon ? { runAt: Date.now() - 86_400_000 } : {}),
  });
  const j = await activeJob(id);
  return j
    ? asView(site.id, j)
    : { siteId: site.id, startedAt: Date.now(), step: 'Waiting its turn', detail: '', notes: [] };
}

async function runSiteTest(job: Job, ctx: JobContext): Promise<void> {
  const site = job.siteId ? await findSite(job.siteId) : undefined;
  // The site was deleted while its test waited: nothing to do.
  if (!site) return;
  // Keep what the owner told us last time, with the map of the product their AI made: its areas and real
  // rivals.
  const [last, profile] = await Promise.all([
    latestTest(site.id),
    getProfile(site.id).catch((e) => {
      console.error('[grow] product map for a test', site.domain, (e as Error).message);
      return null;
    }),
  ]);
  const said = typeof job.payload.category === 'string' ? job.payload.category : '';
  const context: SiteContext = {
    ...contextWith(last ? toldContext(last.report) : {}, profile),
    ...(said ? { category: said } : {}),
  };
  const notes: Note[] = [];
  try {
    const report = await runTest({
      url: siteBase(site),
      context,
      fetcher: testWeb.fetcher,
      ...(testWeb.pauseMs !== undefined ? { pauseMs: testWeb.pauseMs } : {}),
      maxPages: 30,
      local: site.domain.endsWith('.local'),
      resolve: resolves,
      pagespeedKey: process.env.PAGESPEED_API_KEY,
      onProgress: (e) => {
        if (ctx.signal.aborted) return;
        if (e.note) notes.push(e.note);
        ctx.progress({
          step: e.step,
          detail: e.detail ?? '',
          ...(e.done !== undefined ? { done: e.done } : {}),
          ...(e.of !== undefined ? { of: e.of } : {}),
          notes: [...notes],
        });
        publish(site.id, 'grow', {
          type: 'progress',
          step: e.step,
          detail: e.detail,
          done: e.done,
          of: e.of,
          ...(e.note ? { note: e.note } : {}),
        });
      },
    });
    // Stopped mid-way (a deploy, or too long): the job is handed back or tried again; a late result isn't
    // saved twice.
    if (ctx.signal.aborted) return;
    await saveTest(site, report, 'web');
  } catch (e) {
    console.error('[grow] test failed', site.domain, (e as Error).message);
    const shut = e instanceof HttpError && e.code === 'shut';
    if (job.tries >= job.maxTries)
      publish(site.id, 'grow', {
        type: 'failed',
        error: shut ? e.message : 'The test could not finish. Try again in a minute.',
      });
    throw e;
  }
}

defineJob(KIND, { run: runSiteTest, concurrency: 2, leaseMs: 60_000, maxTries: 2, timeoutMs: 8 * 60_000 });
