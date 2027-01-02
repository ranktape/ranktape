import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  siAndroid,
  siApple,
  siClaude,
  siDiscord,
  siDuckduckgo,
  siFacebook,
  siFirefoxbrowser,
  siGithub,
  siGmail,
  siGoogle,
  siGoogleads,
  siGoogleanalytics,
  siGooglechrome,
  siGooglegemini,
  siGooglesearchconsole,
  siInstagram,
  siLinux,
  siMeta,
  siPerplexity,
  siProducthunt,
  siReddit,
  siSafari,
  siStripe,
  siTelegram,
  siTiktok,
  siWhatsapp,
  siX,
  siYcombinator,
  siYoutube,
} from 'simple-icons';
import bingPng from '../assets/brands/bing.png';
import chatgptPng from '../assets/brands/chatgpt.png';
import copilotPng from '../assets/brands/copilot.png';
import edgePng from '../assets/brands/edge.png';
import linkedinPng from '../assets/brands/linkedin.png';
import windowsPng from '../assets/brands/windows.png';
import { later } from '../motion';
import { useTheme } from '../theme';
import { RARE_NAMES, RARE_ORG_NAMES } from './logoNames';

/**
 * Real logos instead of words: platforms, search engines, AI assistants, browsers, operating systems and
 * flags.
 */

type Glyph = { hex: string; path: string };
export type Brand = { glyph: Glyph } | { img: string };

const g = (glyph: Glyph): Brand => ({ glyph });
const img = (src: string): Brand => ({ img: src });

const BRANDS: Record<string, Brand> = {
  // social and communities
  'X (Twitter)': g(siX),
  Reddit: g(siReddit),
  LinkedIn: img(linkedinPng),
  Facebook: g(siFacebook),
  'Facebook App': g(siFacebook),
  Instagram: g(siInstagram),
  'Instagram App': g(siInstagram),
  'LinkedIn App': img(linkedinPng),
  YouTube: g(siYoutube),
  TikTok: g(siTiktok),
  'Hacker News': g(siYcombinator),
  'Product Hunt': g(siProducthunt),
  Discord: g(siDiscord),
  Telegram: g(siTelegram),
  WhatsApp: g(siWhatsapp),
  GitHub: g(siGithub),
  // ads (also named by the click id on the link)
  'Google Ads': g(siGoogleads),
  'Google Analytics': g(siGoogleanalytics),
  'Search Console': g(siGooglesearchconsole),
  'Meta Ads': g(siMeta),
  // search
  Google: g(siGoogle),
  'Google app': g(siGoogle),
  Bing: img(bingPng),
  DuckDuckGo: g(siDuckduckgo),
  // AI assistants
  ChatGPT: img(chatgptPng),
  Perplexity: g(siPerplexity),
  Claude: g(siClaude),
  Gemini: g(siGooglegemini),
  'Google AI': g(siGoogle),
  Copilot: img(copilotPng),
  // email
  Gmail: g(siGmail),
  // tools people link from
  Stripe: g(siStripe),
  // browsers
  Chrome: g(siGooglechrome),
  Safari: g(siSafari),
  Firefox: g(siFirefoxbrowser),
  Edge: img(edgePng),
  // operating systems
  macOS: g(siApple),
  iOS: g(siApple),
  iPadOS: g(siApple),
  Android: g(siAndroid),
  Windows: img(windowsPng),
  Linux: g(siLinux),
  ChromeOS: g(siGooglechrome),
  // in-app browsers (as the visitor's browser)
  X: g(siX),
  'Google App': g(siGoogle),
};

/** Sources we can name but have no drawn logo for: show the website's own icon instead. */
const NAME_DOMAINS: Record<string, string> = {
  'Microsoft Teams': 'teams.microsoft.com',
  Outlook: 'outlook.com',
  'AOL Mail': 'aol.com',
  HEY: 'hey.com',
  Fastmail: 'fastmail.com',
  MailerLite: 'mailerlite.com',
  Klaviyo: 'klaviyo.com',
  SendGrid: 'sendgrid.com',
  'Constant Contact': 'constantcontact.com',
  'Campaign Monitor': 'campaignmonitor.com',
  Marketo: 'marketo.com',
  Seznam: 'seznam.cz',
  Sogou: 'sogou.com',
  Phind: 'phind.com',
  // AI apps with no drawn logo: their own site's icon.
  'Z.ai': 'z.ai',
  ChatGLM: 'chatglm.cn',
  Pi: 'pi.ai',
  Andi: 'andisearch.com',
  Felo: 'felo.ai',
  Komo: 'komo.ai',
  Liner: 'liner.com',
  Consensus: 'consensus.app',
  Elicit: 'elicit.com',
  Manus: 'manus.im',
  Genspark: 'genspark.ai',
  NotebookLM: 'notebooklm.google.com',
  'Google AI Studio': 'aistudio.google.com',
  iAsk: 'iask.ai',
  LMArena: 'lmarena.ai',
  OpenRouter: 'openrouter.ai',
  'Character.AI': 'character.ai',
  Doubao: 'doubao.com',
  Yuanbao: 'yuanbao.tencent.com',
  Alice: 'alice.yandex.ru',
  'Route 53': 'aws.amazon.com',
};

export function knownDomainFor(name: string): string | null {
  return NAME_DOMAINS[name] ?? null;
}

/** Referrer hosts that belong to a known brand (so "t.co" shows the X logo). */
const HOST_BRANDS: Array<[RegExp, string]> = [
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/, 'X (Twitter)'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LinkedIn'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'Facebook'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'],
  [/(^|\.)news\.ycombinator\.com$/, 'Hacker News'],
  [/(^|\.)producthunt\.com$/, 'Product Hunt'],
  [/(^|\.)bsky\.app$/, 'Bluesky'],
  [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)(chatgpt\.com|chat\.openai\.com)$/, 'ChatGPT'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  [/(^|\.)claude\.ai$/, 'Claude'],
  [/(^|\.)gemini\.google\.com$/, 'Gemini'],
  [/(^|\.)(wa\.me|whatsapp\.com)$/, 'WhatsApp'],
  [/(^|\.)(t\.me|telegram\.org)$/, 'Telegram'],
  [/(^|\.)(discord\.com|discord\.gg)$/, 'Discord'],
  [/(^|\.)medium\.com$/, 'Medium'],
  [/(^|\.)dev\.to$/, 'DEV'],
  [/(^|\.)substack\.com$/, 'Substack'],
  [/(^|\.)mail\.google\.com$/, 'Gmail'],
  [/(^|\.)indiehackers\.com$/, 'Indie Hackers'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'],
  [/(^|\.)threads\.(net|com)$/, 'Threads'],
  [/(^|\.)quora\.com$/, 'Quora'],
  [/(^|\.)messenger\.com$/, 'Messenger'],
  [/(^|\.)(vk\.com|vk\.ru)$/, 'VK'],
  [/(^|\.)twitch\.tv$/, 'Twitch'],
  [/(^|\.)vimeo\.com$/, 'Vimeo'],
  [/(^|\.)tumblr\.com$/, 'Tumblr'],
  [/(^|\.)gitlab\.com$/, 'GitLab'],
  [/(^|\.)(stackoverflow\.com|stackexchange\.com)$/, 'Stack Overflow'],
  [/(^|\.)wikipedia\.org$/, 'Wikipedia'],
  [/(^|\.)(notion\.so|notion\.site|notion\.com)$/, 'Notion'],
  [/(^|\.)trustpilot\.com$/, 'Trustpilot'],
  [/(^|\.)zoom\.us$/, 'Zoom'],
  [/(^|\.)(linktr\.ee|linktree\.com)$/, 'Linktree'],
  [/(^|\.)open\.spotify\.com$/, 'Spotify'],
  [/(^|\.)mastodon\.(social|online)$/, 'Mastodon'],
  [/(^|\.)news\.google\.[a-z.]+$/, 'Google News'],
];

export function brandForHost(host: string): string | null {
  const h = host.toLowerCase().replace(/^www\./, '');
  return HOST_BRANDS.find(([re]) => re.test(h))?.[1] ?? null;
}

export function hasBrand(name: string): boolean {
  return name in BRANDS || RARE_NAMES.has(name);
}

// The logos few screens show come as one file, the first time one is needed or once the first screen is done.
let rare: typeof import('./logosRare') | null = null;
let coming: Promise<void> | null = null;
const waiting = new Set<() => void>();
const bringRare = () =>
  (coming ??= import('./logosRare').then((m) => {
    rare = m;
    for (const show of waiting) show();
  })).catch((e) => {
    // Asked for again the next time one is needed.
    coming = null;
    throw e;
  });
later(bringRare);
const whenRare = (show: () => void) => {
  waiting.add(show);
  return () => void waiting.delete(show);
};

/** The rare logos, asked for only by somebody who needs one. */
function useRare(needed: boolean): typeof rare {
  const here = useSyncExternalStore(whenRare, () => rare);
  useEffect(() => {
    if (needed && !here) bringRare().catch(() => undefined);
  }, [needed, here]);
  return here;
}

export const looksLikeDomain = (s: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s.replace(/^www\./, ''));

/** Brand colors that would vanish on the current background fall back to the text color. */
function useInk(hex: string): string {
  const theme = useTheme();
  const n = parseInt(hex, 16);
  const [r, gr, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
  if (theme === 'dark' && lum < 0.06) return 'var(--ink)';
  if (theme === 'light' && lum > 0.75) return 'var(--ink)';
  return `#${hex}`;
}

function GlyphSvg({ glyph, size }: { glyph: Glyph; size: number }) {
  const fill = useInk(glyph.hex);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <path d={glyph.path} fill={fill} />
    </svg>
  );
}

function Letter({ text, size }: { text: string; size: number }) {
  const ch = (text.replace(/^(https?:\/\/)?(www\.)?/, '')[0] ?? '?').toUpperCase();
  return (
    <span
      className="grid shrink-0 place-items-center rounded-[4px] bg-ink font-semibold text-page"
      style={{ width: size, height: size, fontSize: size * 0.58 }}
      aria-hidden
    >
      {ch}
    </span>
  );
}

/** Any website's own icon, with a letter tile when it has none. */
export function SiteIcon({ domain, size = 16 }: { domain: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const d = domain.replace(/^www\./, '').toLowerCase();
  if (failed || !looksLikeDomain(d) || /\.(local|localhost|test|example)$/.test(d))
    return <Letter text={d} size={size} />;
  return (
    <img
      src={`/api/icon?d=${encodeURIComponent(d)}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      className="shrink-0 rounded-[4px] object-contain"
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
    />
  );
}

/** A brand by its name (as RankTape names sources), or null if we don't know it. */
export function BrandIcon({ name, size = 16 }: { name: string; size?: number }) {
  const isRare = RARE_NAMES.has(name);
  const more = useRare(isRare);
  const b = BRANDS[name] ?? more?.RARE[name];
  if (b) return <Drawn brand={b} size={size} />;
  return isRare ? <OnItsWay size={size} /> : null;
}

function Drawn({ brand, size }: { brand: Brand; size: number }) {
  if ('glyph' in brand) return <GlyphSvg glyph={brand.glyph} size={size} />;
  return (
    <img
      src={brand.img}
      alt=""
      width={size}
      height={size}
      className="shrink-0 rounded-[4px] object-contain"
      style={{ width: size, height: size }}
    />
  );
}

/** Holds a logo's place for the moment it takes to arrive, so nothing moves when it does. */
const OnItsWay = ({ size }: { size: number }) => (
  <span aria-hidden className="inline-block shrink-0" style={{ width: size, height: size }} />
);

// channels (no single brand): small filled glyphs, drawn for this product

const CHANNEL_GLYPHS: Record<string, ReactNode> = {
  direct: <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.2L5 21V4a1 1 0 0 1 1-1Z" />,
  organic_search: (
    <path
      fillRule="evenodd"
      d="M10.5 3a7.5 7.5 0 0 1 6.02 11.98l4.25 4.25-1.54 1.54-4.25-4.25A7.5 7.5 0 1 1 10.5 3Zm0 2.2a5.3 5.3 0 1 0 0 10.6 5.3 5.3 0 0 0 0-10.6Z"
    />
  ),
  paid_search: (
    <path
      fillRule="evenodd"
      d="M10.5 3a7.5 7.5 0 0 1 6.02 11.98l4.25 4.25-1.54 1.54-4.25-4.25A7.5 7.5 0 1 1 10.5 3Zm.8 3.5h-1.6v.9c-1.1.3-1.9 1.1-1.9 2.2 0 1.5 1.3 2 2.4 2.3 1 .3 1.4.5 1.4.9 0 .4-.5.7-1.1.7-.7 0-1.3-.3-1.7-.8l-1.1 1c.5.6 1.2 1 2 1.2v.9h1.6v-.9c1.2-.3 2-1.1 2-2.3 0-1.6-1.4-2.1-2.5-2.4-.9-.2-1.3-.4-1.3-.8 0-.3.4-.6 1-.6.5 0 1 .2 1.4.6l1-1c-.4-.5-1-.8-1.6-1v-.9Z"
    />
  ),
  ai_search: (
    <path d="M12 2.5c.5 4.6 2.9 7 9.5 9.5-6.6 2.5-9 4.9-9.5 9.5-.5-4.6-2.9-7-9.5-9.5 6.6-2.5 9-4.9 9.5-9.5Z" />
  ),
  organic_social: (
    <path d="M4 4h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3.5V14H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm15 4.5h1a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-1V21l-3.6-3h-4.9a2 2 0 0 1-1.9-1.5H15a4 4 0 0 0 4-4v-4Z" />
  ),
  paid_social: (
    <path d="M3 9.5 17 4v16L3 14.5v-5Zm15.5-1.2h1.2a2.3 2.3 0 0 1 0 4.6v2.4h-1.2V8.3ZM5.5 15.4l3.4 1.3.9 3.9H6.7l-1.2-5.2Z" />
  ),
  email: (
    <path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm.8 2.1V8l8.2 5.3L20.2 8v-.9L12 12.2 3.8 7.1Z" />
  ),
  referral: (
    <path d="M9.6 14.4a1 1 0 0 1 0-1.4l3.4-3.4a1 1 0 1 1 1.4 1.4L11 14.4a1 1 0 0 1-1.4 0Zm1.5-7.9 1.6-1.6a5 5 0 0 1 7.1 7.1l-1.6 1.6-1.5-1.5 1.6-1.6a2.9 2.9 0 0 0-4.1-4.1L12.6 8l-1.5-1.5Zm1.8 11-1.6 1.6a5 5 0 1 1-7.1-7.1l1.6-1.6 1.5 1.5-1.6 1.6a2.9 2.9 0 1 0 4.1 4.1l1.6-1.6 1.5 1.5Z" />
  ),
  affiliate: (
    <path d="M17.6 4.9 19 6.3 6.4 19 5 17.6 17.6 4.9ZM7 4a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm10 10a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z" />
  ),
  display: <path d="M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-8v2h3v2H8v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />,
  offline: (
    <path d="M3 3h7v7H3V3Zm2 2v3h3V5H5Zm9-2h7v7h-7V3Zm2 2v3h3V5h-3ZM3 14h7v7H3v-7Zm2 2v3h3v-3H5Zm9-2h3v3h-3v-3Zm3 3h4v4h-3v-2h-1v-2Zm-3 2h2v2h-2v-2Zm5-5h2v2h-2v-2Z" />
  ),
  unattributed: (
    <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 13.6a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6ZM12 6c-2 0-3.6 1.3-3.8 3.2h2.2c.1-.7.7-1.2 1.6-1.2.9 0 1.5.5 1.5 1.2 0 .6-.4 1-1.2 1.5-1 .6-1.4 1.2-1.4 2.3v.4h2.1v-.3c0-.6.3-.9 1.1-1.4 1-.6 1.6-1.4 1.6-2.6C15.7 7.3 14.2 6 12 6Z" />
  ),
  internal: <path d="m12 3 9 8h-2.5v9h-5v-6h-3v6h-5v-9H3l9-8Z" />,
};

export function ChannelIcon({ channel, size = 16 }: { channel: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0" fill="currentColor">
      {CHANNEL_GLYPHS[channel] ?? CHANNEL_GLYPHS.unattributed}
    </svg>
  );
}

// devices

const DEVICE_GLYPHS: Record<string, ReactNode> = {
  desktop: (
    <path d="M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v2h3v2H7v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v8h16V6H4Z" />
  ),
  mobile: (
    <path d="M7.5 2h9A1.5 1.5 0 0 1 18 3.5v17a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20.5v-17A1.5 1.5 0 0 1 7.5 2ZM8 4v14h8V4H8Zm4 15a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" />
  ),
  tablet: (
    <path d="M5.5 2h13A1.5 1.5 0 0 1 20 3.5v17a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 20.5v-17A1.5 1.5 0 0 1 5.5 2ZM6 4v14h12V4H6Zm6 15a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z" />
  ),
  browser: (
    <path d="M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 5v9h16V9H4Zm1-3v1.5h1.5V6H5Zm2.5 0v1.5H9V6H7.5Z" />
  ),
};

export function DeviceIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  const k = kind.toLowerCase();
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0" fill="currentColor">
      {DEVICE_GLYPHS[k] ?? DEVICE_GLYPHS.desktop}
    </svg>
  );
}

// flags

// Each is a file of its own: a screen fetches the ten it shows, not all 260 before its first number.
const FLAGS = import.meta.glob('../../node_modules/flag-icons/flags/4x3/*.svg', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const FLAG_BY_CODE = new Map(
  Object.entries(FLAGS).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -4), url]),
);

/** A real flag (SVG), so it shows on Windows too (Windows has no flag emoji). */
export function Flag({ code, size = 16, round = false }: { code: string; size?: number; round?: boolean }) {
  const url = FLAG_BY_CODE.get(code.toLowerCase());
  const h = round ? size : Math.round(size * 0.75);
  if (!url)
    return (
      <span className="inline-block shrink-0 rounded-[3px] bg-hover" style={{ width: size, height: h }} aria-hidden />
    );
  return (
    <img
      src={url}
      alt=""
      width={size}
      height={h}
      loading="lazy"
      className={`shrink-0 object-cover ${round ? 'rounded-full' : 'rounded-[3px]'}`}
      style={{ width: size, height: h, boxShadow: '0 0 0 1px var(--border)' }}
    />
  );
}

// one entry point for breakdown rows

/**
 * The right picture for a row in a breakdown: a brand, a website icon, a flag, a device or a channel glyph.
 * Returns null when a picture would add nothing (pages, campaigns).
 */
export function DimIcon({ dim, value, size = 16 }: { dim: string; value: string; size?: number }) {
  if (dim === 'country') return value ? <Flag code={value} size={size} /> : null;
  if (dim === 'channel')
    return (
      <span className="text-ink-2">
        <ChannelIcon channel={value} size={size} />
      </span>
    );
  if (dim === 'device')
    return (
      <span className="text-ink-2">
        <DeviceIcon kind={value} size={size} />
      </span>
    );
  if (dim === 'browser' || dim === 'os') {
    return hasBrand(value) ? (
      <BrandIcon name={value} size={size} />
    ) : (
      <span className="text-ink-2">
        <DeviceIcon kind="browser" size={size} />
      </span>
    );
  }
  if (dim === 'source' || dim === 'ai_engine' || dim === 'utm_source') {
    if (!value || value === 'Direct')
      return (
        <span className="text-ink-2">
          <ChannelIcon channel="direct" size={size} />
        </span>
      );
    if (value === 'Unattributed')
      return (
        <span className="text-ink-2">
          <ChannelIcon channel="unattributed" size={size} />
        </span>
      );
    if (hasBrand(value)) return <BrandIcon name={value} size={size} />;
    const brand = brandForHost(value);
    if (brand) return <BrandIcon name={brand} size={size} />;
    const known = NAME_DOMAINS[value];
    if (known) return <SiteIcon domain={known} size={size} />;
    if (looksLikeDomain(value)) return <SiteIcon domain={value} size={size} />;
    return <Letter text={value} size={size} />;
  }
  if (dim === 'referrer_host' || dim === 'hostname') {
    if (!value)
      return (
        <span className="text-ink-2">
          <ChannelIcon channel="direct" size={size} />
        </span>
      );
    const brand = brandForHost(value);
    return brand ? <BrandIcon name={brand} size={size} /> : <SiteIcon domain={value} size={size} />;
  }
  return null;
}

/** A logo sitting on a small raised tile, for places where the logo is the hero (live feed, sources). */
export function LogoTile({
  children,
  size = 32,
  className = '',
}: {
  children: ReactNode;
  size?: number;
  className?: string;
}) {
  return (
    <span className={`keycap ${className}`} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}>
      {children}
    </span>
  );
}

/** A person: where they came from (logo on a key) and where they are (flag). Used instead of avatars. */
export function VisitorBadge({
  source,
  country,
  size = 34,
  paid,
}: {
  source: string;
  country: string;
  size?: number;
  paid?: boolean;
}) {
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <LogoTile size={size} className={paid ? 'ring-2 ring-ink' : ''}>
        <DimIcon dim="source" value={source} size={Math.round(size * 0.47)} />
      </LogoTile>
      {country && (
        <span className="absolute -bottom-1 -right-1 rounded-full leading-[0] ring-2 ring-surface">
          <Flag code={country} size={Math.max(11, Math.round(size * 0.42))} round />
        </span>
      )}
    </span>
  );
}

// companies behind bots and crawlers

const ORG_BRANDS: Record<string, Brand> = {
  OpenAI: img(chatgptPng),
  Google: g(siGoogle),
  Meta: g(siMeta),
  Perplexity: g(siPerplexity),
  DuckDuckGo: g(siDuckduckgo),
  Apple: g(siApple),
  X: g(siX),
  Microsoft: img(windowsPng),
  LinkedIn: img(linkedinPng),
};
const ORG_DOMAINS: Record<string, string> = {
  Amazon: 'amazon.com',
  'Common Crawl': 'commoncrawl.org',
  Cohere: 'cohere.com',
  Diffbot: 'diffbot.com',
  Ahrefs: 'ahrefs.com',
  Moz: 'moz.com',
  Majestic: 'majestic.com',
  DataForSEO: 'dataforseo.com',
  'Screaming Frog': 'screamingfrog.co.uk',
  Timpi: 'timpi.io',
};

/** The logo of the company that runs a bot (OpenAI, Anthropic, Google…). */
export function OrgIcon({ org, size = 16 }: { org: string; size?: number }) {
  const isRare = RARE_ORG_NAMES.has(org);
  const more = useRare(isRare);
  const b = ORG_BRANDS[org] ?? more?.RARE_ORGS[org];
  if (b) return <Drawn brand={b} size={size} />;
  if (isRare) return <OnItsWay size={size} />;
  const d = ORG_DOMAINS[org];
  if (d) return <SiteIcon domain={d} size={size} />;
  return <Letter text={org} size={size} />;
}

const BRAND_NAMES = [...Object.keys(BRANDS), ...RARE_NAMES]
  .filter((n) => !/App$/.test(n))
  .sort((a, b) => b.length - a.length);

/** The first known brand mentioned in a piece of text ("Link created: Reddit · r/SaaS" → "Reddit"). */
export function findBrand(text: string): string | null {
  const t = text.toLowerCase();
  for (const n of BRAND_NAMES) {
    const k = n.toLowerCase();
    const i = t.indexOf(k);
    if (i >= 0 && !/[a-z]/.test(t[i - 1] ?? ' ') && !/[a-z]/.test(t[i + k.length] ?? ' ')) return n;
  }
  if (/\bx\b|twitter/.test(t)) return 'X (Twitter)';
  return null;
}

/** An AI app's logo, or its company's when the app has none of its own. */
export function AppLogo({ app, org, size = 18 }: { app: string; org: string; size?: number }) {
  return hasBrand(app) ? <BrandIcon name={app} size={size} /> : <OrgIcon org={org} size={size} />;
}
