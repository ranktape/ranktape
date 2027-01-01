import { fromReferrer, normPath, type Confidence, type SocialPost } from './posts';

interface VisitClue {
  at: number;
  platform: string;
  host: string;
  path: string;
  landing: string;
}

export interface PostMatch {
  confidence: Confidence;
  post: SocialPost;
  others: SocialPost[];
  why: string;
}

const DAY = 86_400_000;
const SKEW_MS = 2 * 60_000;
const MAX_AGE = 120 * DAY;
const HALF_LIFE = 2 * DAY;

export const ago = (ms: number) =>
  ms < DAY ? 'the same day' : `${Math.round(ms / DAY)} ${Math.round(ms / DAY) === 1 ? 'day' : 'days'} before`;

function engagement(p: SocialPost): number {
  return Math.min(1, Math.log10(1 + Math.max(0, p.score ?? 0) + Math.max(0, p.comments ?? 0)) / 3);
}

function candidateScore(p: SocialPost, at: number, landing: string): number {
  const hit = p.targets.some((t) => normPath(t) === landing);
  return (hit ? 4 : 0) + 2 * 0.5 ** (Math.max(0, at - p.posted_at) / HALF_LIFE) + 0.6 * engagement(p);
}

function matchVisit(v: VisitClue, posts: SocialPost[]): PostMatch | null {
  const landing = normPath(v.landing || '/');
  const ref = fromReferrer(v.host, v.path);
  const platform = ref?.post.platform ?? v.platform;
  let pool = posts.filter((p) => p.platform === platform && p.kind !== 'place' && p.kind !== 'link');

  if (ref && (ref.kind === 'post' || ref.kind === 'link')) {
    const known =
      pool.find((p) => p.external_id === ref.post.external_id) ??
      (ref.post.parent_id ? pool.find((p) => p.external_id === ref.post.parent_id) : undefined);
    const post = known ? { ...known, find_url: ref.post.find_url } : ref.post;
    return {
      confidence: 'exact',
      post,
      others: [],
      why:
        ref.kind === 'link'
          ? `The visit came through ${ref.post.title}, the short link of one post.`
          : `The visit came from this ${post.kind === 'comment' ? 'reply' : 'post'}'s own address.`,
    };
  }

  let where = '';
  if (ref?.kind === 'place') {
    const c = ref.post.community.toLowerCase();
    const a = ref.post.author.toLowerCase();
    pool = pool.filter((p) => (c && p.community.toLowerCase() === c) || (a && p.author.toLowerCase() === a));
    where = ref.post.title;
  }

  const live = pool.filter((p) => p.posted_at <= v.at + SKEW_MS && v.at - p.posted_at <= MAX_AGE);
  if (!live.length) {
    return ref?.kind === 'place'
      ? {
          confidence: 'exact',
          post: ref.post,
          others: [],
          why: `The visit came from ${where}. It doesn't say which post.`,
        }
      : null;
  }

  const ranked = live
    .map((p) => ({ p, s: candidateScore(p, v.at, landing), hit: p.targets.some((t) => normPath(t) === landing) }))
    .sort((a, b) => b.s - a.s || b.p.posted_at - a.p.posted_at);
  const best = ranked[0]!;
  const age = Math.max(0, v.at - best.p.posted_at);
  const hits = ranked.filter((r) => r.hit);
  const others = ranked.slice(1, 5).map((r) => r.p);
  const from = where ? ` in ${where}` : '';
  const page = landing === '/' ? 'the home page' : landing;

  let confidence: Confidence;
  let why: string;
  if (ranked.length === 1) {
    if (best.hit) {
      confidence = age <= 30 * DAY ? 'very_likely' : 'likely';
      why = `The only post${from} we found that was up before the visit, and it links to ${page}, where they landed. Posted ${ago(age)}.`;
    } else {
      confidence = age <= 7 * DAY ? 'likely' : 'maybe';
      why = best.p.targets.length
        ? `The only post${from} we found that was up before the visit, but it links to ${best.p.targets[0]} and they landed on ${page}.`
        : `The only post${from} we found that was up before the visit. Posted ${ago(age)}.`;
    }
  } else if (best.hit && hits.length === 1 && landing !== '/' && age <= 30 * DAY) {
    confidence = 'very_likely';
    why = `Of ${ranked.length} posts${from} up before the visit, only this one links to ${page}, where they landed.`;
  } else {
    confidence = best.hit || age <= 7 * DAY ? 'likely' : 'maybe';
    why = `The best of ${ranked.length} posts${from} up before the visit${best.hit ? `: it links to ${page}, where they landed` : ''}, posted ${ago(age)}.`;
  }
  return { confidence, post: best.p, others, why };
}

export function matcher(posts: SocialPost[]): (v: VisitClue) => PostMatch | null {
  const byPlatform = new Map<string, SocialPost[]>();
  for (const p of posts) {
    const list = byPlatform.get(p.platform) ?? [];
    list.push(p);
    byPlatform.set(p.platform, list);
  }
  const cache = new Map<string, PostMatch | null>();
  return (v) => {
    const k = `${v.platform}|${v.host}|${v.path}|${normPath(v.landing)}|${Math.floor(v.at / 60_000)}`;
    if (cache.has(k)) return cache.get(k)!;
    const ref = fromReferrer(v.host, v.path);
    const m = matchVisit(v, byPlatform.get(ref?.post.platform ?? v.platform) ?? []);
    if (cache.size < 50_000) cache.set(k, m);
    return m;
  };
}
