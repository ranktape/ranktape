import { config } from '../config';

interface Spot {
  visitor: string;
  at: number;
}
const MOST = 200_000;

export class Follow {
  private pages = new Map<string, Spot>();
  private spots = new Map<string, Spot[]>();
  private on = new Map<string, string>();
  private names = new Map<string, Spot>();

  constructor(private lastsMs = config.sessionTimeoutMs) {
    setInterval(() => this.sweep(Date.now()), 60_000).unref?.();
  }

  who(site: string, visitor: string, now: number, isOpen: (visitor: string) => boolean): string {
    const first = this.names.get(site + '|' + visitor);
    return first && now - first.at < this.lastsMs && isOpen(first.visitor) ? first.visitor : visitor;
  }

  find(
    site: string,
    visitor: string,
    hit: { pid?: string; from?: string; make: string },
    now: number,
    isOpen: (visitor: string) => boolean,
  ): string | null {
    const page = hit.pid ? this.pages.get(site + '|' + hit.pid) : undefined;
    let found =
      page && page.visitor !== visitor && now - page.at < this.lastsMs && isOpen(page.visitor) ? page.visitor : null;
    if (!found && hit.from !== undefined) {
      const there = (this.spots.get(site + '|' + hit.from + '|' + hit.make) ?? []).filter(
        (s) =>
          s.visitor !== visitor &&
          now - s.at < this.lastsMs &&
          this.on.get(site + '|' + s.visitor) === hit.from &&
          isOpen(s.visitor),
      );
      if (there.length === 1) found = there[0]!.visitor;
    }
    if (found) this.names.set(site + '|' + visitor, { visitor: found, at: now });
    return found;
  }

  opened(site: string, visitor: string, view: { pid?: string; path: string; make: string }, now: number): void {
    if (this.pages.size > MOST || this.spots.size > MOST) return;
    if (view.pid) this.pages.set(site + '|' + view.pid, { visitor, at: now });
    this.on.set(site + '|' + visitor, view.path);
    const key = site + '|' + view.path + '|' + view.make;
    const there = (this.spots.get(key) ?? []).filter((s) => s.visitor !== visitor && now - s.at < this.lastsMs);
    this.spots.set(key, [...there.slice(-9), { visitor, at: now }]);
  }

  private sweep(now: number): void {
    const old = (s: Spot) => now - s.at >= this.lastsMs;
    for (const [k, s] of this.pages) if (old(s)) this.pages.delete(k);
    for (const [k, s] of this.names) if (old(s)) this.names.delete(k);
    const still = new Set<string>();
    for (const [k, l] of this.spots) {
      const left = l.filter((s) => !old(s));
      if (left.length) this.spots.set(k, left);
      else this.spots.delete(k);
      for (const s of left) still.add(k.slice(0, k.indexOf('|')) + '|' + s.visitor);
    }
    for (const k of this.on.keys()) if (!still.has(k)) this.on.delete(k);
  }
}
