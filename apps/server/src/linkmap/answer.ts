export const KNOWN = 5_000_000;

export const isQuiet = (links: number, gives: number): boolean => links >= 200 && gives < links * 0.02;

const POSTS = new Set(
  `medium.com reddit.com quora.com x.com twitter.com linkedin.com facebook.com instagram.com threads.net threads.com tiktok.com youtube.com
  pinterest.com tumblr.com wordpress.com patreon.com ko-fi.com discord.com twitch.tv vk.com weibo.com snapchat.com producthunt.com indiehackers.com
  alternativeto.net capterra.com softwareadvice.com getapp.com yelp.com stackoverflow.com stackexchange.com disqus.com slideshare.net scribd.com
  dribbble.com behance.net bsky.app mastodon.social beacons.ai flipboard.com lobste.rs kickstarter.com gumroad.com etsy.com vimeo.com
  soundcloud.com spotify.com angel.co glassdoor.com npmjs.com note.com hackernoon.com`.split(/\s+/),
);
export const hidesLinks = (host: string, links: number, gives: number): boolean =>
  POSTS.has(host) || (links >= 200 && gives < 20);
