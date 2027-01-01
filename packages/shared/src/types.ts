export type HitType = 'pageview' | 'engagement' | 'event' | 'ping' | 'identify' | 'clicks';

export type SignalKind = 'rage' | 'dead' | 'hesitate' | 'copy' | 'error' | 'exit';

export interface Signal {
  k: SignalKind;
  s: string;
  l?: string;
  v?: number;
}

export interface Engagement {
  ms: number;
  sc: number;
  rc: number;
  dc: number;
  hz: number;
  ta: number;
  cp: number;
  er: number;
  ex: number;
  hn?: 1;
  lcp?: number;
  cls?: number;
  inp?: number;
  sig?: Signal[];
  x?: 0 | 1 | 2;
}

export interface ClickHit {
  s: string;
  l?: string;
  ex: number;
  ey: number;
  px: number;
  py: number;
  k?: 'c' | 'r' | 'd';
  i?: 1;
}

export interface TrackPayload {
  s: string;
  t: HitType;
  n?: string;
  u: string;
  r?: string;
  w?: number;
  pid?: string;
  p?: Record<string, string | number | boolean>;
  rv?: { a: number; c: string };
  vid?: string;
  e?: Engagement;
  uid?: string;
  uk?: string;
  eh?: string;
  ro?: string[];
  bx?: string;
  ti?: string;
  ia?: string;
  c?: ClickHit[];
  lg?: string;
  fp?: string;
  tx?: string;
  nt?: number;
  hl?: number;
  st?: number;
  h?: number;
  i?: string;
  at?: number;
  rt?: number;
  ld?: string;
  lq?: number;
  ck?: string;
  ph?: string;
}

export type Channel =
  | 'direct'
  | 'organic_search'
  | 'ai_search'
  | 'paid_search'
  | 'organic_social'
  | 'paid_social'
  | 'email'
  | 'referral'
  | 'affiliate'
  | 'display'
  | 'offline'
  | 'unattributed'
  | 'internal';

export const POSTHOG_ID = /^[A-Za-z0-9_.:@+-]{1,80}$/;

export const CHANNEL_LABELS: Record<Channel, string> = {
  direct: 'Direct',
  organic_search: 'Organic Search',
  ai_search: 'AI Search',
  paid_search: 'Paid Search',
  organic_social: 'Social',
  paid_social: 'Paid Social',
  email: 'Email',
  referral: 'Referral',
  affiliate: 'Affiliate',
  display: 'Display Ads',
  offline: 'Offline & QR',
  unattributed: 'Unattributed',
  internal: 'Internal',
};

export interface HitReceipt {
  from: number;
  to: number;
  arrived: number;
  keptOut: Array<{ reason: string; words: string; n: number }>;
  repeats: number;
  pings: number;
  counted: number;
  lostHere: number;
  neverArrived: { sent: number; arrived: number; lost: number; share: number | null } | null;
  newest: number | null;
  since: number | null;
  off: number;
}
