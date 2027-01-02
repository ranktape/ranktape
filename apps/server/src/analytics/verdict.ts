export type Verdict =
  /** paid */
  | 'bought'
  /** did something the site counts */
  | 'acted'
  /** clicks that got no answer */
  | 'stuck'
  /** paused on buttons and didn't press them */
  | 'unsure'
  /** high buying intent, no purchase */
  | 'close'
  /** three pages or more, with real attention */
  | 'explored'
  /** stayed and read */
  | 'read'
  /** the page sat in a background tab most of the visit */
  | 'away'
  | 'here'
  /** gone within seconds */
  | 'left'
  /** a short look; nothing more to say */
  | 'looked';

export const VERDICTS = [
  'bought',
  'acted',
  'stuck',
  'unsure',
  'close',
  'explored',
  'read',
  'away',
  'here',
  'left',
  'looked',
] as const;

export const RULES = {
  /** Got stuck: one burst of angry clicks, two clicks that did nothing, or one that did nothing plus an error. */
  stuck: { rage: 1, dead: 2 },
  /** Hesitated: two pauses on buttons, or one in a visit that saw a buying page. */
  unsure: { pauses: 2 },
  /** Close to buying: the buying-intent score at least this. */
  close: { intent: 60 },
  explored: { pages: 3, lookingS: 30 },
  /** Read: 90 s looking, or 40 s with most of the page scrolled. */
  read: { lookingS: 90, withScrollS: 40, scroll: 60 },
  /** In another tab: open two minutes or more, back and forth, and looked at for under a quarter of it. */
  away: { openS: 120, share: 0.25 },
  here: { quietS: 180 },
  left: { lookingS: 10 },
} as const;

export interface VisitFacts {
  revenue: number;
  events: number;
  rc: number;
  dc: number;
  er: number;
  hz: number;
  key_pv: number;
  intent: number;
  pages: number;
  sc: number;
  ms: number;
  duration_s: number;
  ta: number;
  quiet_s: number;
}

type Rule = [Verdict, (f: VisitFacts) => boolean, string];

/**
 * Got stuck: clicks that got no answer. Errors on their own aren't a feeling (a browser add-on can cause
 * them).
 */
export const isStuck = (f: Pick<VisitFacts, 'rc' | 'dc' | 'er'>) =>
  f.rc >= RULES.stuck.rage || f.dc >= RULES.stuck.dead || (f.dc >= 1 && f.er >= 1);
export const STUCK_SQL = `(rc >= ${RULES.stuck.rage} OR dc >= ${RULES.stuck.dead} OR (dc >= 1 AND er >= 1))`;

/** Hesitated: real pauses on buttons. Tab switches and moves to the tab bar never count. */
export const isUnsure = (f: Pick<VisitFacts, 'hz' | 'key_pv'>) =>
  f.hz >= RULES.unsure.pauses || (f.hz >= 1 && f.key_pv > 0);
export const UNSURE_SQL = `(hz >= ${RULES.unsure.pauses} OR (hz >= 1 AND key_pv > 0))`;

/**
 * First rule that holds wins. Each line has the rule twice, for the database and for this server, side by
 * side so they can't drift apart.
 */
const LADDER: Rule[] = [
  ['bought', (f) => f.revenue > 0, 'revenue > 0'],
  ['acted', (f) => f.events > 0, 'events > 0'],
  ['stuck', isStuck, STUCK_SQL],
  ['unsure', isUnsure, UNSURE_SQL],
  ['close', (f) => f.intent >= RULES.close.intent, `intent >= ${RULES.close.intent}`],
  [
    'explored',
    (f) => f.pages >= RULES.explored.pages && f.ms >= RULES.explored.lookingS * 1000,
    `pages >= ${RULES.explored.pages} AND ms >= ${RULES.explored.lookingS * 1000}`,
  ],
  [
    'read',
    (f) => f.ms >= RULES.read.lookingS * 1000 || (f.ms >= RULES.read.withScrollS * 1000 && f.sc >= RULES.read.scroll),
    `(ms >= ${RULES.read.lookingS * 1000} OR (ms >= ${RULES.read.withScrollS * 1000} AND sc >= ${RULES.read.scroll}))`,
  ],
  [
    'away',
    (f) => f.duration_s >= RULES.away.openS && f.ta >= 1 && f.ms < f.duration_s * 1000 * RULES.away.share,
    `(duration_s >= ${RULES.away.openS} AND ta >= 1 AND ms < duration_s * ${1000 * RULES.away.share})`,
  ],
  ['here', (f) => f.ms === 0 && f.quiet_s < RULES.here.quietS, `(ms = 0 AND quiet_s < ${RULES.here.quietS})`],
  [
    'left',
    (f) => f.ms > 0 && f.ms < RULES.left.lookingS * 1000 && f.pages === 1,
    `(ms > 0 AND ms < ${RULES.left.lookingS * 1000} AND pages = 1)`,
  ],
];

export function verdictOf(f: VisitFacts): Verdict {
  return LADDER.find(([, holds]) => holds(f))?.[0] ?? 'looked';
}

/** The same ladder for ClickHouse, over a visit's facts as columns (see SESSION_AGG in sessions.ts). */
export const VERDICT_SQL = `multiIf(${LADDER.map(([v, , sql]) => `${sql}, '${v}'`).join(', ')}, 'looked')`;
