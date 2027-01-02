import type { Proof } from '@ranktape/shared/src/road';
import { USER_AGENT } from '../growth/safe-fetch';
import { mapName } from './open';

/**
 * The page behind the first step of a road, where the start lets anybody look it up: Hacker News and
 * Wikipedia both say which of their pages link to a website. So the step that surprises people can be opened
 * and read. Only the website the start links to is named to them, never who asked or for whom. No answer in
 * time is no proof, and the road still stands.
 */
const WAIT = 2500;
const kept = new Map<string, { at: number; proof: Proof | null }>();
const KEPT = 2000;
const DAY = 86_400_000;

type Ask = (url: string) => Promise<unknown>;
const ask: Ask = async (url) => {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(WAIT),
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  return res.json();
};
const n = (x: number) => x.toLocaleString('en-US');

const WAYS: Record<string, (host: string, get: Ask) => Promise<Proof | null>> = {
  async 'ycombinator.com'(host, get) {
    const r = (await get(
      `https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=30&restrictSearchableAttributes=url&query=${encodeURIComponent(host)}`,
    )) as { hits?: Array<{ objectID?: string; title?: string; points?: number; url?: string }> };
    const its = (r.hits ?? []).filter((h) => {
      try {
        return h.objectID && h.title && mapName(new URL(h.url ?? '').hostname) === host;
      } catch {
        return false;
      }
    });
    const best = its.sort((a, b) => (b.points ?? 0) - (a.points ?? 0))[0];
    return best
      ? {
          url: `https://news.ycombinator.com/item?id=${best.objectID}`,
          says: `“${best.title}”, ${n(best.points ?? 0)} ${best.points === 1 ? 'point' : 'points'}`,
        }
      : null;
  },
  async 'wikipedia.org'(host, get) {
    const r = (await get(
      `https://en.wikipedia.org/w/api.php?action=query&format=json&list=exturlusage&eunamespace=0&eulimit=1&euprop=title&euquery=${encodeURIComponent(`*.${host}`)}`,
    )) as { query?: { exturlusage?: Array<{ title?: string }> } };
    const title = r.query?.exturlusage?.[0]?.title;
    return title
      ? {
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
          says: `The article “${title}”`,
        }
      : null;
  },
};

export async function proofOf(from: string, to: string, get: Ask = ask, now = Date.now()): Promise<Proof | null> {
  const way = WAYS[from];
  if (!way) return null;
  const key = `${from}|${to}`;
  const had = kept.get(key);
  if (had && now - had.at < 7 * DAY) return had.proof;
  try {
    const proof = await way(to, get);
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
    kept.set(key, { at: now, proof });
    return proof;
  } catch (e) {
    console.warn(
      `[roads] ${from} didn't show its page:`,
      (e as Error).name === 'TimeoutError' ? 'no answer in time' : (e as Error).message,
    );
    return null;
  }
}
