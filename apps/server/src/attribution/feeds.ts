import { findName, type Said } from '../mentions/match';
import { decodeEntities, linksTo, stripTags, type SocialPost } from './posts';

/**
 * Turns what each platform's free public search returns into posts. Only posts that really link to (or name)
 * the site are kept: search engines also return look-alikes. Small hand-written parsing, no libraries: every
 * value is bounded and nothing in a response is ever run.
 */

export interface ParseCtx {
  /** the site's domain, e.g. clipfen.com */
  domain: string;
  /** a name search: also keep posts that say one of these names, with the sentence that says it */
  names?: string[];
}

/** In a name search, where the text says the name; nothing otherwise, so link searches work as before. */
function said(text: string, ctx: ParseCtx): Said | null {
  return ctx.names?.length ? findName(decodeEntities(stripTags(text)), ctx.names, ctx.domain) : null;
}

const MAX_ITEMS = 100;

function str(v: unknown, max = 300): string {
  return typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '';
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function oneLine(s: string, max = 160): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

// Reddit: Atom feeds (search.rss and domain/<domain>/new.rss)

/** The text inside the first <name …>…</name> (CDATA allowed). */
function tag(s: string, name: string): string {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(s);
  if (!m) return '';
  const v = m[1]!.trim();
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(v);
  return cdata ? cdata[1]! : decodeEntities(v);
}

/** An attribute of the first <name …> tag. */
function attr(s: string, name: string, a: string): string {
  const m = new RegExp(`<${name}\\s[^>]*?\\b${a}="([^"]*)"`).exec(s);
  return m ? decodeEntities(m[1]!) : '';
}

export function parseRedditAtom(xml: string, ctx: ParseCtx): SocialPost[] {
  const out: SocialPost[] = [];
  for (const chunk of xml
    .slice(0, 3_000_000)
    .split('<entry>')
    .slice(1, MAX_ITEMS + 1)) {
    const e = chunk.split('</entry>')[0] ?? '';
    const id = tag(e, 'id').trim();
    if (!/^t[13]_[a-z0-9]{2,16}$/.test(id)) continue;
    const title = tag(e, 'title');
    // The content is HTML (escaped once more inside the XML): the post's text and the links in it.
    const content = tag(e, 'content');
    const targets = linksTo(`${title} ${content}`, ctx.domain);
    const named = said(`${title}. ${content}`, ctx);
    if (!targets.length && !named) continue;
    const posted = Date.parse(tag(e, 'published') || tag(e, 'updated'));
    if (!Number.isFinite(posted)) continue;
    const link = attr(e, 'link', 'href');
    const label =
      attr(e, 'category', 'label') || (attr(e, 'category', 'term') ? `r/${attr(e, 'category', 'term')}` : '');
    const author = tag(e, 'name').replace(/^\/?u\//, '');
    out.push({
      ...(named ? { said: named } : {}),
      platform: 'Reddit',
      external_id: id,
      kind: id.startsWith('t1_') ? 'comment' : 'post',
      url: /^https:\/\/(www\.|old\.)?reddit\.com\//.test(link)
        ? link
        : `https://www.reddit.com/comments/${id.slice(3)}/`,
      // Reddit escapes titles once more on its side, so "&" can arrive as "&amp;" even after reading the XML.
      title: oneLine(decodeEntities(id.startsWith('t1_') ? stripTags(content) || title : title)),
      author: author ? `u/${author.slice(0, 40)}` : '',
      community: /^r\/[A-Za-z0-9_]{2,40}$/.test(label) ? label : '',
      parent_id: '',
      targets,
      posted_at: posted,
      score: null,
      comments: null,
    });
  }
  return out;
}

// Hacker News: Algolia search

export function parseHackerNews(text: string, ctx: ParseCtx): SocialPost[] {
  const d = json(text) as { hits?: Array<Record<string, unknown>> } | null;
  const out: SocialPost[] = [];
  for (const h of (Array.isArray(d?.hits) ? d!.hits : []).slice(0, MAX_ITEMS)) {
    const id = str(h.objectID, 20);
    if (!/^\d{1,12}$/.test(id)) continue;
    const tags = Array.isArray(h._tags) ? (h._tags as unknown[]).map(String) : [];
    const comment = tags.includes('comment');
    const body = decodeEntities(str(h.comment_text, 20_000) || str(h.story_text, 20_000));
    const targets = linksTo(`${str(h.url, 2000)} ${body}`, ctx.domain);
    const named = said(`${str(h.title)}. ${body} ${str(h.url, 2000)}`, ctx);
    if (!targets.length && !named) continue;
    const at = num(h.created_at_i);
    if (!at) continue;
    out.push({
      ...(named ? { said: named } : {}),
      platform: 'Hacker News',
      external_id: id,
      kind: comment ? 'comment' : 'post',
      url: `https://news.ycombinator.com/item?id=${id}`,
      title: oneLine(comment ? str(h.story_title) || stripTags(body) : str(h.title)),
      author: str(h.author, 40),
      community: '',
      parent_id: comment ? str(h.story_id, 20) : '',
      targets,
      posted_at: at * 1000,
      score: comment ? null : num(h.points),
      comments: comment ? null : num(h.num_comments),
    });
  }
  return out;
}

// Bluesky: the public search on the app view

export function parseBluesky(text: string, ctx: ParseCtx): SocialPost[] {
  const d = json(text) as { posts?: Array<Record<string, unknown>> } | null;
  const out: SocialPost[] = [];
  for (const p of (Array.isArray(d?.posts) ? d!.posts : []).slice(0, MAX_ITEMS)) {
    const m = /^at:\/\/(did:[a-z0-9:._%-]{5,200})\/app\.bsky\.feed\.post\/([a-z0-9]{6,20})$/i.exec(str(p.uri, 300));
    if (!m) continue;
    const author = (p.author ?? {}) as Record<string, unknown>;
    const handle = str(author.handle, 253);
    const rec = (p.record ?? {}) as Record<string, unknown>;
    const links: string[] = [];
    for (const f of Array.isArray(rec.facets) ? (rec.facets as Array<Record<string, unknown>>).slice(0, 40) : []) {
      for (const feat of Array.isArray(f.features) ? (f.features as Array<Record<string, unknown>>).slice(0, 10) : [])
        if (typeof feat.uri === 'string') links.push(feat.uri.slice(0, 2000));
    }
    for (const emb of [rec.embed, p.embed] as Array<Record<string, unknown> | undefined>) {
      const ext = (emb?.external ?? (emb?.media as Record<string, unknown> | undefined)?.external) as
        | Record<string, unknown>
        | undefined;
      if (typeof ext?.uri === 'string') links.push(ext.uri.slice(0, 2000));
    }
    const body = str(rec.text, 3000);
    const targets = linksTo(`${links.join(' ')} ${body}`, ctx.domain);
    const named = said(`${body} ${links.join(' ')}`, ctx);
    if (!targets.length && !named) continue;
    const at = Date.parse(str(rec.createdAt, 40)) || Date.parse(str(p.indexedAt, 40));
    if (!Number.isFinite(at)) continue;
    out.push({
      ...(named ? { said: named } : {}),
      platform: 'Bluesky',
      external_id: m[2]!,
      kind: rec.reply ? 'comment' : 'post',
      url: `https://bsky.app/profile/${handle || m[1]}/post/${m[2]}`,
      title: oneLine(body.split('\n')[0] || body),
      author: handle ? `@${handle}` : '',
      community: '',
      parent_id: '',
      targets,
      posted_at: at,
      score: num(p.likeCount),
      comments: num(p.replyCount),
    });
  }
  return out;
}

// Lobsters: stories by domain

export function parseLobsters(text: string, ctx: ParseCtx): SocialPost[] {
  const d = json(text);
  const out: SocialPost[] = [];
  for (const s of (Array.isArray(d) ? (d as Array<Record<string, unknown>>) : []).slice(0, MAX_ITEMS)) {
    const id = str(s.short_id, 12).toLowerCase();
    if (!/^[a-z0-9]{4,10}$/.test(id)) continue;
    const targets = linksTo(
      `${str(s.url, 2000)} ${str(s.description_plain, 5000) || stripTags(str(s.description, 5000))}`,
      ctx.domain,
    );
    if (!targets.length) continue;
    const at = Date.parse(str(s.created_at, 40));
    if (!Number.isFinite(at)) continue;
    const sub = s.submitter_user;
    const user = typeof sub === 'string' ? sub : str((sub as Record<string, unknown> | null)?.username, 40);
    const page = str(s.comments_url, 300) || str(s.short_id_url, 300);
    out.push({
      platform: 'Lobsters',
      external_id: id,
      kind: 'post',
      url: /^https:\/\/lobste\.rs\//.test(page) ? page : `https://lobste.rs/s/${id}`,
      title: oneLine(str(s.title)),
      author: user.slice(0, 40),
      community: '',
      parent_id: '',
      targets,
      posted_at: at,
      score: num(s.score),
      comments: num(s.comment_count),
    });
  }
  return out;
}

// Stack Overflow: Stack Exchange search

interface StackMeta {
  /** seconds the API asked us to wait before the next call */
  backoff: number;
  quotaRemaining: number | null;
}

export function stackMeta(text: string): StackMeta {
  const d = json(text) as Record<string, unknown> | null;
  return { backoff: num(d?.backoff) ?? 0, quotaRemaining: num(d?.quota_remaining) };
}

export function parseStackOverflow(text: string, ctx: ParseCtx): SocialPost[] {
  const d = json(text) as { items?: Array<Record<string, unknown>> } | null;
  const out: SocialPost[] = [];
  for (const it of (Array.isArray(d?.items) ? d!.items : []).slice(0, MAX_ITEMS)) {
    const q = num(it.question_id);
    if (!q) continue;
    const answer = it.item_type === 'answer' ? num(it.answer_id) : null;
    const body = decodeEntities(`${str(it.body, 20_000)} ${stripTags(str(it.excerpt, 5000))}`);
    const targets = linksTo(body, ctx.domain);
    const named = said(`${str(it.title)}. ${body}`, ctx);
    if (!targets.length && !named) continue;
    const at = num(it.creation_date);
    if (!at) continue;
    out.push({
      ...(named ? { said: named } : {}),
      platform: 'Stack Overflow',
      external_id: answer ? `a${answer}` : `q${q}`,
      kind: answer ? 'comment' : 'post',
      url: answer ? `https://stackoverflow.com/a/${answer}` : `https://stackoverflow.com/q/${q}`,
      title: oneLine(decodeEntities(str(it.title))),
      author: '',
      community: '',
      parent_id: answer ? `q${q}` : '',
      targets,
      posted_at: at * 1000,
      score: num(it.score),
      comments: answer ? null : num(it.answer_count),
    });
  }
  return out;
}

// GitHub: issue and repository search (name searches only)

/** Issues, pull requests and repositories that say the name. GitHub's search is loose, so each is checked. */
export function parseGitHub(text: string, ctx: ParseCtx): SocialPost[] {
  const d = json(text) as { items?: Array<Record<string, unknown>> } | null;
  const out: SocialPost[] = [];
  for (const it of (Array.isArray(d?.items) ? d!.items : []).slice(0, MAX_ITEMS)) {
    const url = str(it.html_url, 400);
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/(issues|pull)\/\d+)?$/.test(url)) continue;
    const repo = typeof it.full_name === 'string';
    const title = repo ? str(it.full_name, 200) : str(it.title, 300);
    const body = repo ? str(it.description, 2000) : str(it.body, 20_000);
    const targets = linksTo(`${title} ${body} ${str(it.homepage, 400)}`, ctx.domain);
    const named = said(`${repo ? title.replace('/', ' / ') : title}. ${body}`, ctx);
    if (!targets.length && !named) continue;
    const at = Date.parse(str(it.created_at, 40));
    if (!Number.isFinite(at)) continue;
    const owner = (repo ? it.owner : it.user) as Record<string, unknown> | undefined;
    const login = str(owner?.login, 40);
    out.push({
      ...(named ? { said: named } : {}),
      platform: 'GitHub',
      external_id: String(num(it.id) ?? url),
      kind: 'post',
      url,
      title: oneLine(repo ? `${title}${body ? ` · ${body}` : ''}` : title),
      author: login ? `@${login}` : '',
      community: repo ? '' : url.split('/').slice(3, 5).join('/'),
      parent_id: '',
      targets,
      posted_at: at,
      score: repo ? num(it.stargazers_count) : null,
      comments: repo ? null : num(it.comments),
    });
  }
  return out;
}

/** How many results the whole search has (Hacker News says it): an everyday word has thousands. */
export function hackerNewsTotal(text: string): number | null {
  const d = json(text) as { nbHits?: unknown } | null;
  return num(d?.nbHits);
}
