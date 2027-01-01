export interface Presses {
  clicks: number;
  rage: number;
  dead: number;
}

export const clicksOn = (e: Presses): number => e.clicks || e.rage + e.dead;
