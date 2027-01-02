export type BotCategory = 'ai' | 'search' | 'seo' | 'social' | 'monitor' | 'other';
export type AiBotPurpose = 'training' | 'search' | 'user_fetch' | 'other';

export interface BotInfo {
  isBot: boolean;
  name: string;
  org: string;
  category: BotCategory | '';
  purpose: AiBotPurpose | '';
}

interface KnownBot {
  re: RegExp;
  name: string;
  org: string;
  category: BotCategory;
  purpose?: AiBotPurpose;
}

/**
 * Known crawlers. AI bots first, because they are what customers care about most. Most AI crawlers don't run
 * JavaScript, so these are mainly detected by the server middleware.
 */
const KNOWN: KnownBot[] = [
  // OpenAI
  { re: /GPTBot/i, name: 'GPTBot', org: 'OpenAI', category: 'ai', purpose: 'training' },
  { re: /OAI-SearchBot/i, name: 'OAI-SearchBot', org: 'OpenAI', category: 'ai', purpose: 'search' },
  { re: /ChatGPT-User/i, name: 'ChatGPT-User', org: 'OpenAI', category: 'ai', purpose: 'user_fetch' },
  { re: /ChatGPT[- ]Agent/i, name: 'ChatGPT Agent', org: 'OpenAI', category: 'ai', purpose: 'user_fetch' },
  // Checks pages advertised in ChatGPT.
  { re: /OAI-AdsBot/i, name: 'OAI-AdsBot', org: 'OpenAI', category: 'ai', purpose: 'other' },
  // Anthropic
  { re: /ClaudeBot/i, name: 'ClaudeBot', org: 'Anthropic', category: 'ai', purpose: 'training' },
  { re: /Claude-SearchBot/i, name: 'Claude-SearchBot', org: 'Anthropic', category: 'ai', purpose: 'search' },
  { re: /Claude-User/i, name: 'Claude-User', org: 'Anthropic', category: 'ai', purpose: 'user_fetch' },
  { re: /anthropic-ai|Claude-Web/i, name: 'anthropic-ai', org: 'Anthropic', category: 'ai', purpose: 'training' },
  // Perplexity
  { re: /PerplexityBot/i, name: 'PerplexityBot', org: 'Perplexity', category: 'ai', purpose: 'search' },
  { re: /Perplexity-User/i, name: 'Perplexity-User', org: 'Perplexity', category: 'ai', purpose: 'user_fetch' },
  // Google (AI + other). Google-Agent and the Gemini notebook fetch pages when a person asks.
  { re: /Google-Agent/i, name: 'Google-Agent', org: 'Google', category: 'ai', purpose: 'user_fetch' },
  {
    re: /Google-GeminiNotebook|Google-NotebookLM/i,
    name: 'Gemini Notebook',
    org: 'Google',
    category: 'ai',
    purpose: 'user_fetch',
  },
  { re: /Google-CloudVertexBot/i, name: 'Google-CloudVertexBot', org: 'Google', category: 'ai', purpose: 'user_fetch' },
  { re: /GoogleOther/i, name: 'GoogleOther', org: 'Google', category: 'ai', purpose: 'other' },
  // Others
  { re: /Bytespider/i, name: 'Bytespider', org: 'ByteDance', category: 'ai', purpose: 'training' },
  // Amazon: Amazonbot may train its models; the other two are for Alexa answers.
  { re: /Amzn-SearchBot/i, name: 'Amzn-SearchBot', org: 'Amazon', category: 'ai', purpose: 'search' },
  { re: /Amzn-User/i, name: 'Amzn-User', org: 'Amazon', category: 'ai', purpose: 'user_fetch' },
  { re: /Amazonbot/i, name: 'Amazonbot', org: 'Amazon', category: 'ai', purpose: 'training' },
  { re: /meta-externalagent/i, name: 'Meta-ExternalAgent', org: 'Meta', category: 'ai', purpose: 'training' },
  { re: /meta-externalfetcher/i, name: 'Meta-ExternalFetcher', org: 'Meta', category: 'ai', purpose: 'user_fetch' },
  { re: /meta-webindexer/i, name: 'Meta-WebIndexer', org: 'Meta', category: 'ai', purpose: 'search' },
  { re: /meta-externalads/i, name: 'Meta-ExternalAds', org: 'Meta', category: 'other' },
  { re: /CCBot/i, name: 'CCBot', org: 'Common Crawl', category: 'ai', purpose: 'training' },
  { re: /cohere-(ai|training-data-crawler)/i, name: 'Cohere', org: 'Cohere', category: 'ai', purpose: 'training' },
  { re: /MistralAI-User/i, name: 'MistralAI-User', org: 'Mistral', category: 'ai', purpose: 'user_fetch' },
  { re: /DuckAssistBot/i, name: 'DuckAssistBot', org: 'DuckDuckGo', category: 'ai', purpose: 'user_fetch' },
  { re: /YouBot/i, name: 'YouBot', org: 'You.com', category: 'ai', purpose: 'search' },
  { re: /Diffbot/i, name: 'Diffbot', org: 'Diffbot', category: 'ai', purpose: 'training' },
  { re: /Applebot-Extended/i, name: 'Applebot-Extended', org: 'Apple', category: 'ai', purpose: 'training' },
  { re: /PetalBot/i, name: 'PetalBot', org: 'Huawei', category: 'ai', purpose: 'search' },
  { re: /Timpibot/i, name: 'Timpibot', org: 'Timpi', category: 'ai', purpose: 'training' },
  { re: /TikTokSpider/i, name: 'TikTokSpider', org: 'ByteDance', category: 'ai', purpose: 'training' },
  { re: /AI2Bot/i, name: 'AI2Bot', org: 'Allen Institute for AI', category: 'ai', purpose: 'training' },
  { re: /PanguBot/i, name: 'PanguBot', org: 'Huawei', category: 'ai', purpose: 'training' },
  { re: /Kangaroo Bot/i, name: 'Kangaroo Bot', org: 'Kangaroo LLM', category: 'ai', purpose: 'training' },
  { re: /ImagesiftBot/i, name: 'ImagesiftBot', org: 'ImageSift', category: 'ai', purpose: 'training' },
  { re: /PhindBot/i, name: 'PhindBot', org: 'Phind', category: 'ai', purpose: 'search' },
  { re: /iaskspider/i, name: 'iAskBot', org: 'iAsk', category: 'ai', purpose: 'search' },
  { re: /Andibot/i, name: 'Andibot', org: 'Andi', category: 'ai', purpose: 'search' },
  { re: /LinerBot/i, name: 'LinerBot', org: 'Liner', category: 'ai', purpose: 'search' },
  // Yandex's answers from its own AI, apart from its search crawler.
  { re: /YandexAdditional/i, name: 'YandexAdditional', org: 'Yandex', category: 'ai', purpose: 'search' },
  // Amazon's agent opening pages for a person.
  { re: /NovaAct/i, name: 'NovaAct', org: 'Amazon', category: 'ai', purpose: 'user_fetch' },
  { re: /FirecrawlAgent/i, name: 'FirecrawlAgent', org: 'Firecrawl', category: 'ai', purpose: 'other' },
  // AI agents and readers that drive a real Chrome, so they run the tag like a person would. Its categories
  // decide the purpose: AI Assistant and AI Agent act for a person, AI Data Scraper collects.
  { re: /Claude-Agent/i, name: 'Claude-Agent', org: 'Anthropic', category: 'ai', purpose: 'user_fetch' },
  { re: /Anthropic-Claude/i, name: 'Anthropic-Claude', org: 'Anthropic', category: 'ai', purpose: 'training' },
  { re: /Gemini-Deep-Research/i, name: 'Gemini-Deep-Research', org: 'Google', category: 'ai', purpose: 'user_fetch' },
  { re: /Google-Pinpoint/i, name: 'Google-Pinpoint', org: 'Google', category: 'ai', purpose: 'user_fetch' },
  { re: /MistralAI-Index/i, name: 'MistralAI-Index', org: 'Mistral', category: 'ai', purpose: 'search' },
  { re: /Manus-User/i, name: 'Manus-User', org: 'Manus', category: 'ai', purpose: 'user_fetch' },
  { re: /\bDevin\/\d/i, name: 'Devin', org: 'Cognition', category: 'ai', purpose: 'user_fetch' },
  { re: /Agent\/AmazonBuyForMe/i, name: 'Buy for Me', org: 'Amazon', category: 'ai', purpose: 'user_fetch' },
  { re: /Character-AI/i, name: 'Character-AI', org: 'Character.AI', category: 'ai', purpose: 'user_fetch' },
  { re: /GitHubCopilotChat/i, name: 'GitHub Copilot', org: 'GitHub', category: 'ai', purpose: 'user_fetch' },
  { re: /Poggio-Citations/i, name: 'Poggio', org: 'Poggio', category: 'ai', purpose: 'user_fetch' },
  { re: /bigsur\.ai/i, name: 'Big Sur AI', org: 'Big Sur AI', category: 'ai', purpose: 'user_fetch' },
  { re: /Cohere-Command/i, name: 'Cohere-Command', org: 'Cohere', category: 'ai', purpose: 'training' },
  { re: /Webzio-Extended/i, name: 'Webzio-Extended', org: 'Webz.io', category: 'ai', purpose: 'training' },
  { re: /Crawlspace/i, name: 'Crawlspace', org: 'Crawlspace', category: 'ai', purpose: 'training' },
  // Search engines
  {
    re: /Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Mediapartners-Google/i,
    name: 'Googlebot',
    org: 'Google',
    category: 'search',
  },
  { re: /bingbot|BingPreview|adidxbot/i, name: 'Bingbot', org: 'Microsoft', category: 'search' },
  { re: /Applebot/i, name: 'Applebot', org: 'Apple', category: 'search' },
  { re: /YandexBot|YandexAccessibilityBot|YandexMobileBot/i, name: 'YandexBot', org: 'Yandex', category: 'search' },
  { re: /Baiduspider/i, name: 'Baiduspider', org: 'Baidu', category: 'search' },
  { re: /DuckDuckBot/i, name: 'DuckDuckBot', org: 'DuckDuckGo', category: 'search' },
  { re: /Slurp/i, name: 'Yahoo Slurp', org: 'Yahoo', category: 'search' },
  // SEO tools
  { re: /AhrefsBot|AhrefsSiteAudit/i, name: 'AhrefsBot', org: 'Ahrefs', category: 'seo' },
  { re: /SemrushBot|SiteAuditBot/i, name: 'SemrushBot', org: 'Semrush', category: 'seo' },
  { re: /MJ12bot/i, name: 'MJ12bot', org: 'Majestic', category: 'seo' },
  { re: /DotBot|rogerbot/i, name: 'Moz', org: 'Moz', category: 'seo' },
  { re: /Screaming Frog/i, name: 'Screaming Frog', org: 'Screaming Frog', category: 'seo' },
  { re: /DataForSeoBot/i, name: 'DataForSeoBot', org: 'DataForSEO', category: 'seo' },
  // Link previews
  { re: /facebookexternalhit|FacebookBot/i, name: 'Facebook preview', org: 'Meta', category: 'social' },
  { re: /Twitterbot/i, name: 'Twitterbot', org: 'X', category: 'social' },
  { re: /LinkedInBot/i, name: 'LinkedInBot', org: 'LinkedIn', category: 'social' },
  { re: /Slackbot|Discordbot|TelegramBot|WhatsApp/i, name: 'Chat preview', org: 'Chat apps', category: 'social' },
  // Monitoring
  {
    re: /UptimeRobot|Pingdom|StatusCake|BetterUptime|Better Stack|Checkly|Site24x7/i,
    name: 'Uptime monitor',
    org: 'Monitoring',
    category: 'monitor',
  },
  { re: /Chrome-Lighthouse|PageSpeed|GTmetrix/i, name: 'Lighthouse', org: 'Google', category: 'monitor' },
];

// A link or an email in the user agent is a program saying who runs it ("+https://example.com/bot",
// "info@…"): no browser does that. (Not "YandexSomething/": the Yandex app people browse with is
// YandexSearch/.)
const GENERIC =
  /(?<!cu)bot\b|bot\/|crawler|spider|crawling|scraper|headless|phantomjs|puppeteer|playwright|selenium|curl\/|wget\/|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java\/|axios\/|node-fetch|undici|libwww|scrapy|httpclient|feedfetcher|\+https?:\/\/|[\w.-]+@[\w-]+\.[a-z]{2,}|Google Web Preview|APIs-Google|google-xrawler|GoogleProducer|^$/i;

/**
 * Google's other fetchers name themselves "Google-Something" inside an ordinary Chrome user agent
 * ("Google-Read-Aloud", "Google-Safety"), and some of them run scripts.
 */
const GOOGLE_FETCHER = /\bGoogle-[A-Z][\w-]+/;

/**
 * An Android phone names its model in its user agent, and some models have "bot" or "spider" in their name
 * (Cubot phones, "M bot 54", "Spider 8"): 63 of 36,358 real devices in device-detector's fixtures were thrown
 * out as robots that way. The general words are looked for without the model; a robot's own name is never
 * there (Googlebot's phone crawler names itself after the brackets). Apps' own browsers repeat the maker
 * later on (Instagram: "…; CUBOT; S550 Pro; …"), so "Cubot" is never the word "bot" either.
 */
const withoutPhoneName = (ua: string): string => ua.replace(/(\(Linux;[^()]*?Android [\d.]+;)[^()]*\)/i, '$1)');

/**
 * The AI and search readers above as one pattern, for a platform that picks log lines by user agent before
 * sending them (Vercel's log drains take an RE2 pattern: no lookarounds, which none of these use). Case is
 * ignored, as above.
 */
export const readerPattern = (): string =>
  `(?i)(?:${KNOWN.filter((b) => b.category === 'ai' || b.category === 'search')
    .map((b) => b.re.source)
    .join('|')})`;

export function detectBot(ua: string): BotInfo {
  for (const b of KNOWN) {
    if (b.re.test(ua)) {
      return { isBot: true, name: b.name, org: b.org, category: b.category, purpose: b.purpose ?? '' };
    }
  }
  const plain = withoutPhoneName(ua);
  if (GENERIC.test(plain) || GOOGLE_FETCHER.test(plain))
    return { isBot: true, name: 'Other bot', org: '', category: 'other', purpose: '' };
  return { isBot: false, name: '', org: '', category: '', purpose: '' };
}

/**
 * The AI app a reader opens pages for when someone asks it something (ChatGPT-User works for ChatGPT). The
 * names match the ones visits from those apps carry, so the pages an app read and the people it then sent sit
 * on one line. Anything not listed is named after its company.
 */
const READER_APPS: Record<string, string> = {
  'ChatGPT-User': 'ChatGPT',
  'ChatGPT Agent': 'ChatGPT',
  'Claude-User': 'Claude',
  'Perplexity-User': 'Perplexity',
  'Google-Agent': 'Gemini',
  'Gemini Notebook': 'NotebookLM',
  'Google-CloudVertexBot': 'Google Cloud',
  'MistralAI-User': 'Mistral',
  'Meta-ExternalFetcher': 'Meta AI',
  'Amzn-User': 'Alexa',
  NovaAct: 'Nova Act',
  DuckAssistBot: 'DuckDuckGo',
  'Claude-Agent': 'Claude',
  'Gemini-Deep-Research': 'Gemini',
  'Manus-User': 'Manus',
};
export const readerApp = (bot: string, org: string): string => READER_APPS[bot] ?? org;
