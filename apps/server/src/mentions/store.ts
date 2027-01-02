import { db } from '../db/app';
import type { SocialPost } from '../attribution/posts';
import type { Strength } from './match';

/** Who says a site's name (mentions) and the names it is searched by (mention_names). */

/** Newest mentions kept per site. */
const KEEP = 500;

export interface Mention {
  url: string;
  /** Hacker News, Reddit, Bluesky, GitHub, Stack Overflow, Google */
  source: string;
  kind: string;
  /** the name it says (the address, for a link) */
  name: string;
  strength: Strength;
  title: string;
  /** the sentence that says it */
  quote: string;
  author: string;
  posted_at: number;
  found_at: number;
  hidden: boolean;
}

const RANK: Record<Strength, number> = { link: 0, cased: 1, plain: 2 };

/** A post a name search kept, as a mention: a link to the site counts even when the name isn't in its text. */
function asMention(p: SocialPost, now: number): Mention | null {
  if (!p.url) return null;
  const strength: Strength = p.targets.length ? 'link' : (p.said?.strength ?? 'plain');
  if (!p.said && !p.targets.length) return null;
  return {
    url: p.url.slice(0, 600),
    source: p.platform,
    kind: p.kind,
    name: (p.said?.name ?? '').slice(0, 80),
    strength,
    title: p.title.slice(0, 300),
    quote: (p.said?.quote ?? p.title).slice(0, 300),
    author: p.author.slice(0, 120),
    posted_at: Math.round(p.posted_at) || 0,
    found_at: now,
    hidden: false,
  };
}

/** Save what a name search kept. Known links keep when we first found them and whether the owner hid them. */
export async function saveMentions(siteId: string, posts: SocialPost[], now = Date.now()): Promise<number> {
  const seen = new Map<string, Mention>();
  for (const p of posts) {
    const m = asMention(p, now);
    if (!m) continue;
    const had = seen.get(m.url);
    if (!had || RANK[m.strength] < RANK[had.strength]) seen.set(m.url, m);
  }
  return saveRows(siteId, [...seen.values()]);
}

export async function saveRows(siteId: string, rows: Mention[]): Promise<number> {
  if (!rows.length) return 0;
  await db.insertMany(
    'mentions',
    [
      'site_id',
      'url',
      'source',
      'kind',
      'name',
      'strength',
      'title',
      'quote',
      'author',
      'posted_at',
      'found_at',
      'hidden',
    ],
    rows.map((m) => [
      siteId,
      m.url,
      m.source,
      m.kind,
      m.name,
      m.strength,
      m.title,
      m.quote,
      m.author,
      m.posted_at,
      m.found_at,
      false,
    ]),
    `(site_id, url) DO UPDATE SET source = excluded.source, kind = excluded.kind, name = excluded.name,
       strength = CASE WHEN excluded.strength = 'link' OR (excluded.strength = 'cased' AND mentions.strength = 'plain') THEN excluded.strength ELSE mentions.strength END,
       title = CASE WHEN excluded.title = '' THEN mentions.title ELSE excluded.title END,
       quote = CASE WHEN excluded.quote = '' THEN mentions.quote ELSE excluded.quote END,
       author = CASE WHEN excluded.author = '' THEN mentions.author ELSE excluded.author END,
       posted_at = CASE WHEN excluded.posted_at = 0 THEN mentions.posted_at ELSE excluded.posted_at END`,
  );
  await db.run(
    `DELETE FROM mentions WHERE site_id = ? AND url IN (
       SELECT url FROM mentions WHERE site_id = ? ORDER BY GREATEST(posted_at, 0) DESC, found_at DESC OFFSET ?)`,
    siteId,
    siteId,
    KEEP,
  );
  return rows.length;
}

/** Every mention kept for a site, newest first. */
export async function mentionsOf(siteId: string): Promise<Mention[]> {
  const rows = await db.all<Mention>(
    `SELECT url, source, kind, name, strength, title, quote, author, posted_at, found_at, hidden FROM mentions WHERE site_id = ?
     ORDER BY CASE WHEN posted_at > 0 THEN posted_at ELSE found_at END DESC LIMIT ?`,
    siteId,
    KEEP,
  );
  return rows.map((r) => ({
    ...r,
    posted_at: Number(r.posted_at),
    found_at: Number(r.found_at),
    hidden: Boolean(r.hidden),
  }));
}

/** The owner says a mention is not about them (or is, after all). */
export async function hideMention(siteId: string, url: string, hidden: boolean): Promise<boolean> {
  const r = await db.run('UPDATE mentions SET hidden = ? WHERE site_id = ? AND url = ?', hidden, siteId, url);
  return r.changes > 0;
}

interface NameRow {
  name: string;
  owner: boolean;
  /** how often Hacker News says it in all; -1 not asked yet */
  hits: number;
}

export async function nameRows(siteId: string): Promise<NameRow[]> {
  const rows = await db.all<NameRow>(
    'SELECT name, owner, hits FROM mention_names WHERE site_id = ? ORDER BY name',
    siteId,
  );
  return rows.map((r) => ({ name: r.name, owner: Boolean(r.owner), hits: Number(r.hits) }));
}

/** How common each name is, from Hacker News's count of everything that says it. */
export async function saveNameHits(siteId: string, totals: Record<string, number>): Promise<void> {
  const rows = Object.entries(totals).map(([name, hits]) => [
    siteId,
    name.slice(0, 80),
    false,
    Math.max(0, Math.round(hits)),
  ]);
  if (!rows.length) return;
  await db.insertMany(
    'mention_names',
    ['site_id', 'name', 'owner', 'hits'],
    rows,
    '(site_id, name) DO UPDATE SET hits = excluded.hits',
  );
}

/**
 * The owner's own names replace ours. Mentions of names no longer searched go (links to the site stay), and
 * every name search starts again.
 */
export async function setOwnerNames(siteId: string, names: string[]): Promise<void> {
  const keep = names.slice(0, 3).map((n) => n.slice(0, 80));
  // Always three places, so the statement is the same every time (no name is ever empty).
  const [a = '', b = '', c = ''] = keep;
  await db.tx(async () => {
    await db.together([
      ['DELETE FROM mention_names WHERE site_id = ?', siteId],
      ["DELETE FROM mentions WHERE site_id = ? AND strength <> 'link' AND name NOT IN (?, ?, ?)", siteId, a, b, c],
      ["DELETE FROM social_lookups WHERE site_id = ? AND provider LIKE 'name:%'", siteId],
    ]);
    if (keep.length)
      await db.insertMany(
        'mention_names',
        ['site_id', 'name', 'owner', 'hits'],
        keep.map((n) => [siteId, n, true, -1]),
      );
  });
}
