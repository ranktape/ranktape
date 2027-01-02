/**
 * How hard this server is working right now, checked twice a second. When its work starts running late,
 * saving visits comes first: alerts, audits, syncs and dashboard refreshes wait their next turn. It reacts
 * within a second, long before anyone could notice, and goes back to normal by itself.
 *
 * And its memory: one slow sum stops everyone at once, on every website, and a minute later nothing shows it
 * happened. So each time the server stood still, how long, and what it was working on, is written down and
 * kept for a day.
 */
const STEP_MS = 500;
/** From here on, people waited for an answer. */
const STOOD_MS = 1000;
const DAY = 86_400_000;
const KEEP = 50;
let lag = 0;
let last = performance.now();

interface Stood {
  at: number;
  ms: number;
  /** the work in hand while it stood, longest first */
  doing: string[];
}
const stood: Stood[] = [];
interface Work {
  label: string;
  since: number;
}
const inHand = new Set<Work>();
/**
 * In hand at any moment since the last look. The work that stopped everyone may be done before the look
 * comes.
 */
let lately = new Set<Work>();

/**
 * Say what is being worked on, until the returned function is called. Never whose: a kind of work, not a
 * website.
 */
export function working(label: string): () => void {
  const work = { label, since: performance.now() };
  inHand.add(work);
  lately.add(work);
  return () => void inHand.delete(work);
}
/** An address without what is private in it: whose site, which visitor, which key. */
export const kindOf = (method: string, path: string): string =>
  `${method} ${path
    .split(/[?#]/)[0]!
    .split('/')
    .map((s) => (s.length > 24 || /\d|[@%.]/.test(s) ? '…' : s))
    .join('/')}`.slice(0, 120);

function look(): void {
  const now = performance.now();
  const late = Math.max(0, now - last - STEP_MS);
  lag = lag * 0.6 + late * 0.4;
  last = now;
  if (late >= STOOD_MS) {
    const doing = [...new Set([...lately].sort((a, b) => a.since - b.since).map((w) => w.label))].slice(0, 5);
    stood.unshift({ at: Date.now(), ms: Math.round(late), doing });
    stood.length = Math.min(stood.length, KEEP);
    console.error(
      `[stuck] the server stood still for ${(late / 1000).toFixed(1)} s. In hand: ${doing.join(', ') || 'nothing it knows of (the machine itself may have paused)'}`,
    );
  }
  lately = new Set(inHand);
}
const timer = setInterval(look, STEP_MS);
(timer as { unref?: () => void }).unref?.();

/** How late the server's work runs, smoothed (ms). */
export const lagMs = (): number => Math.round(lag);
/** Busy enough that anything which can wait should. */
export const busy = (): boolean => lag > 150;

/** The last day (or as long as asked): how often it stood still, and the longest time. */
export function stoodStill(
  now = Date.now(),
  past = DAY,
): { times: number; worstMs: number; worstMinAgo: number | null; doing: string[] } {
  const day = stood.filter((s) => now - s.at < past);
  const worst = day.reduce<Stood | null>((w, s) => (!w || s.ms > w.ms ? s : w), null);
  return {
    times: day.length,
    worstMs: worst?.ms ?? 0,
    worstMinAgo: worst ? Math.round((now - worst.at) / 60_000) : null,
    doing: worst?.doing ?? [],
  };
}
