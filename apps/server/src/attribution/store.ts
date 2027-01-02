import { db } from '../db/app';
import type { SocialPost } from './posts';
import { tell } from '../lib/fellback';

/** Found posts (social_posts) and when each platform was last searched for a site (social_lookups). */

/** Newest posts kept per site and platform. */
const KEEP = 400;

interface PostRow {
  platform: string;
  external_id: string;
  kind: SocialPost['kind'];
  url: string;
  title: string;
  author: string;
  community: string;
  parent_id: string;
  targets: string;
  posted_at: number;
  first_seen: number;
  last_seen: number;
  score: number | null;
  comments: number | null;
}

function parse(r: PostRow): SocialPost & { first_seen: number; last_seen: number } {
  let targets: string[] = [];
  try {
    targets = JSON.parse(r.targets) as string[];
  } catch (e) {
    // We wrote it ourselves, so unreadable means something broke: an empty list stands in.
    tell("[posts] reading a post's links", `${r.platform} ${r.external_id}`, e);
  }
  return { ...r, targets };
}

/** Save what a search found. New posts are added, known ones refreshed. */
export async function savePosts(siteId: string, posts: SocialPost[], now = Date.now()): Promise<number> {
  const seen = new Map<string, SocialPost>();
  for (const p of posts) seen.set(`${p.platform}|${p.external_id}`, p);
  if (!seen.size) return 0;
  const rows = [...seen.values()].map((p) => [
    siteId,
    p.platform,
    p.external_id.slice(0, 200),
    p.kind,
    p.url.slice(0, 600),
    p.title.slice(0, 300),
    p.author.slice(0, 120),
    p.community.slice(0, 120),
    p.parent_id.slice(0, 120),
    JSON.stringify(p.targets.slice(0, 20)),
    Math.round(p.posted_at),
    now,
    now,
    p.score,
    p.comments,
  ]);
  await db.insertMany(
    'social_posts',
    [
      'site_id',
      'platform',
      'external_id',
      'kind',
      'url',
      'title',
      'author',
      'community',
      'parent_id',
      'targets',
      'posted_at',
      'first_seen',
      'last_seen',
      'score',
      'comments',
    ],
    rows,
    `(site_id, platform, external_id) DO UPDATE SET url = excluded.url, title = CASE WHEN excluded.title = '' THEN social_posts.title ELSE excluded.title END,
       author = CASE WHEN excluded.author = '' THEN social_posts.author ELSE excluded.author END, community = CASE WHEN excluded.community = '' THEN social_posts.community ELSE excluded.community END,
       targets = CASE WHEN excluded.targets = '[]' THEN social_posts.targets ELSE excluded.targets END, last_seen = excluded.last_seen,
       score = COALESCE(excluded.score, social_posts.score), comments = COALESCE(excluded.comments, social_posts.comments)`,
  );
  for (const platform of new Set(posts.map((p) => p.platform))) {
    await db.run(
      `DELETE FROM social_posts WHERE site_id = ? AND platform = ? AND external_id IN (
         SELECT external_id FROM social_posts WHERE site_id = ? AND platform = ? ORDER BY posted_at DESC OFFSET ${KEEP})`,
      siteId,
      platform,
      siteId,
      platform,
    );
  }
  return seen.size;
}

/** Posts known for a site on these platforms, newest first. */
export async function postsFor(
  siteId: string,
  platforms: string[],
): Promise<Array<SocialPost & { first_seen: number; last_seen: number }>> {
  if (!platforms.length) return [];
  const marks = platforms.map(() => '?').join(', ');
  const rows = await db.all<PostRow>(
    `SELECT platform, external_id, kind, url, title, author, community, parent_id, targets, posted_at, first_seen, last_seen, score, comments
     FROM social_posts WHERE site_id = ? AND platform IN (${marks}) ORDER BY posted_at DESC LIMIT ${KEEP * platforms.length}`,
    siteId,
    ...platforms,
  );
  return rows.map(parse);
}

export interface Lookup {
  provider: string;
  checked_at: number;
  next_at: number;
  /** ok · error · blocked */
  status: string;
  found: number;
  fails: number;
  error: string;
}

export async function lookupsFor(siteId: string): Promise<Lookup[]> {
  return await db.all<Lookup>(
    'SELECT provider, checked_at, next_at, status, found, fails, error FROM social_lookups WHERE site_id = ?',
    siteId,
  );
}

export async function saveLookup(siteId: string, l: Lookup): Promise<void> {
  await db.run(
    `INSERT INTO social_lookups (site_id, provider, checked_at, next_at, status, found, fails, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, provider) DO UPDATE SET checked_at = excluded.checked_at, next_at = excluded.next_at, status = excluded.status,
       found = excluded.found, fails = excluded.fails, error = excluded.error`,
    siteId,
    l.provider,
    l.checked_at,
    l.next_at,
    l.status,
    l.found,
    l.fails,
    l.error.slice(0, 300),
  );
}
