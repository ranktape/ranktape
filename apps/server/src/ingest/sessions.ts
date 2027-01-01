import { config } from '../config';
import { kvGet, kvSet } from '../db/app';

export interface SessionAttrs {
  entry_path: string;
  channel: string;
  source: string;
  ai_engine: string;
  referrer_host: string;
  referrer_path: string;
  via: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  link_id: string;
  click_id: string;
  user_id: string;
}

interface Session {
  id: string;
  last: number;
  started: number;
  attrs: SessionAttrs;
  pageviews: number;
}

export class SessionStore {
  private map = new Map<string, Session>();

  constructor(private timeoutMs = config.sessionTimeoutMs) {
    setInterval(() => this.sweep(), 60_000).unref?.();
  }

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

  end(key: string): void {
    this.map.delete(key);
  }

  peek(key: string, now: number): Session | null {
    const s = this.map.get(key);
    return s && now - s.last < this.timeoutMs ? s : null;
  }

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

  async restore(now = Date.now()): Promise<number> {
    const saved = await kvGet<{ at: number; items: Array<[string, Session]> }>('sessions');
    if (!saved || now - saved.at > this.timeoutMs) return 0;
    let n = 0;
    for (const [k, s] of saved.items) {
      if (now - s.last < this.timeoutMs && !this.map.has(k)) {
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
