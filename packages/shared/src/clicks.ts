/** What was pressed on a page: every click, and which of those got no answer. */
export interface Presses {
  clicks: number;
  rage: number;
  dead: number;
}

/**
 * How many times something was clicked. The tag sends every click once as a click, and once more when it did
 * nothing or was pressed in anger, so adding the three counts the same finger twice. Only when a page was
 * left between the two (or the dates cut between them) is there a dead one with no click beside it.
 */
export const clicksOn = (e: Presses): number => e.clicks || e.rage + e.dead;
