export type Verdict =
  | 'bought'
  | 'acted'
  | 'stuck'
  | 'unsure'
  | 'close'
  | 'explored'
  | 'read'
  | 'away'
  | 'here'
  | 'left'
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
  stuck: { rage: 1, dead: 2 },
  unsure: { pauses: 2 },
  close: { intent: 60 },
  explored: { pages: 3, lookingS: 30 },
  read: { lookingS: 90, withScrollS: 40, scroll: 60 },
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

export const isStuck = (f: Pick<VisitFacts, 'rc' | 'dc' | 'er'>) =>
  f.rc >= RULES.stuck.rage || f.dc >= RULES.stuck.dead || (f.dc >= 1 && f.er >= 1);
export const STUCK_SQL = `(rc >= ${RULES.stuck.rage} OR dc >= ${RULES.stuck.dead} OR (dc >= 1 AND er >= 1))`;

export const isUnsure = (f: Pick<VisitFacts, 'hz' | 'key_pv'>) =>
  f.hz >= RULES.unsure.pauses || (f.hz >= 1 && f.key_pv > 0);
export const UNSURE_SQL = `(hz >= ${RULES.unsure.pauses} OR (hz >= 1 AND key_pv > 0))`;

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

export const VERDICT_SQL = `multiIf(${LADDER.map(([v, , sql]) => `${sql}, '${v}'`).join(', ')}, 'looked')`;
