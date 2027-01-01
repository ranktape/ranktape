import { campaignQuery, inAppBrowser, type Traffic, type TrafficInput } from '@ranktape/shared';
import { config } from '../config';
import { chTime } from '../db/clickhouse';

export interface ArrivalRow {
  site_id: string;
  ts: string;
  session_id: string;
  visitor_id: string;
  referrer: string;
  page_host: string;
  query: string;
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

function keptReferrer(referrer: string | null | undefined): string {
  if (!referrer) return '';
  try {
    const r = new URL(referrer);
    if (r.protocol === 'http:' || r.protocol === 'https:') return `${r.protocol}//${r.host}${r.pathname}`.slice(0, 500);
    return `${r.protocol}//${r.hostname}`.slice(0, 300);
  } catch {
    return '';
  }
}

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
