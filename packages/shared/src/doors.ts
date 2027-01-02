/**
 * Which search and AI readers a website lets in. One count, for every screen that shows it: a door nobody
 * could knock on (the site didn't open for us either) is not a closed one, and readers that only collect text
 * to train on bring nobody.
 */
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
  /** what a normal browser got at the same moment; 0: nothing */
  browserStatus: number;
  doors: DoorRow[];
}

/** How many of the doors we knocked on opened. Null: the site didn't open for anybody, so nothing is known. */
export function openDoors(c: DoorCheck | null | undefined): { open: number; of: number } | null {
  if (!c || c.browserStatus !== 200) return null;
  const tried = c.doors.filter((d) => d.purpose !== 'training' && d.door !== 'unknown');
  return tried.length ? { open: tried.filter((d) => d.door === 'open').length, of: tried.length } : null;
}
