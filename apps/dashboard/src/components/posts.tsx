import { RowBar } from './kit';
import { useApp } from '../context';
import { useData } from '../api';
import { compact, money, plural, timeAgo } from '../format';
import { SourceLogo } from './sources';
import { useInOrderReady } from '../inOrder';

type PostConfidence = 'exact' | 'very_likely' | 'likely' | 'maybe';

export interface PostInfo {
  platform: string;
  kind: string;
  title: string;
  url: string;
  find_url: string;
  author: string;
  community: string;
  posted_at: number;
  score: number | null;
  comments: number | null;
  confidence: PostConfidence;
  why: string;
}

const SURE: Record<PostConfidence, string> = {
  exact: 'Exact',
  very_likely: 'Very likely',
  likely: 'Likely',
  maybe: 'Maybe',
};

export function Sure({ value, why }: { value: PostConfidence; why?: string }) {
  return (
    <span title={why} className={`shrink-0 text-[15px] ${value === 'exact' ? 'font-semibold text-ink' : 'text-muted'}`}>
      {SURE[value]}
    </span>
  );
}

/** What a post is called: its title, or where it stands when it has none. */
export const postName = (post: PostInfo) =>
  post.title || post.community || post.author || (post.kind === 'link' ? `A link on ${post.platform}` : post.platform);

/** The post's title as a link, and who posted it where. */
export function PostTitle({ post }: { post: PostInfo }) {
  const href = post.url || post.find_url;
  const title = postName(post);
  // With no title of its own, a post is named by its community or author: that name isn't said again below.
  const meta = [post.community, post.author, post.posted_at ? timeAgo(post.posted_at) : '']
    .filter((m) => m && m !== title)
    .join(' · ');
  return (
    <span className="block min-w-0">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer noopener" className="block truncate font-medium hover:underline">
          {title}
        </a>
      ) : (
        <span className="block truncate font-medium">{title}</span>
      )}
      {meta && <span className="block truncate text-[15px] text-muted">{meta}</span>}
    </span>
  );
}

interface PostRowData extends PostInfo {
  visits: number;
  people: number;
  signups: number;
  revenue: number;
}

interface PostsData {
  locked?: boolean;
  posts: PostRowData[];
  unknown: number;
  finder: Record<string, { status: string; refreshing: boolean }>;
}

/**
 * The posts behind the visits. Platforms often hide the exact page, so posts are also found by searching for
 * links to the site.
 */
export function PostsCard({ only }: { only: string | null }) {
  const { base, qs, site } = useApp();
  const asked = useData<PostsData>(`${base}/posts?${qs}`, 60_000);
  const d = asked.data;
  useInOrderReady(Boolean(d || asked.error));
  if (!d) return null;
  const rows = only ? d.posts.filter((p) => p.platform === only) : d.posts;
  const searching = Object.entries(d.finder)
    .filter(([name, f]) => f.refreshing && (!only || name === only))
    .map(([name]) => name);
  const named = (statuses: string[]) =>
    Object.entries(d.finder)
      .filter(([name, f]) => statuses.includes(f.status) && !f.refreshing && (!only || name === only))
      .map(([name]) => name);
  // Searched and found nothing, versus never got to search: a platform that refused us says nothing about
  // posts.
  const looked = named(['none']);
  const refused = named(['blocked']);
  const failed = named(['error']);
  if (!rows.length && !searching.length && !looked.length && !refused.length && !failed.length) return null;
  const hasMoney = rows.some((p) => p.revenue > 0);
  const hasSignups = rows.some((p) => p.signups > 0);
  const most = Math.max(1, ...rows.map((p) => p.visits));
  return (
    <section className="card rise p-3" style={{ '--i': 2 } as React.CSSProperties}>
      <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-2 px-1 card-h">
        Posts that brought visits
        {searching.length > 0 && (
          <span className="text-[15px] font-normal text-muted">Looking on {searching.join(', ')}…</span>
        )}
      </h3>
      {rows.length ? (
        <ul className="space-y-0.5">
          {rows.slice(0, 12).map((p) => (
            <li
              key={`${p.platform}|${p.url}|${p.title}`}
              className="flex min-h-12 items-center gap-3 rounded-lg px-1 py-1 text-[16px]"
            >
              <SourceLogo source={p.platform} channel="organic_social" size={18} />
              <span className="min-w-0 flex-1">
                <PostTitle post={p} />
                <RowBar under w={(p.visits / most) * 100} hue="var(--c-social)" />
              </span>
              {p.confidence !== 'exact' && <Sure value={p.confidence} why={p.why} />}
              {hasSignups && (
                <span className="tnum hidden w-[84px] shrink-0 text-right text-[15px] text-muted sm:block">
                  {p.signups ? plural(p.signups, 'sign-up') : ''}
                </span>
              )}
              {hasMoney && (
                <span className="tnum hidden w-[58px] shrink-0 text-right text-[15px] sm:block">
                  {p.revenue ? money(p.revenue, site.currency) : ''}
                </span>
              )}
              <b className="tnum w-12 shrink-0 text-right font-semibold">{compact(p.visits)}</b>
            </li>
          ))}
        </ul>
      ) : (
        !searching.length && (
          <div className="space-y-1 px-1 py-2 text-[15px] text-muted">
            {looked.length > 0 && (
              <p>No public post on {looked.join(', ')} links to you yet. We look again every few hours.</p>
            )}
            {refused.length > 0 && <p>{refused.join(', ')} didn't let us look. We try again each day.</p>}
            {failed.length > 0 && <p>We couldn't look on {failed.join(', ')} just now. We try again in two hours.</p>}
          </div>
        )
      )}
      {rows.length > 0 && d.unknown > 0 && (
        <p className="flex justify-between px-1 pb-1 pt-2 text-[15px] text-muted">
          <span>Post unknown</span>
          <span className="tnum">{compact(d.unknown)}</span>
        </p>
      )}
    </section>
  );
}
