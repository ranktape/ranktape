/**
 * Curated, legitimate places to get real visitors. Each gets a tracked link, so RankTape shows which ones
 * actually bring visitors AND buyers. No spam, no fake traffic: follow each place's rules. Places that list
 * any new product stand in the card above it, counted.
 */
interface LaunchPlace {
  id: string;
  name: string;
  url: string;
  group: 'Communities' | 'Launch platforms' | 'Directories' | 'Local & India';
  gives: 'Spike' | 'Steady' | 'Backlink' | 'Local';
  effort: 'Low' | 'Medium';
  how: string;
  tracked?: boolean;
}

export const LAUNCH_KIT: LaunchPlace[] = [
  {
    id: 'reddit',
    name: 'Reddit',
    url: 'https://www.reddit.com',
    group: 'Communities',
    gives: 'Spike',
    effort: 'Medium',
    how: "Answer real questions in your niche subreddits. Read each subreddit's self-promotion rules; link only when it truly helps.",
  },
  {
    id: 'indiehackers',
    name: 'Indie Hackers',
    url: 'https://www.indiehackers.com',
    group: 'Communities',
    gives: 'Steady',
    effort: 'Low',
    how: 'Share milestones, numbers and lessons (build in public). Links are nofollow; the value is people and trust.',
  },
  {
    id: 'hackernews',
    name: 'Hacker News: Show HN',
    url: 'https://news.ycombinator.com/showhn.html',
    group: 'Communities',
    gives: 'Spike',
    effort: 'Medium',
    how: 'Only for something people can try right now, without signup walls. Be there to answer comments.',
  },
  {
    id: 'x',
    name: 'X (Twitter)',
    url: 'https://x.com',
    group: 'Communities',
    gives: 'Steady',
    effort: 'Low',
    how: 'Post progress with real screenshots and numbers. Reply to people asking for tools like yours.',
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    url: 'https://www.linkedin.com',
    group: 'Communities',
    gives: 'Steady',
    effort: 'Low',
    how: 'Founder-story posts work best, especially for B2B.',
  },
  {
    id: 'peerlist',
    name: 'Peerlist',
    url: 'https://peerlist.io',
    group: 'Communities',
    gives: 'Spike',
    effort: 'Low',
    how: 'Very popular with Indian makers. Use the weekly Launchpad.',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp / Telegram groups',
    url: 'https://web.whatsapp.com',
    group: 'Communities',
    gives: 'Spike',
    effort: 'Low',
    how: 'Only groups you genuinely belong to. Share once, with context. Never spam.',
  },
  {
    id: 'producthunt',
    name: 'Product Hunt',
    url: 'https://www.producthunt.com',
    group: 'Launch platforms',
    gives: 'Spike',
    effort: 'Medium',
    how: 'A launch-day spike, not steady growth. Prepare visuals, a short video and a launch-day plan.',
  },
  {
    id: 'betalist',
    name: 'BetaList',
    url: 'https://betalist.com',
    group: 'Launch platforms',
    gives: 'Spike',
    effort: 'Low',
    how: 'For products in beta or pre-launch; early adopters.',
  },
  {
    id: 'devhunt',
    name: 'DevHunt',
    url: 'https://devhunt.org',
    group: 'Launch platforms',
    gives: 'Spike',
    effort: 'Low',
    how: 'Only if your product is for developers.',
  },
  {
    id: 'alternativeto',
    name: 'AlternativeTo',
    url: 'https://alternativeto.net',
    group: 'Directories',
    gives: 'Steady',
    effort: 'Low',
    how: 'List yourself as an alternative to the big competitor. People searching "X alternative" find you for years.',
  },
  {
    id: 'g2',
    name: 'G2',
    url: 'https://www.g2.com',
    group: 'Directories',
    gives: 'Steady',
    effort: 'Medium',
    how: 'B2B buyers compare here. Ask real customers for honest reviews; never buy or fake reviews.',
  },
  {
    id: 'capterra',
    name: 'Capterra',
    url: 'https://www.capterra.com',
    group: 'Directories',
    gives: 'Steady',
    effort: 'Medium',
    how: 'Same as G2: real reviews only.',
  },
  {
    id: 'crunchbase',
    name: 'Crunchbase',
    url: 'https://www.crunchbase.com',
    group: 'Directories',
    gives: 'Backlink',
    effort: 'Low',
    how: 'Company profile: adds trust and a strong backlink.',
  },
  {
    id: 'google-business',
    name: 'Google Business Profile',
    url: 'https://business.google.com',
    group: 'Local & India',
    gives: 'Local',
    effort: 'Low',
    how: 'If you serve a city, this is the fastest way to appear on Google Maps. Use the tracked link as your website URL.',
  },
  {
    id: 'bing-places',
    name: 'Bing Places',
    url: 'https://www.bingplaces.com',
    group: 'Local & India',
    gives: 'Local',
    effort: 'Low',
    how: 'Import from Google Business Profile in a few clicks. Feeds Bing and Copilot.',
  },
  {
    id: 'justdial',
    name: 'Justdial',
    url: 'https://www.justdial.com',
    group: 'Local & India',
    gives: 'Local',
    effort: 'Low',
    how: 'Local search in India; free listing.',
  },
  {
    id: 'indiamart',
    name: 'IndiaMART',
    url: 'https://www.indiamart.com',
    group: 'Local & India',
    gives: 'Steady',
    effort: 'Medium',
    how: 'If you sell to businesses in India.',
  },
];

export function trackedLink(domain: string, id: string): string {
  const base = domain.endsWith('.local') ? 'http://localhost:3400' : `https://${domain}`;
  return `${base}/?utm_source=${id}&utm_medium=launch-kit&utm_campaign=launch`;
}
