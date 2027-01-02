/** A number from `.env`, or the usual one when it is empty or isn't a number. */
const from = (name: string, usual: number): number => {
  const set = process.env[name];
  const n = Number(set);
  return set && Number.isFinite(n) && n >= 0 ? n : usual;
};

/**
 * What one server does at most. They keep a small machine well and a bill small, and every one can be set in `.env`.
 * They count a workspace, all its websites together, unless it says otherwise.
 */
export interface Limits {
  /** dollars of search data a month, for the whole server */
  dataUsd: number;
  /** searches whose place on Google is followed */
  searches: number;
  /** rivals whose websites are read */
  rivals: number;
  /** websites that RankTape's own weekly rounds go through: the ones with rivals first, then the oldest */
  readSites: number;
  /** questions asked to the AIs again and again */
  questions: number;
  /** keywords looked up in a month */
  keywords: number;
  /** pages of Google looked at in a month, because somebody pressed for it */
  looks: number;
  /** pages one site check opens */
  auditPages: number;
  /** recordings in a month, and the room they may take */
  recordings: number;
  recordingGb: number;
}

export const LIMITS: Limits = {
  dataUsd: from('DATA_BUDGET_USD', 5),
  searches: from('FOLLOWED_SEARCHES', 1_000),
  rivals: from('RIVALS', 50),
  readSites: from('SITES_READ', 20),
  questions: from('AI_QUESTIONS', 50),
  keywords: from('KEYWORDS_A_MONTH', 10_000),
  looks: from('LOOKS_A_MONTH', 500),
  auditPages: from('AUDIT_PAGES', 2_000),
  recordings: from('RECORDINGS_A_MONTH', 50_000),
  recordingGb: from('RECORDINGS_GB', 20),
};
