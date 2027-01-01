export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  private refilled(b: { tokens: number; at: number }, now: number): number {
    return Math.min(this.capacity, b.tokens + (Math.max(0, now - b.at) / 1000) * this.refillPerSec);
  }

  constructor(
    private capacity: number,
    private refillPerSec: number,
  ) {
    setInterval(() => this.sweep(), 60_000).unref?.();
  }

  take(key: string, n = 1, now = Date.now()): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    } else {
      b.tokens = this.refilled(b, now);
      b.at = now;
    }
    if (b.tokens < n) return false;
    b.tokens -= n;
    return true;
  }

  has(key: string, now = Date.now()): boolean {
    const b = this.buckets.get(key);
    return !b || this.refilled(b, now) >= 1;
  }

  retryAfter(key: string): number {
    const b = this.buckets.get(key);
    if (!b || b.tokens >= 1) return 0;
    return Math.ceil((1 - b.tokens) / this.refillPerSec);
  }

  private sweep(now = Date.now()): void {
    for (const [k, b] of this.buckets) {
      if (this.refilled(b, now) >= this.capacity) this.buckets.delete(k);
    }
  }
}

export const limits = {
  login: new RateLimiter(10, 10 / 60),
  loginEmail: new RateLimiter(8, 8 / 300),
  signup: new RateLimiter(5, 5 / 3600),
  waitlist: new RateLimiter(20, 20 / 3600),
  peek: new RateLimiter(12, 40 / 3600),
  peekSite: new RateLimiter(20, 60 / 3600),
  rewind: new RateLimiter(12, 30 / 3600),
  strength: new RateLimiter(60, 0.5),
  strengthAll: new RateLimiter(300, 15),
  proof: new RateLimiter(20, 20 / 60),
  gaps: new RateLimiter(8, 1 / 240),
  gapsAll: new RateLimiter(30, 1 / 30),
  humanRoom: new RateLimiter(10, 1 / 60),
  humanLook: new RateLimiter(60, 3),
  human: new RateLimiter(200, 10),
  humanAll: new RateLimiter(3000, 300),
  waitlistKey: new RateLimiter(30, 0.5),
  emailPerAddress: new RateLimiter(5, 5 / 3600),
  passkeyIp: new RateLimiter(60, 1),
  mailIp: new RateLimiter(20, 20 / 3600),
  ingestIp: new RateLimiter(600, 20),
  recIp: new RateLimiter(240, 4),
  recSite: new RateLimiter(2_000, 200),
  ingestSite: new RateLimiter(20_000, 2_000),
  redirect: new RateLimiter(120, 4),
  screenError: new RateLimiter(10, 10 / 600),
  viewData: new RateLimiter(60, 1),
  pageCopy: new RateLimiter(30, 1),
  widget: new RateLimiter(120, 2),
  iconFetch: new RateLimiter(60, 1),
  proxyCheck: new RateLimiter(6, 6 / 60),
  api: new RateLimiter(600, 20),
  heavy: new RateLimiter(20, 20 / 60),
  cliDevice: new RateLimiter(10, 10 / 600),
  cliPoll: new RateLimiter(120, 1),
  cliLookup: new RateLimiter(10, 10 / 300),
  growTest: new RateLimiter(5, 5 / 3600),
  blind: new RateLimiter(20, 20 / 3600),
  blindKeep: new RateLimiter(60, 60 / 3600),
  growSitemap: new RateLimiter(10, 10 / 3600),
  found: new RateLimiter(6, 6 / 60),
  foundSitemap: new RateLimiter(4, 4 / 600),
  growResearch: new RateLimiter(6, 6 / 3600),
  growLab: new RateLimiter(30, 30 / 3600),
  clientReport: new RateLimiter(12, 24 / 3600),
  openReport: new RateLimiter(60, 120 / 3600),
  replyReport: new RateLimiter(12, 24 / 3600),
  askGoogle: new RateLimiter(12, 20 / 60),
  checkGoogle: new RateLimiter(10, 10 / 3600),
  look: new RateLimiter(12, 30 / 3600),
  spots: new RateLimiter(8, 20 / 3600),
  oauthRegister: new RateLimiter(60, 120 / 3600),
  adminSignIn: new RateLimiter(6, 6 / 900),
};
