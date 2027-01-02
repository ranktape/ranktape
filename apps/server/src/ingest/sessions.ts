import { config } from '../config';
import { kvGet, kvSet } from '../db/app';

/** Attribution that belongs to the whole session (copied onto every row of the session). */
export interface SessionAttrs {
  entry_path: string;
  channel: string;
  source: string;
  ai_engine: string;
  referrer_host: string;
  referrer_path: string;
  /**
   * how we know the source: link, tag, referrer, app, in_app, click_id. With no source: reopen (a tab left
   * open)
   */
  via: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  /** tracked link that started this session ('' if none) */
  link_id: string;
  click_id: string;
  /** the customer's own user id once ranktape.identify() was called */
  user_id: string;
}

interface Session {
  id: string;
  last: number;
  started: number;
  attrs: SessionAttrs;
  pageviews: number;
}

/**
 * Server-side sessions, kept in memory: no cookies needed. A session ends after 30 minutes without activity.
 * Open sessions are saved on shutdown, after the visits themselves (stopping.ts), so a restart or deploy
 * doesn't split visits.
 */
export class SessionStore {
  private map = new Map<string, Session>();

  constructor(private timeoutMs = config.sessionTimeoutMs) {
    setInterval(() => this.sweep(), 60_000).unref?.();
  }

  /**
   * Find or start a session. A new session takes its attribution from `attrs()`, which is only computed when
   * needed.
   */
  touch(
    key: string,
    now: number,
    attrs: () => SessionAttrs,
    isPageview = false,
  ): { id: string; attrs: SessionAttrs; isNew: boolean; started: number; pageviews: number } {
    const s = this.map.get(key);
    if (s && now - s.last < this.timeoutMs) {
      s.last = Math.max(s.last, now);
      if (isPageview) s.pageviews++;
      return { id: s.id, attrs: s.attrs, isNew: false, started: s.started, pageviews: s.pageviews };
    }
    const fresh: Session = {
      id: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
      last: now,
      started: now,
      attrs: attrs(),
      pageviews: isPageview ? 1 : 0,
    };
    this.map.set(key, fresh);
    return { id: fresh.id, attrs: fresh.attrs, isNew: true, started: now, pageviews: fresh.pageviews };
  }

  /** End a session now. The next hit from this visitor starts a new one. */
  end(key: string): void {
    this.map.delete(key);
  }

  /** An active session, without starting one. */
  peek(key: string, now: number): Session | null {
    const s = this.map.get(key);
    return s && now - s.last < this.timeoutMs ? s : null;
  }

  /** Keep a session alive (live pings) without creating one. */
  keepAlive(key: string, now: number): Session | null {
    const s = this.peek(key, now);
    if (s) s.last = Math.max(s.last, now);
    return s;
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  private sweep(now = Date.now()): void {
    const cutoff = now - this.timeoutMs;
    for (const [k, s] of this.map) if (s.last < cutoff) this.map.delete(k);
  }

  async save(now = Date.now()): Promise<void> {
    this.sweep(now);
    await kvSet('sessions', { at: now, items: [...this.map] });
  }

  /** Restore sessions saved by a previous process (if recent enough). */
  async restore(now = Date.now()): Promise<number> {
    const saved = await kvGet<{ at: number; items: Array<[string, Session]> }>('sessions');
    if (!saved || now - saved.at > this.timeoutMs) return 0;
    let n = 0;
    for (const [k, s] of saved.items) {
      if (now - s.last < this.timeoutMs && !this.map.has(k)) {
        // Older snapshots may miss newer fields.
        const a = s.attrs as Partial<Session['attrs']>;
        a.link_id ??= '';
        a.click_id ??= '';
        a.user_id ??= '';
        s.started ??= s.last;
        s.pageviews ??= 1;
        this.map.set(k, s);
        n++;
      }
    }
    return n;
  }
}
