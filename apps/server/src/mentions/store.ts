import { db } from '../db/app';
import type { SocialPost } from '../attribution/posts';
import type { Strength } from './match';

const KEEP = 500;

export interface Mention {
  url: string;
  source: string;
  kind: string;
  name: string;
  strength: Strength;
  title: string;
  quote: string;
  author: string;
  posted_at: number;
  found_at: number;
  hidden: boolean;
}

const RANK: Record<Strength, number> = { link: 0, cased: 1, plain: 2 };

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

export async function hideMention(siteId: string, url: string, hidden: boolean): Promise<boolean> {
  const r = await db.run('UPDATE mentions SET hidden = ? WHERE site_id = ? AND url = ?', hidden, siteId, url);
  return r.changes > 0;
}

interface NameRow {
  name: string;
  owner: boolean;
  hits: number;
}

export async function nameRows(siteId: string): Promise<NameRow[]> {
  const rows = await db.all<NameRow>(
    'SELECT name, owner, hits FROM mention_names WHERE site_id = ? ORDER BY name',
    siteId,
  );
  return rows.map((r) => ({ name: r.name, owner: Boolean(r.owner), hits: Number(r.hits) }));
}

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

export async function setOwnerNames(siteId: string, names: string[]): Promise<void> {
  const keep = names.slice(0, 3).map((n) => n.slice(0, 80));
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
