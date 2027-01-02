/**
 * What we know about each place people share links: how to tag the link so it lands in the right channel (in
 * RankTape *and* in Google Analytics 4), which link style works there, and short, honest tips. This is what
 * makes "type where you'll post → get the right link" work.
 *
 * GA4 note: utm_medium "social" → Organic Social, "email" → Email, "cpc" → Paid Search, "paid-social" → Paid
 * Social, "video" → Organic Video, "referral" → Referral, "affiliate" → Affiliates.
 */
export type LinkStyle =
  /** full URL with UTM tags (best where short links look spammy) */
  | 'full'
  /** our short link (counts every click; best for bios, print, chat apps) */
  | 'short'
  /** clean URL with just ?ref=… (communities that dislike tracking tags) */
  | 'ref';

interface Placement {
  id: string;
  label: string;
  re: RegExp;
}

export interface Platform {
  id: string;
  name: string;
  /** detection, run on lower-cased text */
  re: RegExp;
  source: string;
  medium: string;
  paidMedium?: string;
  style: LinkStyle;
  /** does this place usually tell the website where the visitor came from? */
  sendsReferrer: 'yes' | 'sometimes' | 'no';
  placements?: Placement[];
  tips: string[];
  group:
    | 'Communities'
    | 'Social'
    | 'Video'
    | 'Messaging'
    | 'Email'
    | 'Launch'
    | 'Directories'
    | 'Search & maps'
    | 'Ads'
    | 'Offline'
    | 'Other';
}

const P = (id: string, label: string, re: RegExp): Placement => ({ id, label, re });

export const PLATFORMS: Platform[] = [
  // ads first: "facebook ads" must not become organic Facebook
  {
    id: 'google-ads',
    name: 'Google Ads',
    group: 'Ads',
    re: /\b(google|youtube) ?ads?\b|\badwords\b|\bsearch ads?\b|\bppc\b/,
    source: 'google',
    medium: 'cpc',
    style: 'full',
    sendsReferrer: 'yes',
    tips: [
      'Keep Google Ads auto-tagging on (it adds gclid); these tags add campaign names on top.',
      'Paste the tags into the Final URL suffix so every ad gets them.',
    ],
  },
  {
    id: 'meta-ads',
    name: 'Meta Ads',
    group: 'Ads',
    re: /\b(facebook|fb|meta|instagram|ig|insta) ?ads?\b|\bboost(ed)? post\b/,
    source: 'facebook',
    medium: 'paid-social',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: [
      'In Ads Manager, paste the tags into "URL parameters" so they apply to every ad.',
      'Use utm_content to tell creatives apart.',
    ],
  },
  {
    id: 'linkedin-ads',
    name: 'LinkedIn Ads',
    group: 'Ads',
    re: /\blinked ?in ads?\b|\bsponsored (post|content) on linkedin\b/,
    source: 'linkedin',
    medium: 'paid-social',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: ['B2B clicks are expensive: compare revenue per click, not just clicks.'],
  },
  {
    id: 'reddit-ads',
    name: 'Reddit Ads',
    group: 'Ads',
    re: /\breddit ads?\b|\bpromoted (post )?on reddit\b/,
    source: 'reddit',
    medium: 'paid-social',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: ['Reddit users dislike ad-speak: lead with something genuinely useful.'],
  },
  {
    id: 'x-ads',
    name: 'X Ads',
    group: 'Ads',
    re: /\b(x|twitter) ads?\b|\bpromoted tweet\b/,
    source: 'x',
    medium: 'paid-social',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: [],
  },
  {
    id: 'tiktok-ads',
    name: 'TikTok Ads',
    group: 'Ads',
    re: /\btik ?tok ads?\b|\bspark ads?\b/,
    source: 'tiktok',
    medium: 'paid-social',
    style: 'full',
    sendsReferrer: 'no',
    tips: [],
  },
  {
    id: 'bing-ads',
    name: 'Microsoft Ads',
    group: 'Ads',
    re: /\b(bing|microsoft) ads?\b/,
    source: 'bing',
    medium: 'cpc',
    style: 'full',
    sendsReferrer: 'yes',
    tips: ['Microsoft Ads auto-tagging adds msclkid; keep it on.'],
  },

  // communities
  {
    id: 'reddit',
    name: 'Reddit',
    group: 'Communities',
    re: /\breddit\b|(^|\s)\/?r\/[a-z0-9_]+|\bsubreddit\b/,
    source: 'reddit',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'sometimes',
    placements: [
      P('comment', 'comment', /\b(comment|reply|answer)\b/),
      P('profile', 'profile', /\b(profile|bio)\b/),
      P('post', 'post', /\bpost\b/),
    ],
    tips: [
      "Use the full link: Reddit's spam filter is hostile to link shorteners.",
      "Read the subreddit's rules first; many remove self-promotion. Lead with help, not a pitch.",
      'The Reddit app often hides where visitors came from; this link still tracks them.',
    ],
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    group: 'Communities',
    re: /\bhacker ?news\b|\bshow hn\b|\bask hn\b|(^|\s)hn\b|\bycombinator\b/,
    source: 'hackernews',
    medium: 'social',
    style: 'ref',
    sendsReferrer: 'yes',
    placements: [P('show-hn', 'Show HN', /\bshow hn\b/), P('comment', 'comment', /\b(comment|reply)\b/)],
    tips: [
      'HN already tells us visitors came from HN, so a clean link with ?ref=hackernews is enough.',
      "Never ask for upvotes; it breaks HN's rules. Be there to answer comments.",
    ],
  },
  {
    id: 'indiehackers',
    name: 'Indie Hackers',
    group: 'Communities',
    re: /\bindie ?hackers\b|(^|\s)ih\b/,
    source: 'indiehackers',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'yes',
    placements: [
      P('post', 'post', /\bpost\b/),
      P('comment', 'comment', /\bcomment\b/),
      P('product', 'product page', /\bproduct page\b/),
    ],
    tips: ['Share real numbers and lessons; build-in-public posts travel furthest.'],
  },
  {
    id: 'peerlist',
    name: 'Peerlist',
    group: 'Communities',
    re: /\bpeerlist\b/,
    source: 'peerlist',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'yes',
    placements: [P('launchpad', 'Launchpad', /\blaunch ?pad\b/), P('post', 'post', /\bpost\b/)],
    tips: ["Peerlist's weekly Launchpad is popular with Indian makers."],
  },
  {
    id: 'devto',
    name: 'DEV',
    group: 'Communities',
    re: /\bdev\.to\b|\bdevto\b|\bdev community\b/,
    source: 'devto',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'yes',
    tips: ['Tutorials beat announcements on DEV.'],
  },
  {
    id: 'hashnode',
    name: 'Hashnode',
    group: 'Communities',
    re: /\bhashnode\b/,
    source: 'hashnode',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: [],
  },
  {
    id: 'medium',
    name: 'Medium',
    group: 'Communities',
    re: /\bmedium(\.com)? (post|article|story|blog)\b|\bon medium\b/,
    source: 'medium',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: ['Set the canonical link to your own post so Google credits your site.'],
  },
  {
    id: 'quora',
    name: 'Quora',
    group: 'Communities',
    re: /\bquora\b/,
    source: 'quora',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'yes',
    placements: [P('answer', 'answer', /\banswer\b/), P('space', 'space', /\bspace\b/)],
    tips: ['Answer the question fully first; put the link where it genuinely helps.'],
  },
  {
    id: 'github',
    name: 'GitHub',
    group: 'Communities',
    re: /\bgithub\b|\breadme\b/,
    source: 'github',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    placements: [
      P('readme', 'README', /\breadme\b/),
      P('release', 'release notes', /\brelease\b/),
      P('profile', 'profile', /\bprofile\b/),
    ],
    tips: [],
  },
  {
    id: 'stackoverflow',
    name: 'Stack Overflow',
    group: 'Communities',
    re: /\bstack ?overflow\b/,
    source: 'stackoverflow',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: ['Stack Overflow requires you to disclose that it is your product.'],
  },

  // social
  {
    id: 'x',
    name: 'X (Twitter)',
    group: 'Social',
    re: /\btwitter\b|\btweet\b|\bx\.com\b|(^|\s)x( |$)|\bon x\b|\bx (post|thread|bio|reply)\b/,
    source: 'x',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'yes',
    placements: [
      P('thread', 'thread', /\bthread\b/),
      P('reply', 'reply', /\b(reply|replies)\b/),
      P('bio', 'bio', /\bbio\b|\bprofile\b/),
      P('pinned', 'pinned post', /\bpinned\b/),
      P('post', 'post', /\b(post|tweet)\b/),
    ],
    tips: [
      'X shortens every link to 23 characters anyway; our short link adds exact click counts.',
      'Posts with links often reach fewer people; many creators put the link in the first reply.',
    ],
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    group: 'Social',
    re: /\blinked ?in\b/,
    source: 'linkedin',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'sometimes',
    placements: [
      P('comment', 'first comment', /\bcomment\b/),
      P('featured', 'Featured section', /\bfeatured\b|\bprofile\b/),
      P('article', 'article', /\barticle\b/),
      P('newsletter', 'newsletter', /\bnewsletter\b/),
      P('post', 'post', /\bpost\b/),
    ],
    tips: ['LinkedIn tends to show posts with outside links to fewer people; many put the link in the first comment.'],
  },
  {
    id: 'instagram',
    name: 'Instagram',
    group: 'Social',
    re: /\binstagram\b|\binsta\b|(^|\s)ig\b|\breels?\b/,
    source: 'instagram',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [
      P('bio', 'link in bio', /\bbio\b/),
      P('story', 'story link sticker', /\bstor(y|ies)\b/),
      P('reel', 'reel', /\breels?\b/),
      P('dm', 'DM', /\b(dm|direct message)\b/),
    ],
    tips: [
      'Links in captions are not clickable: use your bio or a story link sticker.',
      "Instagram's in-app browser hides the source; this link keeps it.",
    ],
  },
  {
    id: 'facebook',
    name: 'Facebook',
    group: 'Social',
    re: /\bfacebook\b|(^|\s)fb\b/,
    source: 'facebook',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'sometimes',
    placements: [
      P('group', 'group', /\bgroup\b/),
      P('page', 'page', /\bpage\b/),
      P('comment', 'comment', /\bcomment\b/),
      P('post', 'post', /\bpost\b/),
    ],
    tips: ['Facebook groups often ban links in posts; check the group rules.'],
  },
  {
    id: 'threads',
    name: 'Threads',
    group: 'Social',
    re: /\bthreads\b/,
    source: 'threads',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'sometimes',
    tips: [],
  },
  {
    id: 'bluesky',
    name: 'Bluesky',
    group: 'Social',
    re: /\bbluesky\b|\bbsky\b/,
    source: 'bluesky',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'yes',
    tips: [],
  },
  {
    id: 'mastodon',
    name: 'Mastodon',
    group: 'Social',
    re: /\bmastodon\b|\bfediverse\b/,
    source: 'mastodon',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: [],
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    group: 'Social',
    re: /\bpinterest\b|\bpins?\b/,
    source: 'pinterest',
    medium: 'social',
    style: 'full',
    sendsReferrer: 'yes',
    tips: ['Pins keep sending visitors for months: tag each pin separately to see which designs work.'],
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    group: 'Video',
    re: /\btik ?tok\b/,
    source: 'tiktok',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [P('bio', 'link in bio', /\bbio\b/)],
    tips: ['TikTok links live in your bio; a short link is easy to remember.'],
  },
  {
    id: 'youtube',
    name: 'YouTube',
    group: 'Video',
    re: /\byou ?tube\b|(^|\s)yt\b|\bshorts\b/,
    source: 'youtube',
    medium: 'video',
    style: 'short',
    sendsReferrer: 'yes',
    placements: [
      P('description', 'description', /\bdescription\b/),
      P('pinned', 'pinned comment', /\bpinned\b|\bcomment\b/),
      P('community', 'community post', /\bcommunity\b/),
      P('shorts', 'Shorts', /\bshorts\b/),
      P('channel', 'channel links', /\bchannel\b|\babout\b/),
    ],
    tips: [
      'Put the link in the first two lines of the description so it shows above "more".',
      'Use a different link per video to see which videos bring buyers.',
    ],
  },

  // messaging
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    group: 'Messaging',
    re: /\bwhats ?app\b|(^|\s)wa\b/,
    source: 'whatsapp',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [
      P('status', 'status', /\bstatus\b/),
      P('channel', 'channel', /\bchannel\b/),
      P('group', 'group', /\bgroups?\b/),
      P('dm', 'chat', /\b(dm|chat|message)\b/),
    ],
    tips: [
      'WhatsApp sends no referrer: without this link, these visitors look like "Direct".',
      'Only share in groups you belong to, once, with context.',
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    group: 'Messaging',
    re: /\btelegram\b|(^|\s)tg\b/,
    source: 'telegram',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [P('channel', 'channel', /\bchannel\b/), P('group', 'group', /\bgroups?\b/)],
    tips: ['Telegram usually sends no referrer; this link keeps the source.'],
  },
  {
    id: 'discord',
    name: 'Discord',
    group: 'Messaging',
    re: /\bdiscord\b/,
    source: 'discord',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [P('channel', 'channel', /#[a-z0-9_-]+|\bchannel\b/), P('server', 'server', /\bserver\b/)],
    tips: ['Discord shows a preview of the link; the preview is not counted as a click.'],
  },
  {
    id: 'slack',
    name: 'Slack',
    group: 'Messaging',
    re: /\bslack\b/,
    source: 'slack',
    medium: 'social',
    style: 'short',
    sendsReferrer: 'no',
    placements: [P('channel', 'channel', /#[a-z0-9_-]+|\bchannel\b/)],
    tips: ['Slack link previews are not counted as clicks.'],
  },
  {
    id: 'sms',
    name: 'SMS',
    group: 'Messaging',
    re: /\bsms\b|\btext message\b/,
    source: 'sms',
    medium: 'sms',
    style: 'short',
    sendsReferrer: 'no',
    tips: ['Short links save characters in text messages.'],
  },

  // email
  {
    id: 'email-signature',
    name: 'Email signature',
    group: 'Email',
    re: /\b(email|mail) signature\b|\bsignature\b/,
    source: 'email-signature',
    medium: 'email',
    style: 'short',
    sendsReferrer: 'no',
    tips: ['Every email you send becomes a tiny ad; this shows how many people click it.'],
  },
  {
    id: 'outreach',
    name: 'Cold email',
    group: 'Email',
    re: /\bcold (email|outreach)\b|\boutreach\b/,
    source: 'outreach',
    medium: 'email',
    style: 'full',
    sendsReferrer: 'no',
    tips: ['Short links in cold emails can hurt deliverability; use the full link.'],
  },
  {
    id: 'newsletter',
    name: 'Newsletter',
    group: 'Email',
    re: /\bnewsletter\b|\bsubstack\b|\bbeehiiv\b|\bmailchimp\b|\bconvertkit\b|\bbuttondown\b|\bemail (blast|campaign)\b|\bemail\b/,
    source: 'newsletter',
    medium: 'email',
    style: 'full',
    sendsReferrer: 'no',
    placements: [
      P('header', 'top of email', /\b(header|top)\b/),
      P('footer', 'footer', /\b(footer|bottom)\b/),
      P('ps', 'P.S.', /\bp\.?s\.?\b/),
      P('button', 'button', /\bbutton\b|\bcta\b/),
    ],
    tips: [
      'Use one link per spot (top, button, P.S.) to learn which spot people click.',
      'Email apps hide the source; these tags keep it.',
    ],
  },

  // launches & directories
  {
    id: 'producthunt',
    name: 'Product Hunt',
    group: 'Launch',
    re: /\bproduct ?hunt\b|(^|\s)ph\b/,
    source: 'producthunt',
    medium: 'social',
    style: 'ref',
    sendsReferrer: 'yes',
    placements: [
      P('maker-comment', 'maker comment', /\bmaker\b|\bcomment\b/),
      P('launch', 'launch page', /\blaunch\b/),
    ],
    tips: [
      'Product Hunt adds ?ref=producthunt to your website link automatically.',
      'A launch is a one-day spike: have your follow-up email ready for signups.',
    ],
  },
  {
    id: 'betalist',
    name: 'BetaList',
    group: 'Launch',
    re: /\bbetalist\b/,
    source: 'betalist',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: [],
  },
  {
    id: 'uneed',
    name: 'Uneed',
    group: 'Launch',
    re: /\buneed\b/,
    source: 'uneed',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: [],
  },
  {
    id: 'directory',
    name: 'Directory listing',
    group: 'Directories',
    re: /\b(alternativeto|saashub|g2|capterra|crunchbase|futurepedia|there'?s an ai for that|theresanaiforthat|tinylaunch|microlaunch|devhunt|directory|listing)\b/,
    source: 'directory',
    medium: 'referral',
    style: 'full',
    sendsReferrer: 'yes',
    tips: [
      'Directories send steady visitors for years; check back here monthly to see which ones bring buyers.',
      'Never buy or fake reviews.',
    ],
  },

  // search & maps
  {
    id: 'google-business',
    name: 'Google Business Profile',
    group: 'Search & maps',
    re: /\bgoogle (business|my business|maps)\b|\bgbp\b|\bgmb\b/,
    source: 'google',
    medium: 'organic',
    style: 'full',
    sendsReferrer: 'sometimes',
    placements: [
      P('website', 'website button', /\bwebsite\b/),
      P('post', 'post', /\bpost\b/),
      P('product', 'product', /\bproduct\b/),
    ],
    tips: ['Use this as the "Website" link in your profile; visits show as Google organic with a clear label.'],
  },
  {
    id: 'bing-places',
    name: 'Bing Places',
    group: 'Search & maps',
    re: /\bbing places\b/,
    source: 'bing',
    medium: 'organic',
    style: 'full',
    sendsReferrer: 'sometimes',
    tips: [],
  },

  // offline & audio
  {
    id: 'qr',
    name: 'QR code / print',
    group: 'Offline',
    re: /\bqr\b|\bflyer\b|\bposter\b|\bprint(ed)?\b|\bbusiness card\b|\bsticker\b|\bbrochure\b|\bbooth\b|\bpackaging\b|\bbanner\b|\bstandee\b/,
    source: 'print',
    medium: 'qr',
    style: 'short',
    sendsReferrer: 'no',
    placements: [
      P('flyer', 'flyer', /\bflyer\b/),
      P('poster', 'poster', /\bposter\b/),
      P('business-card', 'business card', /\bbusiness card\b/),
      P('sticker', 'sticker', /\bsticker\b/),
      P('booth', 'event booth', /\bbooth\b|\bevent\b/),
      P('packaging', 'packaging', /\bpackaging\b/),
    ],
    tips: [
      'We make a QR code for you. Print the short link under it too, for people who type.',
      'Scans are counted separately from clicks.',
    ],
  },
  {
    id: 'podcast',
    name: 'Podcast',
    group: 'Offline',
    re: /\bpodcast\b|\bshow notes\b|\bepisode\b/,
    source: 'podcast',
    medium: 'audio',
    style: 'short',
    sendsReferrer: 'no',
    tips: ['Read a short link out loud: easy to remember, and every visit is counted.'],
  },
  {
    id: 'influencer',
    name: 'Influencer / partner',
    group: 'Other',
    re: /\binfluencer\b|\bcreator\b|\baffiliate\b|\bpartner\b|\bsponsor(ed|ship)?\b|\bcollab(oration)?\b/,
    source: 'partner',
    medium: 'affiliate',
    style: 'short',
    sendsReferrer: 'sometimes',
    tips: ['Give each creator their own link: you will see who brings buyers, not just clicks.'],
  },
];

export function platformById(id: string): Platform | undefined {
  return PLATFORMS.find((p) => p.id === id);
}
