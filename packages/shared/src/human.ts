export type Said = 'watching' | 'named' | 'read' | 'door' | 'crowd' | 'passed';

export type Proof = 'driven' | 'farm' | 'utc' | 'mute' | 'old' | 'loose' | 'mask' | 'tiny' | 'ruler';

export interface Caller {
  id: string;
  name: string;
  animal: string;
  hue: number;
  at: number;
  said: Said;
  who?: string;
  signs: Proof[];
  country: string;
  browser: string;
  os: string;
  times: number;
  pages: number;
  seconds: number;
  hand: boolean;
  was?: 'me' | 'robot';
}

export interface Room {
  link: string;
  until: number;
  callers: Caller[];
  more: number;
  crowd: { names: number; countries: number; seconds: number } | null;
}

export interface Board {
  since: number;
  named: number;
  read: number;
  door: number;
  crowd: number;
  passed: number;
  wrong: number;
}

export interface Me {
  name: string;
  animal: string;
  hue: number;
  signs: Proof[];
  sure: boolean;
}
