export interface Stop {
  host: string;
  place: number | null;
  gives: number;
}
export interface Proof {
  url: string;
  says: string;
}
export interface Road {
  from: string;
  to: string;
  stops: Stop[] | null;
  sure: boolean;
  ways: number;
  none?: 'from' | 'to' | 'nobody' | 'lists' | 'far';
  proof?: Proof;
  of: number;
  map: string;
}

export interface Nearer extends Stop {
  beside: string[];
  oneIn: number;
}
export interface Closer {
  from: string;
  to: string;
  then: number;
  places: Nearer[];
  many: number;
  beside: string[];
}

export interface OwnRoad {
  road: Road;
  near: string[];
  fresh?: string;
}
