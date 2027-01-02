/** The shortest road between two websites, along links of the public map (apps/server/src/linkmap/roads.ts). */
export interface Stop {
  host: string;
  /** its place among all websites; null when nobody links to it */
  place: number | null;
  /** how many websites it links to */
  gives: number;
}
export interface Proof {
  /** the page that has the link */
  url: string;
  /** "Show HN: my tool, 214 points" */
  says: string;
}
export interface Road {
  from: string;
  to: string;
  /** both ends with it; null when there is none we could find */
  stops: Stop[] | null;
  /** nothing shorter exists on the map; else it is "at most" */
  sure: boolean;
  /** websites the last step could also come from, this one with them */
  ways: number;
  /**
   * why there is no road: the map hasn't met one of them, nobody links to the end, only lists and machines
   * do, or it is too far
   */
  none?: 'from' | 'to' | 'nobody' | 'lists' | 'far';
  /** the page behind the first step, where the start is a place that lets one look it up */
  proof?: Proof;
  /** websites on the map, and its months */
  of: number;
  map: string;
}

/** A website that would bring the end closer, once it links there. */
export interface Nearer extends Stop {
  /** which of the websites like yours it already links to */
  beside: string[];
  /** one in how many like it link to a product like this too (linkmap/read.ts, chance) */
  oneIn: number;
}
export interface Closer {
  from: string;
  to: string;
  /** links on the road, once one of these links to you */
  then: number;
  places: Nearer[];
  /** how many there are in all */
  many: number;
  /** websites that stand beside it, when nobody named one */
  beside: string[];
}

/** The owner's own road from Hacker News, in the app (apps/server/src/linkmap/routes.ts). */
export interface OwnRoad {
  road: Road;
  /** which of the links to get next would make it two steps */
  near: string[];
  /** a link younger than the map made it this short */
  fresh?: string;
}
