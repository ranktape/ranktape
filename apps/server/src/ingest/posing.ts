import { normalizeHost } from '@ranktape/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';
import { farmOf } from '../lib/networks';

/**
 * Robots that say they are a person. The ones that give their name are read off the browser's own line
 * (packages/shared/src/bots.ts); these give a person's. No single sign is proof (people do sit behind a VPN
 * in a server farm, or keep their clock on UTC), so signs add up, and a visitor is turned away only at 100. A
 * program found driving the browser is proof alone.
 *
 * Every hit is judged from what it carries and where it came from; nothing about the visitor is kept.
 */
export const SIGNS = {
  /** a program drives the browser: it says so, or left its tools lying in the page */
  driven: 100,
  /** the address belongs to a place full of rented servers (lib/networks.ts) */
  farm: 60,
  /** the clock stands on UTC, as on a rented server; Firefox says that for everyone who asks it for privacy */
  utc: 40,
  /** a browser with no language */
  mute: 40,
  /** a computer's Chrome more than three years old, though it updates itself: a line somebody copied once */
  old: 40,
  /** a page view our tag didn't number: something else wrote it */
  loose: 40,
  /** the browser says one version in its line and another in its own list: a line it borrowed */
  mask: 60,
  /** a computer's screen of 800 by 600: what a browser without a screen says it has */
  tiny: 40,
  /** the mouse moved in ten steps of the same length, as a program draws a line */
  ruler: 60,
} as const;
export type Sign = keyof typeof SIGNS;
const ENOUGH = 100;

/** The tag's number, bit by bit. */
export const DRIVEN = 1;
export const UTC = 2;
export const MUTE = 4;
export const HAND = 8;
export const MASK = 16;
export const TINY = 32;
export const RULER = 64;

const CHROME = { version: 143, at: Date.UTC(2025, 11, 2), every: 28 * 86_400_000, behind: 40 };
const LAST_ONES = new Set([87, 103, 109, 116, 128, 138]);
export function oldChrome(ua: string, now: number): boolean {
  const v = Number(/\(KHTML, like Gecko\) Chrome\/(\d+)\.[\d.]+ Safari\/[\d.]+$/.exec(ua)?.[1] ?? 0);
  if (!v || !/Windows NT 10\.0|Macintosh|X11; Linux x86_64/.test(ua) || LAST_ONES.has(v)) return false;
  return v < CHROME.version + Math.floor((now - CHROME.at) / CHROME.every) - CHROME.behind;
}

const SPAM = new Set(
  readFileSync(join(import.meta.dir, 'spam-links.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith('#')),
);
/** A website known for sending robots, or any part of one ("free.example.xyz"). */
export function spamHost(host: string): boolean {
  for (let h = normalizeHost(host); h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (SPAM.has(h)) return true;
  return false;
}
function spamLink(from: string, to: string): boolean {
  try {
    const host = new URL(from).hostname;
    return normalizeHost(host) !== normalizeHost(to) && spamHost(host);
  } catch {
    return false;
  }
}

export interface Seen {
  ua: string;
  ip: string;
  now: number;
  /** the page's own host: a site is never spam to itself */
  host: string;
  /** the tag's signs (TrackPayload.h) */
  h?: unknown;
  pageview: boolean;
  /** the page view carries the tag's own number */
  numbered: boolean;
  referrer?: string;
}

export function signsOf(s: Seen): Sign[] {
  const h = typeof s.h === 'number' && Number.isInteger(s.h) && s.h > 0 ? s.h : 0;
  const hand = (h & HAND) !== 0;
  const signs: Array<Sign | false> = [
    (h & DRIVEN) !== 0 && 'driven',
    farmOf(s.ip) !== null && 'farm',
    (h & UTC) !== 0 && !hand && !/Firefox\//.test(s.ua) && 'utc',
    (h & MUTE) !== 0 && !hand && 'mute',
    oldChrome(s.ua, s.now) && 'old',
    s.pageview && !s.numbered && 'loose',
    (h & MASK) !== 0 && 'mask',
    (h & TINY) !== 0 && 'tiny',
    (h & RULER) !== 0 && 'ruler',
  ];
  return signs.filter((x): x is Sign => x !== false);
}

/** Enough to be sure of. */
const sureOf = (signs: Sign[]): boolean => signs.reduce((sum, x) => sum + SIGNS[x], 0) >= ENOUGH;

/** Why this hit isn't a person's, or null when it may be. */
export function posing(s: Seen): 'posing' | 'spam' | null {
  if (!config.keepRobotsOut) return null;
  if (s.pageview && s.referrer && spamLink(s.referrer, s.host)) return 'spam';
  return sureOf(signsOf(s)) ? 'posing' : null;
}
