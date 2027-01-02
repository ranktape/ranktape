import type { Said } from '../mentions/match';

/**
 * Public posts that link to a site, and what a visit's referrer says about the post it came from. Pure
 * functions only (no database, no network), so every rule here is tested directly.
 */

/** How sure we are which post a visit came from. Shown as is in the dashboard and to AI tools. */
export type Confidence = 'exact' | 'very_likely' | 'likely' | 'maybe';

export const CONFIDENCES: Confidence[] = ['exact', 'very_likely', 'likely', 'maybe'];

/**
 * post, comment: something people wrote · link: a short link we can see but not open (t.co/abc) · place: a
 * community or profile page (we know where, not which post)
 */
type PostKind = 'post' | 'comment' | 'link' | 'place';

export interface SocialPost {
  /** the platform's name exactly as visits carry it in `source`: Reddit, Hacker News… */
  platform: string;
  /** the platform's own id for it */
  external_id: string;
  kind: PostKind;
  /** the post itself ('' when we can't open it) */
  url: string;
  /** a search that finds it, when we only know its short link */
  find_url?: string;
  title: string;
  /** u/name, @handle… ('' when unknown) */
  author: string;
  /** r/macapps… ('' when none) */
  community: string;
  /** the thread a comment or answer belongs to ('' for posts) */
  parent_id: string;
  /** pages of the site the post links to: '/', '/mac' */
  targets: string[];
  posted_at: number;
  score: number | null;
  comments: number | null;
  /** a name search: where it says the site's name */
  said?: Said;
}

// text helpers

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  times: '×',
  rarr: '→',
  larr: '←',
  euro: '€',
  pound: '£',
  deg: '°',
};

/** &amp; &#39; &#x27; and friends. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The site's bare host: no port, no www. */
export function siteHost(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

/** Websites only: no lookups for localhost, demo or private names. */
export function isPublicDomain(domain: string): boolean {
  const h = siteHost(domain);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) return false;
  if (/^\d+(\.\d+){3}$/.test(h)) return false;
  return !/\.(local|localhost|test|internal|example|invalid|lan|home|corp)$/.test(h);
}

/** A page path the way we compare them: no query, no trailing slash or punctuation, lower case. */
export function normPath(p: string): string {
  let s = (p || '').split(/[?#]/)[0] ?? '';
  try {
    s = decodeURIComponent(s);
  } catch {}
  s = s.replace(/[.,;:!?)\]}'"»”’*_]+$/, '');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  if (!s.startsWith('/')) s = '/' + s;
  return s.toLowerCase().slice(0, 300);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const linkReCache = new Map<string, RegExp>();

/**
 * Every page of the site that a piece of text or HTML links to or names ("clipfen.com/mac"). Other sites that
 * only end the same way (notclipfen.com) and email addresses don't count.
 */
export function linksTo(text: string, domain: string): string[] {
  const host = siteHost(domain);
  if (!host || !text) return [];
  let re = linkReCache.get(host);
  if (!re) {
    re = new RegExp(
      `(?<![a-z0-9@.\\-])(?:[a-z0-9-]+\\.)*${escapeRe(host)}(?![a-z0-9-]|\\.[a-z0-9])(?::\\d{1,5})?(/[^\\s"'<>\\\\^\`{|}]*)?`,
      'gi',
    );
    if (linkReCache.size > 2000) linkReCache.clear();
    linkReCache.set(host, re);
  }
  const out = new Set<string>();
  for (const m of text.slice(0, 200_000).matchAll(re)) {
    out.add(normPath(m[1] || '/'));
    if (out.size >= 20) break;
  }
  return [...out];
}

// what a referrer says

function slugTitle(slug: string | undefined): string {
  if (!slug) return '';
  let s = slug;
  try {
    s = decodeURIComponent(slug);
  } catch {}
  s = s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : '';
}

function make(p: Partial<SocialPost> & Pick<SocialPost, 'platform' | 'external_id' | 'kind'>): SocialPost {
  return {
    url: '',
    title: '',
    author: '',
    community: '',
    parent_id: '',
    targets: [],
    posted_at: 0,
    score: null,
    comments: null,
    ...p,
  };
}

interface FromReferrer {
  /** post: the referrer is the post itself · link: a short link to one post · place: a community or profile */
  kind: 'post' | 'link' | 'place';
  post: SocialPost;
}

const is = (host: string, re: RegExp) => re.test(host);

/**
 * The post (or community, or profile) a referrer address points at, from the address alone. Only the path
 * counts: browsers drop the query string before we see it.
 */
export function fromReferrer(host: string, path: string): FromReferrer | null {
  const h = (host || '').toLowerCase().replace(/^www\./, '');
  const p = path || '';
  if (!h || !p || p === '/') return null;
  let m: RegExpExecArray | null;

  if (is(h, /(^|\.)reddit\.com$/)) {
    if ((m = /^\/(?:r\/([A-Za-z0-9_]{2,40})\/)?comments\/([a-z0-9]{4,12})(?:\/([^/]+))?/i.exec(p))) {
      const sub = m[1] ?? '';
      const id = m[2]!.toLowerCase();
      return {
        kind: 'post',
        post: make({
          platform: 'Reddit',
          external_id: `t3_${id}`,
          kind: 'post',
          url: `https://www.reddit.com/${sub ? `r/${sub}/` : ''}comments/${id}/${m[3] ? `${m[3]}/` : ''}`,
          title: slugTitle(m[3]),
          community: sub ? `r/${sub}` : '',
        }),
      };
    }
    if (
      (m =
        /^\/r\/([A-Za-z0-9_]{2,40})(?:\/(?:hot|new|top|rising|best|controversial|search|wiki\/[^/]*|s\/[A-Za-z0-9]+))?\/?$/i.exec(
          p,
        ))
    ) {
      return {
        kind: 'place',
        post: make({
          platform: 'Reddit',
          external_id: `r/${m[1]!.toLowerCase()}`,
          kind: 'place',
          url: `https://www.reddit.com/r/${m[1]}/`,
          title: `r/${m[1]}`,
          community: `r/${m[1]}`,
        }),
      };
    }
    if ((m = /^\/(?:u|user)\/([A-Za-z0-9_-]{2,40})/i.exec(p))) {
      return {
        kind: 'place',
        post: make({
          platform: 'Reddit',
          external_id: `u/${m[1]!.toLowerCase()}`,
          kind: 'place',
          url: `https://www.reddit.com/user/${m[1]}/`,
          title: `u/${m[1]}`,
          author: `u/${m[1]}`,
        }),
      };
    }
    return null;
  }

  if (h === 'bsky.app') {
    if ((m = /^\/profile\/([^/]{3,253})\/post\/([a-z0-9]{6,20})/i.exec(p))) {
      return {
        kind: 'post',
        post: make({
          platform: 'Bluesky',
          external_id: m[2]!,
          kind: 'post',
          url: `https://bsky.app/profile/${m[1]}/post/${m[2]}`,
          author: `@${m[1]}`,
        }),
      };
    }
    if ((m = /^\/profile\/([^/]{3,253})\/?$/i.exec(p))) {
      return {
        kind: 'place',
        post: make({
          platform: 'Bluesky',
          external_id: `@${m[1]!.toLowerCase()}`,
          kind: 'place',
          url: `https://bsky.app/profile/${m[1]}`,
          title: `@${m[1]}`,
          author: `@${m[1]}`,
        }),
      };
    }
    return null;
  }

  if (h === 'lobste.rs') {
    if ((m = /^\/s\/([a-z0-9]{4,10})(?:\/([^/]+))?/i.exec(p))) {
      return {
        kind: 'post',
        post: make({
          platform: 'Lobsters',
          external_id: m[1]!.toLowerCase(),
          kind: 'post',
          url: `https://lobste.rs/s/${m[1]!.toLowerCase()}`,
          title: slugTitle(m[2]),
        }),
      };
    }
    if ((m = /^\/(?:u|~)\/?([A-Za-z0-9_-]{2,40})/.exec(p))) {
      return {
        kind: 'place',
        post: make({
          platform: 'Lobsters',
          external_id: `u/${m[1]!.toLowerCase()}`,
          kind: 'place',
          url: `https://lobste.rs/~${m[1]}`,
          title: m[1]!,
          author: m[1]!,
        }),
      };
    }
    return null;
  }

  if (is(h, /(^|\.)(stackoverflow\.com|stackexchange\.com)$/)) {
    if ((m = /^\/(?:questions|q)\/(\d{1,12})(?:\/([^/]+))?(?:\/(\d{1,12}))?/.exec(p))) {
      const answer = m[3];
      return {
        kind: 'post',
        post: make({
          platform: 'Stack Overflow',
          external_id: answer ? `a${answer}` : `q${m[1]}`,
          kind: answer ? 'comment' : 'post',
          parent_id: answer ? `q${m[1]}` : '',
          url: answer ? `https://${h}/a/${answer}` : `https://${h}/questions/${m[1]}${m[2] ? `/${m[2]}` : ''}`,
          title: slugTitle(m[2]),
        }),
      };
    }
    if ((m = /^\/a\/(\d{1,12})/.exec(p))) {
      return {
        kind: 'post',
        post: make({
          platform: 'Stack Overflow',
          external_id: `a${m[1]}`,
          kind: 'comment',
          url: `https://${h}/a/${m[1]}`,
        }),
      };
    }
    return null;
  }

  if (h === 't.co' && (m = /^\/([A-Za-z0-9]{4,20})\/?$/.exec(p))) {
    const short = `https://t.co/${m[1]}`;
    return {
      kind: 'link',
      post: make({
        platform: 'X (Twitter)',
        external_id: `t.co/${m[1]}`,
        kind: 'link',
        title: `t.co/${m[1]}`,
        find_url: `https://x.com/search?q=${encodeURIComponent(short)}&f=live`,
      }),
    };
  }
  if (
    is(h, /^(x\.com|twitter\.com|mobile\.twitter\.com)$/) &&
    (m = /^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})/.exec(p))
  ) {
    return {
      kind: 'post',
      post: make({
        platform: 'X (Twitter)',
        external_id: m[2]!,
        kind: 'post',
        url: `https://x.com/${m[1]}/status/${m[2]}`,
        author: `@${m[1]}`,
      }),
    };
  }

  if (h === 'lnkd.in' && (m = /^\/([A-Za-z0-9_-]{4,20})\/?$/.exec(p))) {
    return {
      kind: 'link',
      post: make({ platform: 'LinkedIn', external_id: `lnkd.in/${m[1]}`, kind: 'link', title: `lnkd.in/${m[1]}` }),
    };
  }
  if (is(h, /(^|\.)linkedin\.com$/)) {
    if ((m = /^\/posts\/([A-Za-z0-9%_-]{3,200})/.exec(p))) {
      const who = /^(.+?)_/.exec(m[1]!)?.[1] ?? '';
      return {
        kind: 'post',
        post: make({
          platform: 'LinkedIn',
          external_id: m[1]!.slice(0, 200),
          kind: 'post',
          url: `https://www.linkedin.com/posts/${m[1]}`,
          author: who,
        }),
      };
    }
    if ((m = /^\/feed\/update\/(urn:li:[a-zA-Z]+:\d{5,25})/.exec(p))) {
      return {
        kind: 'post',
        post: make({
          platform: 'LinkedIn',
          external_id: m[1]!,
          kind: 'post',
          url: `https://www.linkedin.com/feed/update/${m[1]}/`,
        }),
      };
    }
    return null;
  }

  if (is(h, /(^|\.)threads\.(net|com)$/) && (m = /^\/@([A-Za-z0-9._]{1,40})\/post\/([A-Za-z0-9_-]{5,40})/.exec(p))) {
    return {
      kind: 'post',
      post: make({
        platform: 'Threads',
        external_id: m[2]!,
        kind: 'post',
        url: `https://www.threads.net/@${m[1]}/post/${m[2]}`,
        author: `@${m[1]}`,
      }),
    };
  }
  if (is(h, /(^|\.)instagram\.com$/) && (m = /^\/(?:p|reel|reels)\/([A-Za-z0-9_-]{5,40})/.exec(p))) {
    return {
      kind: 'post',
      post: make({
        platform: 'Instagram',
        external_id: m[1]!,
        kind: 'post',
        url: `https://www.instagram.com/p/${m[1]}/`,
      }),
    };
  }
  if (is(h, /(^|\.)tiktok\.com$/) && (m = /^\/@([A-Za-z0-9._]{1,40})\/video\/(\d{5,25})/.exec(p))) {
    return {
      kind: 'post',
      post: make({
        platform: 'TikTok',
        external_id: m[2]!,
        kind: 'post',
        url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`,
        author: `@${m[1]}`,
      }),
    };
  }
  if (is(h, /(^|\.)youtube\.com$/) && (m = /^\/shorts\/([A-Za-z0-9_-]{6,20})/.exec(p))) {
    return {
      kind: 'post',
      post: make({
        platform: 'YouTube',
        external_id: m[1]!,
        kind: 'post',
        url: `https://www.youtube.com/shorts/${m[1]}`,
      }),
    };
  }
  if (h === 'youtu.be' && (m = /^\/([A-Za-z0-9_-]{6,20})\/?$/.exec(p))) {
    return {
      kind: 'post',
      post: make({ platform: 'YouTube', external_id: m[1]!, kind: 'post', url: `https://youtu.be/${m[1]}` }),
    };
  }
  if (
    is(h, /(^|\.)facebook\.com$/) &&
    (m = /^\/groups\/([A-Za-z0-9._-]{2,80})(?:\/(?:posts|permalink)\/(\d{5,25}))?/.exec(p))
  ) {
    if (m[2])
      return {
        kind: 'post',
        post: make({
          platform: 'Facebook',
          external_id: m[2],
          kind: 'post',
          url: `https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/`,
          community: `group ${m[1]}`,
        }),
      };
    return {
      kind: 'place',
      post: make({
        platform: 'Facebook',
        external_id: `group/${m[1]!.toLowerCase()}`,
        kind: 'place',
        url: `https://www.facebook.com/groups/${m[1]}/`,
        title: `Group ${m[1]}`,
        community: `group ${m[1]}`,
      }),
    };
  }
  return null;
}

/** Platforms where the post finder can look for posts itself (they have free public search). */
const SEARCHABLE = ['Reddit', 'Hacker News', 'Bluesky', 'Lobsters', 'Stack Overflow'];

/** Platforms whose visits can be tied to a post: searchable ones, plus those whose addresses name the post. */
export const POST_PLATFORMS = [
  ...SEARCHABLE,
  'X (Twitter)',
  'LinkedIn',
  'Threads',
  'Instagram',
  'TikTok',
  'YouTube',
  'Facebook',
];

/** One key per post across reports. */
export const postKey = (p: Pick<SocialPost, 'platform' | 'external_id'>) => `${p.platform}|${p.external_id}`;
