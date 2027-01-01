const from = (name: string, usual: number): number => {
  const set = process.env[name];
  const n = Number(set);
  return set && Number.isFinite(n) && n >= 0 ? n : usual;
};

export interface Limits {
  dataUsd: number;
  searches: number;
  rivals: number;
  readSites: number;
  questions: number;
  keywords: number;
  looks: number;
  auditPages: number;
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
