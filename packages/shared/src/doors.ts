export type Door = 'open' | 'robots' | 'firewall' | 'thin' | 'unknown';

export interface DoorRow {
  token: string;
  company: string;
  purpose: 'search' | 'answers' | 'training';
  label: string;
  door: Door;
  status: number | null;
}

export interface DoorCheck {
  at: number;
  robotsFound: boolean;
  browserStatus: number;
  doors: DoorRow[];
}

export function openDoors(c: DoorCheck | null | undefined): { open: number; of: number } | null {
  if (!c || c.browserStatus !== 200) return null;
  const tried = c.doors.filter((d) => d.purpose !== 'training' && d.door !== 'unknown');
  return tried.length ? { open: tried.filter((d) => d.door === 'open').length, of: tried.length } : null;
}
