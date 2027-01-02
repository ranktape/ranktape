import { campaignQuery, inAppBrowser, type Traffic, type TrafficInput } from '@ranktape/shared';
import { config } from '../config';
import { chTime } from '../db/clickhouse';

/**
 * The flight recorder's tape: for each visit, the exact inputs the code used to decide where it came from,
 * and what it decided, with the version of the code that decided it. Any day can then be run again through
 * any version, so a disputed number is answered with the visits that moved and why.
 *
 * Kept: the referrer's address without its query (as the visit's row already has it), the page's host, the
 * page address's query keys with values only for marketing tags (campaignQuery), what the browser string said
 * about an in-app browser (never the string), the words a link pointed at, whether the page was reopened, and
 * whether a link that hides its name opened it. 35 days.
 */
export interface ArrivalRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  referrer: string;
  page_host: string;
  /** JSON: [[key, value], …] */
  query: string;
  /** JSON {name, kind} of the in-app browser the browser string named, or '' */
  app: string;
  in_app: string;
  pointed: string;
  reopened: number;
  sent: number;
  channel: string;
  source: string;
  ai_engine: string;
  via: string;
  build: string;
}

/** The referrer as the classifier reads it: its scheme, host and path. Never its query. */
function keptReferrer(referrer: string | null | undefined): string {
  if (!referrer) return '';
  try {
    const r = new URL(referrer);
    if (r.protocol === 'http:' || r.protocol === 'https:') return `${r.protocol}//${r.host}${r.pathname}`.slice(0, 500);
    return `${r.protocol}//${r.hostname}`.slice(0, 300);
  } catch {
    // The classifier skips an address it can't read; so does the replay.
    return '';
  }
}

/** One visit's line on the tape, made where intake decides where the visit came from. */
export function arrivalOf(
  at: { siteId: string; ts: number; sessionId: string; visitorId: string },
  url: URL,
  input: TrafficInput,
  t: Traffic,
): ArrivalRow {
  const app = input.ua ? inAppBrowser(input.ua) : null;
  return {
    site_id: at.siteId,
    ts: chTime(new Date(at.ts)),
    session_id: at.sessionId,
    visitor_id: at.visitorId,
    referrer: keptReferrer(input.referrer),
    page_host: input.pageHost.slice(0, 200),
    query: JSON.stringify(campaignQuery(url)),
    app: app ? JSON.stringify(app) : '',
    in_app: input.inApp ?? '',
    pointed: input.pointed ?? '',
    reopened: input.reopened ? 1 : 0,
    sent: input.sent ? 1 : 0,
    channel: t.channel,
    source: t.source.slice(0, 100),
    ai_engine: t.aiEngine,
    via: t.via,
    build: config.build || config.version,
  };
}
