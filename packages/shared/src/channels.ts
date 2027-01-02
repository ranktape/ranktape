import type { Channel } from './types';

/**
 * Where did this visit come from? We use every clue a visit carries, because browsers and apps often hide the
 * referrer:
 *   1. a tag on the link (utm_source, ref…)
 *   2. the referrer (the page, or on Android the app, that sent them)
 *   3. the in-app browser they are in (Instagram, TikTok, LinkedIn…)
 *   4. a click id the platform added to the link (fbclid, gclid…)
 */

/**
 * How we know the source, so the dashboard can say so. 'link' (one of the site's tracked links) is set by the
 * ingest.
 */
/**
 * 'reopen': no trail, and the page was reloaded or brought back by the browser (a tab left open), not newly
 * arrived at.
 */
/** 'sent': no trail, but the browser told the site's server that a link on another website opened the page. */
export type SourceVia = 'link' | 'tag' | 'referrer' | 'app' | 'in_app' | 'click_id' | 'reopen' | 'sent' | '';

/** AI assistants and answer engines that send visitors (referrer host → engine name). */
const AI_HOSTS: Array<[string, string]> = [
  ['chatgpt.com', 'ChatGPT'],
  ['chat.openai.com', 'ChatGPT'],
  ['perplexity.ai', 'Perplexity'],
  ['claude.ai', 'Claude'],
  ['gemini.google.com', 'Gemini'],
  ['bard.google.com', 'Gemini'],
  ['copilot.microsoft.com', 'Copilot'],
  ['copilot.cloud.microsoft', 'Copilot'],
  ['meta.ai', 'Meta AI'],
  ['grok.com', 'Grok'],
  ['chat.deepseek.com', 'DeepSeek'],
  ['you.com', 'You.com'],
  ['phind.com', 'Phind'],
  ['chat.mistral.ai', 'Mistral'],
  ['poe.com', 'Poe'],
  ['duck.ai', 'Duck.ai'],
  ['kimi.com', 'Kimi'],
  ['kimi.moonshot.cn', 'Kimi'],
  ['chat.qwen.ai', 'Qwen'],
  ['tongyi.aliyun.com', 'Qwen'],
  ['chatglm.cn', 'ChatGLM'],
  ['chat.z.ai', 'Z.ai'],
  ['pi.ai', 'Pi'],
  ['andisearch.com', 'Andi'],
  ['felo.ai', 'Felo'],
  ['komo.ai', 'Komo'],
  ['liner.com', 'Liner'],
  ['consensus.app', 'Consensus'],
  ['elicit.com', 'Elicit'],
  ['manus.im', 'Manus'],
  ['genspark.ai', 'Genspark'],
  ['notebooklm.google.com', 'NotebookLM'],
  ['aistudio.google.com', 'Google AI Studio'],
  // Copilot in the Edge sidebar.
  ['edgeservices.bing.com', 'Copilot'],
  ['iask.ai', 'iAsk'],
  ['lmarena.ai', 'LMArena'],
  ['openrouter.ai', 'OpenRouter'],
  ['character.ai', 'Character.AI'],
  ['doubao.com', 'Doubao'],
  ['yuanbao.tencent.com', 'Yuanbao'],
  ['alice.yandex.ru', 'Alice'],
];

/**
 * AI apps on Android name themselves in the referrer ("android-app://com.anthropic.claude"), like other apps
 * do. Only package names checked against each app's store listing.
 */
const AI_ANDROID_APPS: Record<string, string> = {
  'com.openai.chatgpt': 'ChatGPT',
  'com.anthropic.claude': 'Claude',
  'ai.perplexity.app.android': 'Perplexity',
  'com.google.android.apps.bard': 'Gemini',
  'com.microsoft.copilot': 'Copilot',
  'com.deepseek.chat': 'DeepSeek',
  'ai.x.grok': 'Grok',
  'ai.mistral.chat': 'Mistral',
  'com.facebook.stella': 'Meta AI',
  'com.moonshot.kimichat': 'Kimi',
};

/** utm_source values that AI tools add to links (ChatGPT adds utm_source=chatgpt.com). */
const AI_UTM: Array<[RegExp, string]> = [
  [/^(chat\.?gpt(\.com)?|chat\.openai(\.com)?|openai(\.com)?)$/, 'ChatGPT'],
  [/^perplexity(\.ai)?$/, 'Perplexity'],
  [/^claude(\.ai)?$|^anthropic$/, 'Claude'],
  [/^(google[-_ ]?)?gemini(\.google\.com)?$/, 'Gemini'],
  [/^(microsoft[-_ ]?)?copilot(\.microsoft\.com|\.com)?$/, 'Copilot'],
  [/^grok(\.com)?$|^x\.ai$/, 'Grok'],
  [/^(chat\.)?deepseek(\.com)?$/, 'DeepSeek'],
  [/^meta\.ai$|^meta[-_ ]ai$/, 'Meta AI'],
  [/^phind(\.com)?$/, 'Phind'],
  [/^you\.com$/, 'You.com'],
  [/^mistral(\.ai)?$|^le[-_ ]?chat$/, 'Mistral'],
  [/^poe(\.com)?$/, 'Poe'],
];

const SEARCH_HOSTS: Array<[RegExp, string]> = [
  // Google Search only: Docs, Drive, Maps and the rest are in GOOGLE_APPS below.
  [/^(images\.|encrypted\.|cse\.|lens\.|ipv4\.|ipv6\.)?google\.[a-z.]+$/, 'Google'],
  [/^news\.google\.[a-z.]+$/, 'Google News'],
  [/^scholar\.google\.[a-z.]+$/, 'Google Scholar'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)search\.yahoo\.com$|(^|\.)yahoo\.[a-z.]+$/, 'Yahoo'],
  [/(^|\.)yandex\.[a-z.]+$|(^|\.)ya\.ru$/, 'Yandex'],
  [/(^|\.)baidu\.com$/, 'Baidu'],
  [/(^|\.)ecosia\.org$/, 'Ecosia'],
  [/(^|\.)search\.brave\.com$/, 'Brave Search'],
  [/(^|\.)naver\.com$/, 'Naver'],
  [/(^|\.)startpage\.com$/, 'Startpage'],
  [/(^|\.)qwant\.com$/, 'Qwant'],
  [/(^|\.)kagi\.com$/, 'Kagi'],
  [/(^|\.)seznam\.cz$/, 'Seznam'],
  [/(^|\.)sogou\.com$/, 'Sogou'],
];

/** Google products that are not search: a link in a Google Doc is not organic search. */
const GOOGLE_APPS: Record<string, string> = {
  docs: 'Google Docs',
  drive: 'Google Drive',
  sites: 'Google Sites',
  groups: 'Google Groups',
  classroom: 'Google Classroom',
  chat: 'Google Chat',
  meet: 'Google Meet',
  calendar: 'Google Calendar',
  keep: 'Google Keep',
  maps: 'Google Maps',
  play: 'Google Play',
  photos: 'Google Photos',
  translate: 'Google Translate',
  business: 'Google Business Profile',
};

const SOCIAL_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|fb\.watch)$/, 'Facebook'],
  [/(^|\.)messenger\.com$/, 'Messenger'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/, 'X (Twitter)'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LinkedIn'],
  [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)pinterest\.[a-z.]+$|(^|\.)pin\.it$/, 'Pinterest'],
  [/(^|\.)threads\.(net|com)$/, 'Threads'],
  [/(^|\.)bsky\.app$/, 'Bluesky'],
  [/(^|\.)news\.ycombinator\.com$/, 'Hacker News'],
  [/(^|\.)producthunt\.com$/, 'Product Hunt'],
  [/(^|\.)indiehackers\.com$/, 'Indie Hackers'],
  [/(^|\.)peerlist\.io$/, 'Peerlist'],
  [/(^|\.)quora\.com$/, 'Quora'],
  [/(^|\.)(discord\.com|discordapp\.com|discord\.gg)$/, 'Discord'],
  [/(^|\.)(t\.me|telegram\.org|telegram\.me|telegram\.dog)$/, 'Telegram'],
  [/(^|\.)(wa\.me|whatsapp\.com)$/, 'WhatsApp'],
  [/(^|\.)(slack\.com|slack-redir\.net)$/, 'Slack'],
  [/(^|\.)(teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)$/, 'Microsoft Teams'],
  [/(^|\.)snapchat\.com$/, 'Snapchat'],
  [/(^|\.)line\.me$/, 'LINE'],
  [/(^|\.)(weixin\.qq\.com|wechat\.com)$/, 'WeChat'],
  [/(^|\.)kakao\.com$/, 'KakaoTalk'],
  [/(^|\.)(vk\.com|vk\.ru)$/, 'VK'],
  [/(^|\.)xiaohongshu\.com$/, 'Xiaohongshu'],
  [/(^|\.)(tumblr\.com|t\.umblr\.com)$/, 'Tumblr'],
  [/(^|\.)twitch\.tv$/, 'Twitch'],
  [/(^|\.)vimeo\.com$/, 'Vimeo'],
  [/(^|\.)open\.spotify\.com$/, 'Spotify'],
  [/(^|\.)podcasts\.apple\.com$/, 'Apple Podcasts'],
  [
    /(^|\.)(mastodon\.social|mastodon\.online|mstdn\.social|mas\.to|fosstodon\.org|hachyderm\.io|infosec\.exchange|techhub\.social)$/,
    'Mastodon',
  ],
  [/(^|\.)(lemmy\.world|lemmy\.ml)$/, 'Lemmy'],
  [/(^|\.)lobste\.rs$/, 'Lobsters'],
  [/(^|\.)(stackoverflow\.com|stackexchange\.com)$/, 'Stack Overflow'],
  [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)gitlab\.com$/, 'GitLab'],
  [/(^|\.)medium\.com$/, 'Medium'],
  [/(^|\.)dev\.to$/, 'DEV'],
  [/(^|\.)(hashnode\.com|hashnode\.dev)$/, 'Hashnode'],
  [/(^|\.)feedly\.com$/, 'Feedly'],
  [/(^|\.)flipboard\.com$/, 'Flipboard'],
  [/(^|\.)(linktr\.ee|linktree\.com)$/, 'Linktree'],
];

/** Webmail, and the click-tracking and web-version pages of newsletter tools. */
const EMAIL_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)mail\.google\.com$/, 'Gmail'],
  [/(^|\.)(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com|outlook\.cloud\.microsoft)$/, 'Outlook'],
  [/(^|\.)mail\.yahoo\.com$/, 'Yahoo Mail'],
  [/(^|\.)(mail\.proton\.me|mail\.protonmail\.com)$/, 'Proton Mail'],
  [/(^|\.)mail\.zoho\.[a-z]+$/, 'Zoho Mail'],
  [/(^|\.)mail\.yandex\.[a-z]+$/, 'Yandex Mail'],
  [/(^|\.)mail\.aol\.com$/, 'AOL Mail'],
  [/(^|\.)app\.hey\.com$/, 'HEY'],
  [/(^|\.)fastmail\.com$/, 'Fastmail'],
  [/(^|\.)(list-manage\.com|mailchi\.mp|campaign-archive\.com)$/, 'Mailchimp'],
  [/(^|\.)substack\.com$/, 'Substack'],
  [/(^|\.)beehiiv\.com$/, 'beehiiv'],
  [/(^|\.)(convertkit-mail[0-9]*\.com|ck\.page|kit\.com)$/, 'Kit'],
  [/(^|\.)(buttondown\.email|buttondown\.com)$/, 'Buttondown'],
  [/(^|\.)(mailerlite\.com|mlsend[0-9]*\.com)$/, 'MailerLite'],
  [/(^|\.)hubspotlinks\.com$/, 'HubSpot'],
  [/(^|\.)(klaviyo\.com|klclick[0-9]*\.com)$/, 'Klaviyo'],
  [/(^|\.)sendgrid\.net$/, 'SendGrid'],
  [/(^|\.)rs6\.net$/, 'Constant Contact'],
  [/(^|\.)(brevo\.com|sendibt[0-9]\.com|sendibm[0-9]\.com)$/, 'Brevo'],
  [/(^|\.)createsend[0-9]*\.com$/, 'Campaign Monitor'],
];

/** Well-known sites that are plain referrals but deserve a proper name and logo. */
const REFERRAL_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)wikipedia\.org$/, 'Wikipedia'],
  [/(^|\.)(notion\.so|notion\.site|notion\.com)$/, 'Notion'],
  [/(^|\.)trustpilot\.com$/, 'Trustpilot'],
  [/(^|\.)g2\.com$/, 'G2'],
  [/(^|\.)zoom\.us$/, 'Zoom'],
];

/**
 * Pages people pass through while paying or signing in. Coming back from them is not a new source: a sale
 * must not be credited to "checkout.stripe.com".
 */
const PASS_THROUGH: RegExp[] = [
  /(^|\.)(checkout|billing|buy|pay|invoice|connect|hooks|js)\.stripe\.com$/,
  /(^|\.)paypal\.com$/,
  /(^|\.)(api|checkout|pages)\.razorpay\.com$/,
  /(^|\.)rzp\.io$/,
  /(^|\.)lemonsqueezy\.com$/,
  /(^|\.)(sandbox-)?(checkout|buy)\.paddle\.com$/,
  /(^|\.)polar\.sh$/,
  /(^|\.)dodopayments\.com$/,
  /(^|\.)(payments|api|sandbox)\.cashfree\.com$/,
  /(^|\.)(payu\.in|payumoney\.com|phonepe\.com|paytm\.in|paytm\.com|ccavenue\.com|instamojo\.com)$/,
  /(^|\.)(checkout\.shopify\.com|pay\.shopify\.com|shop\.app)$/,
  /(^|\.)cardinalcommerce\.com$/,
  /^accounts\.google\.[a-z.]+$/,
  /(^|\.)(appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com)$/,
  /(^|\.)(auth0\.com|clerk\.accounts\.dev|clerk\.com|okta\.com|onelogin\.com|workos\.com)$/,
];

/** Ad clicks that arrive with no click id, only the ad network's own page as referrer. */
const AD_HOSTS = /(^|\.)(googleadservices\.com|googlesyndication\.com|doubleclick\.net)$/;

export type SourceKind = 'social' | 'search' | 'email';

/**
 * Android tells the browser which app opened a link ("android-app://com.linkedin.android"). The referrer is
 * then an app package, not a website. Keys are lowercase.
 */
const ANDROID_APPS: Record<string, [string, SourceKind]> = {
  'com.twitter.android': ['X (Twitter)', 'social'],
  'com.twitter.android.lite': ['X (Twitter)', 'social'],
  'com.linkedin.android': ['LinkedIn', 'social'],
  'com.facebook.katana': ['Facebook', 'social'],
  'com.facebook.lite': ['Facebook', 'social'],
  'com.facebook.orca': ['Messenger', 'social'],
  'com.facebook.mlite': ['Messenger', 'social'],
  'com.instagram.android': ['Instagram', 'social'],
  'com.instagram.lite': ['Instagram', 'social'],
  'com.instagram.barcelona': ['Threads', 'social'],
  'com.reddit.frontpage': ['Reddit', 'social'],
  'com.google.android.youtube': ['YouTube', 'social'],
  'com.zhiliaoapp.musically': ['TikTok', 'social'],
  'com.ss.android.ugc.trill': ['TikTok', 'social'],
  'com.pinterest': ['Pinterest', 'social'],
  'com.snapchat.android': ['Snapchat', 'social'],
  'com.quora.android': ['Quora', 'social'],
  'com.medium.reader': ['Medium', 'social'],
  'xyz.blueskyweb.app': ['Bluesky', 'social'],
  'org.joinmastodon.android': ['Mastodon', 'social'],
  'com.whatsapp': ['WhatsApp', 'social'],
  'com.whatsapp.w4b': ['WhatsApp', 'social'],
  'org.telegram.messenger': ['Telegram', 'social'],
  'org.telegram.messenger.web': ['Telegram', 'social'],
  'org.thunderdog.challegram': ['Telegram', 'social'],
  'com.discord': ['Discord', 'social'],
  'com.slack': ['Slack', 'social'],
  'com.microsoft.teams': ['Microsoft Teams', 'social'],
  'org.thoughtcrime.securesms': ['Signal', 'social'],
  'com.viber.voip': ['Viber', 'social'],
  'jp.naver.line.android': ['LINE', 'social'],
  'com.tencent.mm': ['WeChat', 'social'],
  'com.kakao.talk': ['KakaoTalk', 'social'],
  'com.vkontakte.android': ['VK', 'social'],
  'com.spotify.music': ['Spotify', 'social'],
  'com.devhd.feedly': ['Feedly', 'social'],
  'com.google.android.gm': ['Gmail', 'email'],
  'com.microsoft.office.outlook': ['Outlook', 'email'],
  'com.yahoo.mobile.client.android.mail': ['Yahoo Mail', 'email'],
  'ch.protonmail.android': ['Proton Mail', 'email'],
  'com.google.android.googlequicksearchbox': ['Google app', 'search'],
  'com.microsoft.bing': ['Bing', 'search'],
  'com.duckduckgo.mobile.android': ['DuckDuckGo', 'search'],
};

/** The address a platform puts in front of every link it shows: the referrer people never recognise. */
const LINK_WRAPPERS = /^(t\.co|lnkd\.in|lm?\.facebook\.com|l\.(instagram|threads|messenger)\.com|out\.reddit\.com)$/;

/**
 * Who sent a visitor, the way a person says it: "LinkedIn app" for com.linkedin.android, "X (Twitter)" for
 * t.co, and the address itself for a website. `brand` is the name its logo goes by, or null when the address
 * says it best.
 */
export function senderName(host: string): { name: string; brand: string | null } {
  const h = host.toLowerCase();
  const app = ANDROID_APPS[h];
  if (app) return { name: / app$/i.test(app[0]) ? app[0] : `${app[0]} app`, brand: app[0] };
  const wrapped = LINK_WRAPPERS.test(h) ? match(h, SOCIAL_HOSTS) : null;
  return wrapped ? { name: wrapped, brand: wrapped } : { name: host, brand: null };
}

/** Apps with their own browser mark themselves in the user agent. Order matters: Threads also says Instagram. */
const IN_APP_BROWSERS: Array<[RegExp, string, SourceKind]> = [
  [/\bBarcelona/i, 'Threads', 'social'],
  [/\bInstagram/i, 'Instagram', 'social'],
  [/\bFB[\w_]*\/Messenger|Orca-Android|MessengerLite/i, 'Messenger', 'social'],
  [/\bFBAN\/|\bFBAV\/|\bFB_IAB\/|\bFBIOS\b|\bFB4A\b/, 'Facebook', 'social'],
  [/musical_ly|Bytedance|\bTikTok/i, 'TikTok', 'social'],
  [/LinkedInApp/i, 'LinkedIn', 'social'],
  [/\bSnapchat/i, 'Snapchat', 'social'],
  [/\bPinterest/i, 'Pinterest', 'social'],
  [/\bTwitter/i, 'X (Twitter)', 'social'],
  [/\bReddit\//i, 'Reddit', 'social'],
  [/\b(WAiOS|WA4A)\//i, 'WhatsApp', 'social'],
  [/\bLine\//i, 'LINE', 'social'],
  [/\bMicroMessenger\//i, 'WeChat', 'social'],
  [/\bKAKAOTALK/i, 'KakaoTalk', 'social'],
  [/\bVKAndroidApp\b|com\.vk\.vkclient/i, 'VK', 'social'],
  [/\bWeibo\b/i, 'Weibo', 'social'],
  // The messenger says "QQ/9.0"; the QQ browser says "MQQBrowser/…" and is a browser, not a place.
  [/\bQQ\/\d/, 'QQ', 'social'],
  [/\bZalo\b/, 'Zalo', 'social'],
  [/\bGSA\//, 'Google app', 'search'],
];

/** The app whose built-in browser this is, if any. */
export function inAppBrowser(ua: string): { name: string; kind: SourceKind } | null {
  for (const [re, name, kind] of IN_APP_BROWSERS) if (re.test(ua)) return { name, kind };
  return null;
}

/** What a click id on the link says about where the visitor clicked. */
export interface ClickHint {
  name: string;
  /**
   * ads: decides the channel on its own. social, email, search: only used when nothing else names a source.
   * ai: Google's own mark.
   */
  kind: 'paid_search' | 'paid_social' | 'display' | 'social' | 'email' | 'search' | 'ai';
}

const GOOGLE_AI: ClickHint = { name: 'Google AI', kind: 'ai' };

const CLICK_PARAMS: Array<[string[], ClickHint]> = [
  [['gclid', 'gbraid', 'wbraid', 'gad_source', 'gad_campaignid'], { name: 'Google Ads', kind: 'paid_search' }],
  [['msclkid'], { name: 'Microsoft Ads', kind: 'paid_search' }],
  [['yclid'], { name: 'Yandex Ads', kind: 'paid_search' }],
  [['dclid'], { name: 'Google Display', kind: 'display' }],
  [['tblci'], { name: 'Taboola', kind: 'display' }],
  [['dicbo'], { name: 'Outbrain', kind: 'display' }],
  [['ttclid'], { name: 'TikTok Ads', kind: 'paid_social' }],
  [['twclid'], { name: 'X Ads', kind: 'paid_social' }],
  [['li_fat_id'], { name: 'LinkedIn Ads', kind: 'paid_social' }],
  [['ScCid', 'sccid'], { name: 'Snapchat Ads', kind: 'paid_social' }],
  [['epik'], { name: 'Pinterest Ads', kind: 'paid_social' }],
  [['rdt_cid'], { name: 'Reddit Ads', kind: 'paid_social' }],
  [['qclid'], { name: 'Quora Ads', kind: 'paid_social' }],
  // Meta adds fbclid to every outbound link, paid or not.
  [['fbclid'], { name: 'Facebook', kind: 'social' }],
  [['igshid', 'igsh'], { name: 'Instagram', kind: 'social' }],
  [['mc_cid', 'mc_eid'], { name: 'Mailchimp', kind: 'email' }],
  [['_hsenc', '_hsmi'], { name: 'HubSpot', kind: 'email' }],
  [['mkt_tok'], { name: 'Marketo', kind: 'email' }],
  [['ck_subscriber_id'], { name: 'Kit', kind: 'email' }],
  [['_kx', '_ke'], { name: 'Klaviyo', kind: 'email' }],
  // Email tools that put their own id on the links in what they send.
  [['vgo_ee'], { name: 'ActiveCampaign', kind: 'email' }],
  [['ml_subscriber', 'ml_subscriber_hash'], { name: 'MailerLite', kind: 'email' }],
  [['_bhlid'], { name: 'beehiiv', kind: 'email' }],
  [['__s'], { name: 'Drip', kind: 'email' }],
  [['vero_id', 'vero_conv'], { name: 'Vero', kind: 'email' }],
  [['dm_i'], { name: 'Dotdigital', kind: 'email' }],
  [['iterableEmailCampaignId', 'iterableTemplateId'], { name: 'Iterable', kind: 'email' }],
  [['et_cid', 'et_rid'], { name: 'Salesforce', kind: 'email' }],
  [['elqTrackId'], { name: 'Eloqua', kind: 'email' }],
  [['spMailingID', 'spUserID'], { name: 'Acoustic', kind: 'email' }],
  [['oly_enc_id', 'oly_anon_id'], { name: 'Omeda', kind: 'email' }],
  [['trk_contact', 'trk_msg'], { name: 'Listrak', kind: 'email' }],
  [['sc_eh', 'sc_llid'], { name: 'Emarsys', kind: 'email' }],
  [['_cio_id'], { name: 'Customer.io', kind: 'email' }],
  // Search engines mark some of their own unpaid results: when the browser hides where it was, the id still
  // says.
  [['srsltid'], { name: 'Google', kind: 'search' }],
  [['ysclid'], { name: 'Yandex', kind: 'search' }],
];

/** Affiliate programs: the value is the partner's code, or a click id we can only name by network. */
const AFFILIATE_PARAMS: Array<[string, string | null]> = [
  ['fpr', null],
  ['aff', null],
  ['affiliate', null],
  ['ps_partner_key', null],
  ['tap_a', 'Tapfiliate'],
  ['rfsn', 'Refersion'],
  ['irclickid', 'Impact'],
  ['sscid', 'ShareASale'],
  ['cjevent', 'CJ'],
  ['awc', 'Awin'],
];

/**
 * Canonical names for common utm_source / ref values, so "x", "twitter" and t.co all show as one source. kind
 * decides the channel when there is no utm_medium.
 */
const SOURCE_ALIASES: Record<string, [string, SourceKind]> = {};
function alias(name: string, kind: SourceKind, ...keys: string[]) {
  for (const k of keys) SOURCE_ALIASES[k] = [name, kind];
}
alias('X (Twitter)', 'social', 'x', 'twitter', 'tw', 't.co', 'x.com', 'twitter.com', 'tweet');
alias('Reddit', 'social', 'reddit', 'reddit.com');
alias('LinkedIn', 'social', 'linkedin', 'li', 'linkedin.com', 'lnkd.in');
alias('Facebook', 'social', 'facebook', 'fb', 'facebook.com', 'meta');
alias('Messenger', 'social', 'messenger');
alias('Instagram', 'social', 'instagram', 'ig', 'insta', 'instagram.com');
alias('YouTube', 'social', 'youtube', 'yt', 'youtube.com', 'youtu.be');
alias('TikTok', 'social', 'tiktok', 'tiktok.com');
alias('Pinterest', 'social', 'pinterest', 'pin', 'pinterest.com');
alias('Threads', 'social', 'threads', 'threads.net');
alias('Bluesky', 'social', 'bluesky', 'bsky', 'bsky.app');
alias('Mastodon', 'social', 'mastodon');
alias('Lemmy', 'social', 'lemmy');
alias('Lobsters', 'social', 'lobsters', 'lobste.rs');
alias('Hacker News', 'social', 'hackernews', 'hacker-news', 'hn', 'ycombinator', 'news.ycombinator.com');
alias('Product Hunt', 'social', 'producthunt', 'product-hunt', 'ph', 'producthunt.com');
alias('Indie Hackers', 'social', 'indiehackers', 'indie-hackers', 'ih', 'indiehackers.com');
alias('Peerlist', 'social', 'peerlist', 'peerlist.io');
alias('Quora', 'social', 'quora', 'quora.com');
alias('Discord', 'social', 'discord');
alias('Telegram', 'social', 'telegram', 'tg');
alias('WhatsApp', 'social', 'whatsapp', 'wa');
alias('Slack', 'social', 'slack');
alias('Microsoft Teams', 'social', 'teams', 'msteams');
alias('Signal', 'social', 'signal');
alias('Viber', 'social', 'viber');
alias('LINE', 'social', 'line');
alias('WeChat', 'social', 'wechat');
alias('KakaoTalk', 'social', 'kakaotalk', 'kakao');
alias('VK', 'social', 'vk');
alias('Tumblr', 'social', 'tumblr');
alias('Twitch', 'social', 'twitch');
alias('Vimeo', 'social', 'vimeo');
alias('Spotify', 'social', 'spotify');
alias('Snapchat', 'social', 'snapchat', 'snap');
alias('Stack Overflow', 'social', 'stackoverflow');
alias('GitHub', 'social', 'github', 'gh');
alias('GitLab', 'social', 'gitlab');
alias('DEV', 'social', 'devto', 'dev.to', 'dev');
alias('Hashnode', 'social', 'hashnode');
alias('Medium', 'social', 'medium', 'medium.com');
alias('Linktree', 'social', 'linktree', 'linktr.ee');
alias('Google', 'search', 'google', 'google.com');
alias('Bing', 'search', 'bing', 'bing.com');
alias('DuckDuckGo', 'search', 'duckduckgo', 'ddg');
alias('Yahoo', 'search', 'yahoo');
alias('Yandex', 'search', 'yandex');
alias('Baidu', 'search', 'baidu');
alias('Ecosia', 'search', 'ecosia');
alias('Brave Search', 'search', 'brave');
alias('Newsletter', 'email', 'newsletter', 'email', 'mail');
alias('Gmail', 'email', 'gmail');
alias('Outlook', 'email', 'outlook');
alias('Substack', 'email', 'substack');
alias('beehiiv', 'email', 'beehiiv');
alias('Mailchimp', 'email', 'mailchimp');
alias('Kit', 'email', 'kit', 'convertkit');
alias('Buttondown', 'email', 'buttondown');
alias('MailerLite', 'email', 'mailerlite');
alias('HubSpot', 'email', 'hubspot');
alias('Klaviyo', 'email', 'klaviyo');
alias('SendGrid', 'email', 'sendgrid');
alias('Brevo', 'email', 'brevo');

/** Canonical display name for a utm_source value (or the value itself). */
export function canonicalSource(src: string): string {
  return SOURCE_ALIASES[src.toLowerCase().trim()]?.[0] ?? src.trim();
}

export interface Utm {
  source?: string;
  medium?: string;
  campaign?: string;
  term?: string;
  content?: string;
}

export interface TrafficInput {
  referrer?: string | null;
  pageHost: string;
  utm: Utm;
  /** click id found on the link */
  click?: ClickHint | null;
  /** affiliate partner code or network found on the link */
  affiliate?: string;
  /** the visitor's user agent, to spot in-app browsers */
  ua?: string;
  /**
   * What the user agent said about an in-app browser, read already: a recorded visit (the flight recorder)
   * keeps this and never the browser string. null: not an in-app browser. Used only when there is no ua.
   */
  app?: { name: string; kind: SourceKind } | null;
  /** set by the tracker for in-app browsers that only the page itself can detect (Telegram) */
  inApp?: string;
  /** the exact words the link pointed at (a #:~:text= link), read by the tracker */
  pointed?: string;
  /** the page was reloaded or brought back by the browser (a tab left open), as the tracker saw it */
  reopened?: boolean;
  /**
   * a link on another website opened the page and hides which one: the browser's own word, heard by the
   * site's server
   */
  sent?: boolean;
}

export interface Traffic {
  channel: Channel;
  /** human-friendly source name: "Google", "ChatGPT", "Reddit", or a host / utm_source */
  source: string;
  /** AI engine name when channel = ai_search, else '' */
  aiEngine: string;
  referrerHost: string;
  referrerPath: string;
  /** how we know */
  via: SourceVia;
}

export function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/^m\./, '')
    .replace(/^l\./, '')
    .replace(/^lm\./, '');
}

function match(host: string, list: Array<[RegExp, string]>): string | null {
  for (const [re, name] of list) if (re.test(host)) return name;
  return null;
}

export function aiEngineForHost(host: string): string | null {
  for (const [h, name] of AI_HOSTS) if (host === h || host.endsWith('.' + h)) return name;
  return null;
}

function isPassThrough(host: string, path: string): boolean {
  if (host === 'github.com' && /^\/(login|sessions)\b/.test(path)) return true;
  return PASS_THROUGH.some((re) => re.test(host));
}

/**
 * Decide which marketing channel a visit came from. Order matters: AI > paid > email > search > social >
 * referral.
 */
export function classifyTraffic(input: TrafficInput): Traffic {
  let referrerHost = '';
  let referrerPath = '';
  let app: [string, SourceKind] | undefined;
  let isApp = false;
  if (input.referrer) {
    try {
      const r = new URL(input.referrer);
      if (r.protocol === 'http:' || r.protocol === 'https:') {
        referrerHost = normalizeHost(r.hostname);
        referrerPath = r.pathname.slice(0, 300);
      } else if (r.protocol === 'android-app:') {
        referrerHost = r.hostname.toLowerCase();
        app = ANDROID_APPS[referrerHost];
        isApp = true;
      }
    } catch {}
  }
  const pageHost = normalizeHost(input.pageHost);
  const src = (input.utm.source || '').toLowerCase().trim();
  const med = (input.utm.medium || '').toLowerCase().trim();
  const tagged = Boolean(src || med || input.utm.campaign);

  // Same-site navigation, or coming back from a payment or sign-in page.
  if (!src && referrerHost && !isApp && (referrerHost === pageHost || isPassThrough(referrerHost, referrerPath))) {
    return { channel: 'internal', source: '', aiEngine: '', referrerHost, referrerPath, via: '' };
  }

  // With no referrer and no tag, the app the visitor is in tells us where the link was.
  const named =
    !referrerHost && !src
      ? input.inApp
        ? { name: input.inApp, kind: 'social' as SourceKind }
        : input.ua
          ? inAppBrowser(input.ua)
          : (input.app ?? null)
      : null;
  const click = input.click ?? null;
  const clickNames =
    !referrerHost && !src && !named && (click?.kind === 'social' || click?.kind === 'email' || click?.kind === 'search')
      ? click
      : null;

  const via: SourceVia = tagged
    ? 'tag'
    : isApp
      ? 'app'
      : referrerHost
        ? 'referrer'
        : named
          ? 'in_app'
          : click
            ? 'click_id'
            : '';
  const done = (channel: Channel, source: string, aiEngine = ''): Traffic => ({
    channel,
    source,
    aiEngine,
    referrerHost,
    referrerPath,
    via,
  });

  // 1) AI search: referrer host, the AI app on a phone, or utm_source set by the AI tool (its name, or its address).
  const aiFromHost = referrerHost && !isApp ? aiEngineForHost(referrerHost) : null;
  const aiFromApp = isApp ? (AI_ANDROID_APPS[referrerHost] ?? null) : null;
  const aiFromUtm = src
    ? (AI_UTM.find(([re]) => re.test(src))?.[1] ?? AI_HOSTS.find(([h]) => src === h || src === `www.${h}`)?.[1] ?? null)
    : null;
  const ai = aiFromHost ?? aiFromApp ?? aiFromUtm;
  if (ai) return done('ai_search', ai, ai);

  // Google's AI answers (AI Mode, AI Overviews) link to the exact words they quote, and so do its highlighted
  // answers. Google itself only ever sends its own address, so those words are the one sign the click came
  // from an answer.
  const fromGoogle =
    (referrerHost && !isApp && /^google\.[a-z.]+$/.test(referrerHost)) ||
    app?.[0] === 'Google app' ||
    named?.name === 'Google app';
  const adClick =
    click !== null &&
    click.kind !== 'social' &&
    click.kind !== 'email' &&
    click.kind !== 'search' &&
    click.kind !== 'ai';
  if (input.pointed && fromGoogle && !tagged && !adClick) return done('ai_search', 'Google AI', 'Google AI');
  // Google's own mark says it outright, also when the browser hides where the click was. An address copied
  // with the mark and posted somewhere is that place's visit.
  if (click?.kind === 'ai' && (fromGoogle || (!referrerHost && !src && !named)))
    return done('ai_search', 'Google AI', 'Google AI');

  const web = referrerHost && !isApp ? referrerHost : '';
  const googleApp = web ? GOOGLE_APPS[/^([a-z]+)\.google\.[a-z.]+$/.exec(web)?.[1] ?? ''] : undefined;
  const searchName = app?.[1] === 'search' ? app[0] : web ? match(web, SEARCH_HOSTS) : null;
  const socialName = app?.[1] === 'social' ? app[0] : web ? match(web, SOCIAL_HOSTS) : null;
  const emailName = app?.[1] === 'email' ? app[0] : web ? match(web, EMAIL_HOSTS) : null;
  const referralName = web ? (googleApp ?? match(web, REFERRAL_HOSTS)) : null;

  const known = src ? SOURCE_ALIASES[src] : undefined;
  const srcSearch = src
    ? known?.[1] === 'search'
      ? known[0]
      : known
        ? null
        : (match(src, SEARCH_HOSTS) ?? (/(google|bing|duckduckgo|yahoo|yandex|baidu)/.test(src) ? cap(src) : null))
    : null;
  const srcSocial = src
    ? known?.[1] === 'social'
      ? known[0]
      : known
        ? null
        : (match(src, SOCIAL_HOSTS) ??
          (/(facebook|instagram|twitter|linkedin|reddit|youtube|tiktok|pinterest|threads)/.test(src) ? cap(src) : null))
    : null;
  const srcEmail = known?.[1] === 'email' ? known[0] : null;
  const sourceName = src
    ? (srcSearch ?? srcSocial ?? srcEmail ?? input.utm.source!.trim())
    : (searchName ?? socialName ?? emailName ?? referralName ?? referrerHost ?? '') || (named?.name ?? '');

  // 2) Paid traffic (utm_medium or click ids).
  const paidMedium = /^(cpc|ppc|paid|paidsearch|paid[-_ ]search|sem|search[-_ ]ads?)$/.test(med);
  const paidSocialMedium = /^(paidsocial|paid[-_ ]social|social[-_ ]paid|social[-_ ]ads?|paid[-_ ]?meta)$/.test(med);
  if (paidSocialMedium || click?.kind === 'paid_social' || (paidMedium && (srcSocial || socialName))) {
    return done('paid_social', sourceName || (click?.kind === 'paid_social' ? click.name : 'Paid Social'));
  }
  if (paidMedium || click?.kind === 'paid_search') {
    return done('paid_search', sourceName || (click?.kind === 'paid_search' ? click.name : 'Paid'));
  }
  if (/^(display|banner|cpm|programmatic)$/.test(med) || click?.kind === 'display' || (web && AD_HOSTS.test(web))) {
    return done(
      'display',
      web && AD_HOSTS.test(web) ? 'Google Display' : sourceName || (click?.kind === 'display' ? click.name : 'Display'),
    );
  }
  if (/^(affiliate|affiliates|partner|referral[-_ ]?program)$/.test(med) || input.affiliate) {
    return done('affiliate', input.affiliate ? `Affiliate · ${input.affiliate}` : sourceName || 'Affiliate');
  }

  // 3) Offline: QR codes, print, events.
  if (/^(qr|qr[-_ ]?code|print|offline|flyer|poster|ooh|event|packaging)$/.test(med)) {
    return done('offline', sourceName || 'Offline');
  }

  // 4) Email.
  if (
    /^(e-?mail|newsletter)$/.test(med) ||
    /newsletter/.test(src) ||
    srcEmail ||
    (emailName && !srcSocial && !srcSearch) ||
    clickNames?.kind === 'email'
  ) {
    return done('email', sourceName || clickNames?.name || 'Email');
  }

  // 5) Organic search & social (utm_medium=video counts as social).
  if (searchName || srcSearch || /^organic$/.test(med) || named?.kind === 'search' || clickNames?.kind === 'search') {
    return done('organic_search', srcSearch ?? searchName ?? (sourceName || clickNames?.name || ''));
  }
  if (
    socialName ||
    srcSocial ||
    /^(social|social[-_ ]?media|sm|video|community)$/.test(med) ||
    named?.kind === 'social' ||
    clickNames?.kind === 'social'
  ) {
    return done('organic_social', srcSocial ?? socialName ?? (sourceName || clickNames?.name || ''));
  }

  // 6) Anything else with a referrer or utm_source is a referral.
  if (referrerHost || src) {
    return done('referral', sourceName);
  }
  // Nothing says where they were. One thing can still be known: the page wasn't newly arrived at, it was a
  // tab left open and reloaded, or brought back when the browser started. That is not somebody typing the
  // address. Nor is a link on a website that keeps its name to itself: somebody was sent here, and only the
  // "by whom" is lost.
  return { ...done('direct', 'Direct'), via: input.reopened ? 'reopen' : input.sent ? 'sent' : via };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Query keys whose value readCampaign reads; every other key matters only by being there. */
const VALUE_KEYS = new Set([
  'via',
  'ref',
  'source',
  'googsrc',
  ...['source', 'medium', 'campaign', 'term', 'content'].map((k) => `utm_${k}`),
  ...['source', 'medium', 'campaign', 'kwd', 'content'].flatMap((k) => [`mtm_${k}`, `pk_${k}`]),
  // A partner's own code; a network's click id is an id, and only its name is used.
  ...AFFILIATE_PARAMS.filter(([, network]) => network === null).map(([k]) => k),
]);

/**
 * A page address's query as the flight recorder keeps it: every key, but a value only where readCampaign
 * reads the value (tags, partner codes). Click ids and anything else are kept as their name alone, so nothing
 * that names a person is kept, and readCampaign over the result answers as it did over the whole address.
 */
export function campaignQuery(url: URL): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [k, v] of url.searchParams) {
    if (out.length >= 40) break;
    if (k.length > 40) continue;
    out.push([k, VALUE_KEYS.has(k) ? v.slice(0, 200) : '']);
  }
  return out;
}

/** Pull UTMs, click ids and affiliate codes out of a page URL. */
export function readCampaign(url: URL): { utm: Utm; click: ClickHint | null; affiliate: string; clickId: string } {
  const q = url.searchParams;
  const get = (k: string) => (q.get(k) || '').slice(0, 200) || undefined;
  // ?via= is a partner code (Rewardful, Dub), unless it names a platform: ?via=twitter.
  const via = get('via');
  const viaIsPlatform = via ? Boolean(SOURCE_ALIASES[via.toLowerCase().trim()]) : false;
  let affiliate = via && !viaIsPlatform ? via.slice(0, 40) : '';
  if (!affiliate) {
    for (const [k, network] of AFFILIATE_PARAMS) {
      const v = get(k);
      if (v) {
        affiliate = network ?? v.slice(0, 40);
        break;
      }
    }
  }
  let click: ClickHint | null = null;
  for (const [keys, hint] of CLICK_PARAMS) {
    if (keys.some((k) => q.has(k))) {
      click = hint;
      break;
    }
  }
  if ((!click || click.kind === 'search') && /^ai\b/i.test(q.get('googsrc') ?? '')) click = GOOGLE_AI;
  return {
    utm: {
      // mtm_ and pk_ are Matomo's names for the same tags.
      source:
        get('utm_source') ??
        get('mtm_source') ??
        get('pk_source') ??
        get('ref') ??
        get('source') ??
        (viaIsPlatform ? via : undefined),
      medium: get('utm_medium') ?? get('mtm_medium') ?? get('pk_medium'),
      campaign: get('utm_campaign') ?? get('mtm_campaign') ?? get('pk_campaign'),
      term: get('utm_term') ?? get('mtm_kwd') ?? get('pk_kwd'),
      content: get('utm_content') ?? get('mtm_content') ?? get('pk_content'),
    },
    click,
    affiliate,
    /** RankTape tracked-link click id (added by our short-link redirect) */
    clickId: (q.get('rt_c') || '').slice(0, 40),
  };
}
