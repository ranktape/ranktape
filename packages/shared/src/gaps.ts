export interface GapSaid {
  search: string;
  often: 1 | 2 | 3;
  sites: number;
  also?: string[];
}
export interface GapsSaid {
  about: string;
  open: GapSaid[];
  crowded: GapSaid[];
  read: number;
  crawl: string;
}
