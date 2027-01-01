export interface Seen {
  at: number;
  path: string;
  ip: string;
  ua: string;
  country: string;
  city: string;
}

interface AiSeen {
  at: number;
  userId: string | null;
  via: string;
  kind: 'oauth' | 'key';
}

const HOUR = 3_600_000;
const ais = new Map<string, AiSeen>();

export function markAi(teamId: string, a: AiSeen): void {
  ais.set(teamId, a);
  if (ais.size > 20_000) prune(ais, a.at);
}

function prune(m: Map<string, { at: number }>, now: number): void {
  for (const [k, v] of m) if (now - v.at > HOUR) m.delete(k);
}

export function aiNow(now = Date.now(), within = 5 * 60_000): Array<{ teamId: string } & AiSeen> {
  return [...ais]
    .filter(([, a]) => now - a.at <= within)
    .map(([teamId, a]) => ({ teamId, ...a }))
    .sort((a, b) => b.at - a.at);
}
