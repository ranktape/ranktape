/**
 * Who is using RankTape right now, kept in memory (we run one server process): each person's latest request
 * from the dashboard, and the latest call from each workspace's AI or computer. Nothing here is saved; after
 * a restart it fills again with the next requests. The days people used the dashboard are counted here too,
 * and written down every half minute, so a busy dashboard costs no extra database work per request.
 */

export interface Seen {
  at: number;
  /** the API path they asked for last, without the query */
  path: string;
  ip: string;
  ua: string;
  country: string;
  city: string;
}

interface AiSeen {
  at: number;
  /** the person who connected it, when known */
  userId: string | null;
  /** an OAuth app's client id, or an API key's name */
  via: string;
  kind: 'oauth' | 'key';
}

const HOUR = 3_600_000;
const ais = new Map<string, AiSeen>();

/** A call from an AI app or a computer (API key), counted for its workspace. */
export function markAi(teamId: string, a: AiSeen): void {
  ais.set(teamId, a);
  if (ais.size > 20_000) prune(ais, a.at);
}

function prune(m: Map<string, { at: number }>, now: number): void {
  for (const [k, v] of m) if (now - v.at > HOUR) m.delete(k);
}

/** Workspaces whose AI or computer called in the last few minutes, newest first. */
export function aiNow(now = Date.now(), within = 5 * 60_000): Array<{ teamId: string } & AiSeen> {
  return [...ais]
    .filter(([, a]) => now - a.at <= within)
    .map(([teamId, a]) => ({ teamId, ...a }))
    .sort((a, b) => b.at - a.at);
}
