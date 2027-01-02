import { channelHue } from '../hues';
import type { CSSProperties, ReactNode } from 'react';
import { countMove } from '../dayline';
import { compact, money, timeAgo } from '../format';
import { RowBar } from './kit';
import {
  BrandIcon,
  ChannelIcon,
  LogoTile,
  SiteIcon,
  brandForHost,
  hasBrand,
  knownDomainFor,
  looksLikeDomain,
} from './logos';
import { Sign } from './Sign';

/** Every platform, website and link that sent visitors: one row per place, with its real logo. */

export type SourceKind = 'tracked' | 'page' | 'short' | 'site' | 'app' | 'in_app' | 'tag' | 'click' | 'direct';

export interface SourceRow {
  key: string;
  kind: SourceKind;
  source: string;
  channel: string;
  host: string;
  path: string;
  url: string;
  campaign: string;
  tracked: { id: string; label: string; short: string } | null;
  landing: string;
  visitors: number;
  revenue: number;
  first_seen: number;
  last_seen: number;
  new: boolean;
  /** people in the days these are held against; missing when nobody was counting for all of them */
  before?: number;
}

export interface PlatformRow {
  source: string;
  channel: string;
  visitors: number;
  revenue: number;
  places: number;
  new_places: number;
  before?: number;
}

export interface SourcesData {
  total: { visitors: number; revenue: number; direct: number };
  channels: Array<{ channel: string; visitors: number; revenue: number; before?: number }>;
  platforms: PlatformRow[];
  rows: SourceRow[];
}

/** Shorter names on small labels. */
export const shortName = (s: string) => s.replace(' (Twitter)', '').replace(/^Affiliate · /, '');

/** The real logo of a platform or website. Anything we can't name shows what kind of traffic it is. */
export function SourceLogo({
  source,
  host = '',
  channel = 'referral',
  size = 16,
}: {
  source: string;
  host?: string;
  channel?: string;
  size?: number;
}) {
  if (source === 'Direct')
    return (
      <span className="text-ink-2">
        <ChannelIcon channel="direct" size={size} />
      </span>
    );
  if (hasBrand(source)) return <BrandIcon name={source} size={size} />;
  // A place we know by name beats the family its address belongs to: NotebookLM is on google.com but isn't
  // Google.
  const known = knownDomainFor(source);
  if (known) return <SiteIcon domain={known} size={size} />;
  const brand = brandForHost(host) ?? brandForHost(source);
  if (brand) return <BrandIcon name={brand} size={size} />;
  if (looksLikeDomain(host)) return <SiteIcon domain={host} size={size} />;
  if (looksLikeDomain(source)) return <SiteIcon domain={source} size={size} />;
  return (
    <span className="text-ink-2">
      <ChannelIcon channel={channel} size={size} />
    </span>
  );
}

/** What a row is, in the fewest words. */
export function describeRow(r: SourceRow): { title: ReactNode; note?: ReactNode; hint?: string } {
  const name = shortName(r.source);
  switch (r.kind) {
    case 'tracked':
      return {
        title: r.tracked?.label || r.campaign || name,
        note: r.tracked ? <Mono>{r.tracked.short.replace(/^https?:\/\//, '')}</Mono> : 'Your link',
      };
    case 'page':
      return {
        title: (
          <>
            <span>{r.host}</span>
            <span className="font-normal text-muted">{r.path}</span>
          </>
        ),
        note: r.campaign || undefined,
      };
    case 'short':
      return {
        title: r.host === 't.co' ? `${name} post` : `${name} link`,
        note: <Mono>{`${r.host}${r.path}`}</Mono>,
        hint: 'One specific post or message. Each one gets its own short address.',
      };
    case 'site':
      // That the page is hidden is true of nearly every one: said on each line, it is noise. The hint tells
      // who asks.
      return {
        title: name,
        note: r.campaign || undefined,
        hint: `${name} doesn't share which page the click came from. Use a tracked link to see it.`,
      };
    case 'app':
      return { title: `${name} app`, note: 'Android', hint: 'Android told us which app opened the link.' };
    case 'in_app':
      return {
        title: `Inside ${name}`,
        note: 'In-app browser',
        hint: `The visitor opened your site in the browser built into ${name}. The app hides the post, but not itself.`,
      };
    case 'tag':
      return {
        title: r.campaign || name,
        note: r.campaign ? name : 'Tagged link',
        hint: 'Known from the tag on the link.',
      };
    case 'click':
      return { title: name, note: 'Click id', hint: `${name} added its click id to the link.` };
    default:
      return {
        title: 'Direct',
        note: 'Typed in, bookmarks, apps that hide themselves',
        hint: 'These arrive with no clue at all. Use tracked links where you post so fewer visits end up here.',
      };
  }
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[15px]">{children}</span>;
}

/**
 * One place: logo, what it is, how many people it sent and how that moved, and what they paid. Opens the link
 * when there is one.
 */
export function PlaceRow({
  r,
  max,
  currency,
  showMoney,
  signs = false,
  i = 0,
}: {
  r: SourceRow;
  max: number;
  currency: string;
  showMoney: boolean;
  signs?: boolean;
  i?: number;
}) {
  const { title, note, hint } = describeRow(r);
  const Tag = r.url ? 'a' : 'div';
  // Landing on the home page says nothing. One thing beside the name: what it is, or where it led.
  const beside = note ?? (r.landing && r.landing !== '/' ? <Mono>→ {r.landing}</Mono> : null);
  return (
    <li style={{ '--i': i } as CSSProperties}>
      <Tag
        {...(r.url ? { href: r.url, target: '_blank', rel: 'noreferrer noopener' } : {})}
        title={hint}
        className={`group relative flex h-[50px] items-center gap-3 overflow-hidden rounded-xl px-2 ${r.url ? 'press cursor-pointer hover:bg-hover' : ''}`}
      >
        <LogoTile size={32}>
          <SourceLogo source={r.source} host={r.host} channel={r.channel} size={16} />
        </LogoTile>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2 leading-[22px]">
            <span className="max-w-full shrink-0 truncate text-[16px] font-medium">{title}</span>
            {beside && <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">{beside}</span>}
          </span>
          <RowBar
            under
            w={(r.visitors / Math.max(max, 1)) * 100}
            was={signs ? ((r.before ?? 0) / Math.max(max, 1)) * 100 : undefined}
            hue={channelHue(r.channel)}
          />
        </span>
        <span className="tnum w-[48px] shrink-0 text-right text-[16px] font-semibold">{compact(r.visitors)}</span>
        {signs && (
          <span className="flex w-[56px] shrink-0 justify-end">
            <Sign
              now={r.visitors}
              before={r.before ?? 0}
              sure={countMove(r.visitors, r.before ?? 0) !== 'same'}
              small
            />
          </span>
        )}
        {showMoney && (
          <span className={`tnum w-[58px] shrink-0 text-right text-[15px] text-ink-2 ${signs ? 'max-sm:hidden' : ''}`}>
            {r.revenue ? money(r.revenue, currency, { compact: true }) : <span className="text-faint">—</span>}
          </span>
        )}
      </Tag>
    </li>
  );
}

export const firstSeen = (r: SourceRow) => `First visit ${timeAgo(r.first_seen)}`;
