import { query } from '../db/clickhouse';

const KEPT_FOR_VISITS = 0.2;
const KEPT_AT_MOST = (Number(process.env.ROOM_KEPT_GB) || 15) * 1e9;
const EVERY_MS = 5 * 60_000;

export interface Room {
  free: number;
  total: number;
}

let room: Room | null = null;
let said = false;

export const freePct = (): number | null =>
  room && room.total > 0 ? Math.floor((room.free / room.total) * 100) : null;
export const roomIsShort = (): boolean =>
  room !== null && room.total > 0 && room.free < Math.min(room.total * KEPT_FOR_VISITS, KEPT_AT_MOST);

function set(next: Room | null): void {
  room = next;
  if (roomIsShort() !== said) {
    said = !said;
    if (said)
      console.error(
        `[room] only ${freePct()}% of the analytics disk is free: recordings wait, visits go on. See "The analytics disk is filling up" in docs/runbook.md`,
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

export function startRoom(): () => void {
  const look = () =>
    void readRoom().catch((e) => console.error('[room] could not read how full the disk is:', (e as Error).message));
  look();
  const timer = setInterval(look, EVERY_MS);
  return () => clearInterval(timer);
}
