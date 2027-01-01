const STEP_MS = 500;
const STOOD_MS = 1000;
const DAY = 86_400_000;
const KEEP = 50;
let lag = 0;
let last = performance.now();

interface Stood {
  at: number;
  ms: number;
  doing: string[];
}
const stood: Stood[] = [];
interface Work {
  label: string;
  since: number;
}
const inHand = new Set<Work>();
let lately = new Set<Work>();

export function working(label: string): () => void {
  const work = { label, since: performance.now() };
  inHand.add(work);
  lately.add(work);
  return () => void inHand.delete(work);
}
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

export const lagMs = (): number => Math.round(lag);
export const busy = (): boolean => lag > 150;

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
