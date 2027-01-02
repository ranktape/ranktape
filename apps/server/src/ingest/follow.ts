import { config } from '../config';

/**
 * One person, one name, also when their address changes under them. Without cookies a visitor is a number
 * made from their address and browser (collect.ts), so a phone that leaves the wifi in the middle of a visit
 * used to become a second person on the map, with a second animal's name.
 *
 * What gives them away is the page they come from. A hit that belongs to no open visit is followed back when
 *  - it is about a page view we gave to an open visit: the same page, so the same person; or
 *  - it opens a page from a link on this same website, and exactly one open visit, with the same browser, screen,
 *    language and country, is on the page that link is on. Two such visits, and we don't know, so nobody is joined.
 *
 * Kept in memory only, and no longer than a visit can last.
 */

interface Spot {
  visitor: string;
  at: number;
}
const MOST = 200_000;

export class Follow {
  /** the visitor each page view was given to */
  private pages = new Map<string, Spot>();
  /** who opened this page last, with this make of browser */
  private spots = new Map<string, Spot[]>();
  /** the page each visitor is on */
  private on = new Map<string, string>();
  /** a visitor's new number, and the one they began with */
  private names = new Map<string, Spot>();

  constructor(private lastsMs = config.sessionTimeoutMs) {
    setInterval(() => this.sweep(Date.now()), 60_000).unref?.();
  }

  /** The visitor behind this number: itself, or who it was when the visit began. */
  who(site: string, visitor: string, now: number, isOpen: (visitor: string) => boolean): string {
    const first = this.names.get(site + '|' + visitor);
    return first && now - first.at < this.lastsMs && isOpen(first.visitor) ? first.visitor : visitor;
  }

  /**
   * A hit from a number with no open visit: whose visit is it part of? Null when nobody's, or when we can't
   * tell.
   */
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

  /** A page view that counted. */
  opened(site: string, visitor: string, view: { pid?: string; path: string; make: string }, now: number): void {
    if (this.pages.size > MOST || this.spots.size > MOST) return;
    if (view.pid) this.pages.set(site + '|' + view.pid, { visitor, at: now });
    this.on.set(site + '|' + visitor, view.path);
    const key = site + '|' + view.path + '|' + view.make;
    const there = (this.spots.get(key) ?? []).filter((s) => s.visitor !== visitor && now - s.at < this.lastsMs);
    // More than a few at once can't be told apart anyway.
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
