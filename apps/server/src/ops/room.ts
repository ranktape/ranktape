import { query } from '../db/clickhouse';

/**
 * Room left on the analytics database's disk. A full disk is the one thing that stops visits being saved for
 * every website at once, and recordings are by far the biggest thing on it. So recordings stop first, while
 * there is still room for the visits themselves: a fifth of the disk, or 15 GB of a big one.
 */

/**
 * What is kept for visits. A year of 50 busy sites is about 13 GB, so a fifth of a 228 GB disk, 46 GB, would
 * only turn recordings away while there is room.
 */
const KEPT_FOR_VISITS = 0.2;
/**
 * ROOM_KEPT_GB: another number for a small disk, and for a check that isn't about the disk it happens to run
 * on.
 */
const KEPT_AT_MOST = (Number(process.env.ROOM_KEPT_GB) || 15) * 1e9;
const EVERY_MS = 5 * 60_000;

export interface Room {
  free: number;
  total: number;
}

let room: Room | null = null;
let said = false;

/** How much is free, as a whole percentage, or null while it isn't known. */
export const freePct = (): number | null =>
  room && room.total > 0 ? Math.floor((room.free / room.total) * 100) : null;
/** Too little left for recordings? Not knowing is not a reason to stop them. */
export const roomIsShort = (): boolean =>
  room !== null && room.total > 0 && room.free < Math.min(room.total * KEPT_FOR_VISITS, KEPT_AT_MOST);

function set(next: Room | null): void {
  room = next;
  if (roomIsShort() !== said) {
    said = !said;
    if (said)
      console.error(
        `[room] only ${freePct()}% of the analytics disk is free: recordings wait, visits go on. See "The analytics disk is filling up" in docs/troubleshooting.md`,
      );
    else console.log(`[room] ${freePct()}% of the analytics disk is free again: recordings go on`);
  }
}

async function readRoom(): Promise<void> {
  const [d] = await query<Room>(
    "SELECT toFloat64(free_space) AS free, toFloat64(total_space) AS total FROM system.disks WHERE name = 'default'",
  );
  if (d) set({ free: Number(d.free), total: Number(d.total) });
}

/**
 * At the start and every 5 minutes. The last answer stands while the database can't be asked. Returns the
 * stop.
 */
export function startRoom(): () => void {
  const look = () =>
    void readRoom().catch((e) => console.error('[room] could not read how full the disk is:', (e as Error).message));
  look();
  const timer = setInterval(look, EVERY_MS);
  return () => clearInterval(timer);
}

/** Tests: the disk is this full. */
export const roomForTests = set;
