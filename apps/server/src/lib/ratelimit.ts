const HOUR = 3_600_000;
/**
 * More different callers than this in an hour are counted as this many: a flood must not fill the memory it
 * is stopped for.
 */
const CALLERS_MOST = 1_000;
/**
 * Who was told to wait, by limit and hour. A caller is kept as a number made from their key, never as an
 * address.
 */
const turned = new Map<string, Map<number, { n: number; who: Set<number> }>>();
function noteTurned(name: string, key: string, now: number): void {
  const hour = Math.floor(now / HOUR);
  const hours = turned.get(name) ?? new Map<number, { n: number; who: Set<number> }>();
  turned.set(name, hours);
  const at = hours.get(hour) ?? { n: 0, who: new Set<number>() };
  hours.set(hour, at);
  at.n++;
  if (at.who.size < CALLERS_MOST) at.who.add(Number(Bun.hash(key)));
  for (const h of hours.keys()) if (h <= hour - 24) hours.delete(h);
}
export interface Turned {
  /** the limit's own name below, or '' for one without */
  limit: string;
  calls: number;
  /** different people, networks or websites; 1,000 an hour at most are told apart */
  callers: number;
}
/** Every limit that made somebody wait in the last 24 hours, the busiest first. Since this server started. */
export function turnedAway(now = Date.now()): Turned[] {
  const since = Math.floor(now / HOUR) - 24;
  return [...turned]
    .map(([limit, hours]) => {
      const on = [...hours].filter(([h]) => h > since).map(([, x]) => x);
      return { limit, calls: on.reduce((s, x) => s + x.n, 0), callers: new Set(on.flatMap((x) => [...x.who])).size };
    })
    .filter((x) => x.calls > 0)
    .sort((a, b) => b.calls - a.calls);
}
/** For tests. */
export const forgetTurned = (): void => turned.clear();

/**
 * In-memory token-bucket rate limiter. We run one server process, so memory is enough. capacity = burst size;
 * refillPerSec = sustained rate.
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  /** its name in `limits` below */
  name = '';

  /**
   * The bucket's tokens at `now`. A clock that stepped back gives no tokens, never a debt that locks the key
   * out.
   */
  private refilled(b: { tokens: number; at: number }, now: number): number {
    return Math.min(this.capacity, b.tokens + (Math.max(0, now - b.at) / 1000) * this.refillPerSec);
  }

  constructor(
    private capacity: number,
    private refillPerSec: number,
  ) {
    setInterval(() => this.sweep(), 60_000).unref?.();
  }

  /** Take n tokens. Returns false when the caller is over the limit. */
  take(key: string, n = 1, now = Date.now()): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    } else {
      b.tokens = this.refilled(b, now);
      b.at = now;
    }
    if (b.tokens < n) {
      noteTurned(this.name, key, now);
      return false;
    }
    b.tokens -= n;
    return true;
  }

  /** Whether one token is there to take, without taking it. */
  has(key: string, now = Date.now()): boolean {
    const b = this.buckets.get(key);
    return !b || this.refilled(b, now) >= 1;
  }

  /** Seconds until n tokens are there (for Retry-After). */
  retryAfter(key: string, n = 1): number {
    const b = this.buckets.get(key);
    if (!b || b.tokens >= n) return 0;
    return Math.ceil((Math.min(n, this.capacity) - b.tokens) / this.refillPerSec);
  }

  private sweep(now = Date.now()): void {
    for (const [k, b] of this.buckets) {
      if (this.refilled(b, now) >= this.capacity) this.buckets.delete(k);
    }
  }
}

export const limits = {
  /** login attempts per IP */
  login: new RateLimiter(10, 10 / 60),
  /** login attempts per email address (slows password guessing across many IPs) */
  loginEmail: new RateLimiter(8, 8 / 300),
  /** sign-ups per IP */
  signup: new RateLimiter(5, 5 / 3600),
  /**
   * websites rewound without an account that nobody had asked for before, per IP: a few in a row, then one
   * every two minutes
   */
  rewind: new RateLimiter(12, 30 / 3600),
  /**
   * places on the web looked up without an account (the command line, any AI), per IP: a list at once, then
   * one every two seconds
   */
  strength: new RateLimiter(60, 0.5),
  /** and for the whole world, so the free answers never take the disk from the customers' */
  strengthAll: new RateLimiter(300, 15),
  /** "is this the file Google gave for this website?", asked by its WordPress plugin, per IP */
  proof: new RateLimiter(20, 20 / 60),
  /**
   * what people type about a thing, asked without an account, per IP: a few in a row, then one every four
   * minutes
   */
  gaps: new RateLimiter(8, 1 / 240),
  /** and for the whole world: each is thirty questions to Google's box, so at most two a minute for long */
  gapsAll: new RateLimiter(30, 1 / 30),
  /** emails we send per address (magic links, resets) */
  emailPerAddress: new RateLimiter(5, 5 / 3600),
  /** questions for a passkey, per IP: the sign-in page asks one each time it opens */
  passkeyIp: new RateLimiter(60, 1),
  /**
   * sign-in codes asked for, per IP: our mail service sends only so many a day, and one person must not use
   * them up
   */
  mailIp: new RateLimiter(20, 20 / 3600),
  /** tracker hits per IP per site: generous for offices behind one IP */
  ingestIp: new RateLimiter(600, 20),
  /** boxes of sealed recordings per IP: one visitor sends about one each 5 seconds, an office a few times that */
  recIp: new RateLimiter(240, 4),
  /** boxes per site, so one busy site can't take the memory every site's boxes share */
  recSite: new RateLimiter(2_000, 200),
  /** tracker hits per site: protects us from floods */
  ingestSite: new RateLimiter(20_000, 2_000),
  /** invitations a workspace sends by mail: a mail to anybody's address is never free */
  invites: new RateLimiter(20, 20 / 3600),
  /** websites added, per workspace: each is read once, right then. */
  addSite: new RateLimiter(120, 60 / 3600),
  /** link redirects per IP */
  redirect: new RateLimiter(120, 4),
  /** reports from a dashboard screen that failed to draw, per IP */
  screenError: new RateLimiter(10, 10 / 600),
  /** the page view drawn on the customer's own page */
  viewData: new RateLimiter(60, 1),
  /** copies of a customer's page for the live view */
  pageCopy: new RateLimiter(30, 1),
  /** public widget requests per IP */
  widget: new RateLimiter(120, 2),
  /** website icons we still have to fetch, per IP (cached icons are free) */
  iconFetch: new RateLimiter(60, 1),
  /** own tracking domain: "check now" and name changes per site (each one asks DNS and Cloudflare) */
  proxyCheck: new RateLimiter(6, 6 / 60),
  /** API (keys + dashboard) per key/user */
  api: new RateLimiter(600, 20),
  /** expensive endpoints (readiness, audit, generate) per user */
  heavy: new RateLimiter(20, 20 / 60),
  /** `ranktape connect` requests per IP */
  cliDevice: new RateLimiter(10, 10 / 600),
  /** the CLI asking whether it has been approved yet, per IP */
  cliPoll: new RateLimiter(120, 1),
  /** looking up a connect code, per IP: slows down guessing */
  cliLookup: new RateLimiter(10, 10 / 300),
  /** tests run from the dashboard, per site */
  growTest: new RateLimiter(5, 5 / 3600),
  /** blind tests an AI app starts, per site (each opens up to thirteen pages) */
  blind: new RateLimiter(20, 20 / 3600),
  /** blind tests counted on the owner's computer and sent in, per site */
  blindKeep: new RateLimiter(60, 60 / 3600),
  /** sitemap checks per site */
  growSitemap: new RateLimiter(10, 10 / 3600),
  /** "Get found" looking at the live site (a file, the home page, DNS) and maybe asking Google, per site */
  found: new RateLimiter(6, 6 / 60),
  /** "Get found" making a sitemap from scratch (it opens pages nothing has opened yet), per site */
  foundSitemap: new RateLimiter(4, 4 / 600),
  /** one-press site research, per site */
  growResearch: new RateLimiter(6, 6 / 3600),
  /** keyword lab lookups, per site */
  growLab: new RateLimiter(30, 30 / 3600),
  /** client reports made (each reads a month of everything), per site */
  clientReport: new RateLimiter(12, 24 / 3600),
  /** a client's link opened or answered, per IP: an office behind one address still fits */
  openReport: new RateLimiter(60, 120 / 3600),
  /** answers written on one report */
  replyReport: new RateLimiter(12, 24 / 3600),
  /** searches asked of Google itself, for one country or device (gsc/sift.ts), per person */
  askGoogle: new RateLimiter(12, 20 / 60),
  /** "Check Google now" for one search, bought from the site's share, per site: 10 at once, 10 an hour */
  checkGoogle: new RateLimiter(10, 10 / 3600),
  look: new RateLimiter(12, 30 / 3600),
  /** open spots for another product, or a list of keywords: each asks Google's box thirty times or more */
  spots: new RateLimiter(8, 20 / 3600),
  /**
   * An AI app introducing itself before a sign-in, per IP. Apps that run on their maker's computers (not
   * Claude, which shows us a page about itself instead) come from a few shared addresses, so this is many
   * people, not one.
   */
  oauthRegister: new RateLimiter(60, 120 / 3600),
};
for (const [name, by] of Object.entries(limits)) by.name = name;
