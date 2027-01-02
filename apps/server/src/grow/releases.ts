import type { Site } from '../db/app';
import { listDeploys, pagePath } from './deploys';
import {
  gradePrediction,
  pageVisits,
  predictionWords,
  sitePredictions,
  type Graded,
  type Prediction,
} from './predictions';
import { changeResults, swingIn, type ChangeResult } from './results';
import { blindSentence, pagesSeen, readsSince, type Mark, type PageSeen, type Pair } from './seen';

/** Pages watched per release: the first ones it named. */
const MAX_PAGES = 5;

export interface ReleasePrediction extends Graded {
  id: string;
  deploy_id: string;
  measure: Prediction['measure'];
  direction: Prediction['direction'];
  size: number;
  page: string;
  days: Prediction['days'];
  author: Prediction['author'];
  at: number;
  hash: string;
  /** it still hashes to what was locked */
  intact: boolean;
  /** the prediction in words */
  words: string;
}

export interface Release {
  day: string;
  at: number;
  what: string[];
  ids: string[];
  pages: PageSeen[];
  /** the engines RankTape can't see reading this site, once for the release ('' if none) */
  blind: string;
  predictions: ReleasePrediction[];
}

/** The pages a release changed, each with when its newest version that day went live. */
function pairsOf(
  c: ChangeResult,
  deploys: Map<string, { at: number; page: string; pages?: string[] }>,
  predicted: Map<string, Prediction>,
): Pair[] {
  const since = new Map<string, number>();
  for (const id of c.ids) {
    const d = deploys.get(id);
    if (!d) continue;
    const named = [
      ...(d.page ? [d.page] : []),
      ...(d.pages ?? []),
      ...(predicted.has(id) ? [predicted.get(id)!.page] : []),
    ];
    for (const raw of named) {
      const page = pagePath(raw);
      if (page) since.set(page, Math.max(since.get(page) ?? 0, d.at));
    }
  }
  return [...since].slice(0, MAX_PAGES).map(([page, at]) => ({ page, since: at }));
}

/**
 * What the Seen-It Clock says for a prediction about AI answers or Google: when the engine first read its
 * page after the release ({ at: null }: not yet), or null when RankTape can't see those engines on this site.
 */
export function readFor(measure: Prediction['measure'], marks: Mark[] | undefined): { at: number | null } | null {
  if (!marks || (measure !== 'ai' && measure !== 'google')) return null;
  const mine = marks.filter((m) => (measure === 'google' ? m.engine === 'google' : m.engine !== 'google'));
  if (mine.every((m) => m.state === 'unknown')) return null;
  const read = mine.filter((m) => m.at !== null).map((m) => m.at!);
  return { at: read.length ? Math.min(...read) : null };
}

export async function releases(
  site: Site,
  now = Date.now(),
): Promise<{ releases: Release[]; registry_intact: boolean }> {
  const changes = await changeResults(site, now);
  if (!changes.length) return { releases: [], registry_intact: true };
  const [deploys, registry] = await Promise.all([listDeploys(site.id, 100), sitePredictions(site.id)]);
  const byId = new Map(deploys.map((d) => [d.id, d]));
  const predicted = new Map<string, Prediction & { intact: boolean }>(registry.rows.map((p) => [p.deploy_id, p]));
  const pairs = changes.map((c) => pairsOf(c, byId, predicted));
  const { rows, visible } = await readsSince(site, pairs.flat(), now);
  const out: Release[] = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!;
    const pages = pagesSeen(pairs[i]!, rows, visible, now);
    const predictions: ReleasePrediction[] = [];
    for (const id of c.ids) {
      const p = predicted.get(id);
      if (!p) continue;
      const cp = c.checkpoints.find((x) => x.days === p.days);
      const ready = cp && cp.verdict !== 'too_early';
      const counted =
        p.measure === 'page_visits' && ready && p.intact
          ? await pageVisits(
              site,
              p.page,
              c.day,
              p.days,
              changes.map((x) => x.day),
            )
          : null;
      const swings =
        p.measure === 'page_visits'
          ? (counted?.swings ?? null)
          : swingIn(site.id, p.measure === 'sales' ? 'money' : p.measure, c.day, p.days);
      const g: Graded = p.intact
        ? gradePrediction(p, c, counted, swings, readFor(p.measure, pages.find((x) => x.page === p.page)?.marks))
        : {
            grade: 'cant_tell',
            why: 'This prediction no longer matches what was locked, so it is not graded.',
            before: null,
            after: null,
            change: null,
            ready_on: cp?.ready_on ?? null,
          };
      predictions.push({
        id: p.id,
        deploy_id: p.deploy_id,
        measure: p.measure,
        direction: p.direction,
        size: p.size,
        page: p.page,
        days: p.days,
        author: p.author,
        at: p.at,
        hash: p.hash,
        intact: p.intact,
        words: predictionWords(p),
        ...g,
      });
    }
    out.push({ day: c.day, at: c.at, what: c.what, ids: c.ids, pages, blind: blindSentence(pages), predictions });
  }
  return { releases: out, registry_intact: registry.chain };
}
