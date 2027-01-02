/** What the card of unanswered questions knows and says, without the screen (Unanswered.tsx). */
export interface HoleNeed {
  ask: string;
  by: Array<{ url: string; words: string }>;
  yours: string | null;
}
export interface HoleView {
  question: string;
  at: number;
  typed: boolean;
  needs: HoleNeed[];
  pages: string[];
  missed: number;
  place: number | null;
  /** needs nobody meets */
  open: number;
  /** most who type it mean something else */
  other: boolean;
}

/** Worth a page: something nobody says, and people mean by it what this site means. */
export const worth = (holes: HoleView[]): HoleView[] => holes.filter((h) => h.open > 0 && !h.other);

/** What the owner hands to their AI: to look, or to write the page for one question. */
export const holePrompt = (domain: string, cli: string, h?: HoleView): string => {
  // It goes into a command line: nothing in it may end the quotes or start another command.
  const asked = h?.question.replace(/["`$\\]/g, '');
  return h
    ? [
        `I want to write the page on ${domain} that answers what people type: "${asked}". ${h.pages.length} pages stand there, and none of them says:`,
        h.needs
          .filter((n) => !n.by.length)
          .map((n) => `- ${n.ask}`)
          .join('\n'),
        `First open those pages yourself and check that this is true:\n${h.pages.map((p) => `- ${p}`).join('\n')}`,
        `Then ask me these questions one at a time, in plain words. Write down only what I tell you. If I have nothing new to say, don't write the page: tell me so.`,
        `Then write it, in the design my site has. If you can run commands on my computer: \`${cli} unanswered ${domain}\` looks again, and \`${cli} answer "${asked}"\` writes a draft from my facts and tests it blind against those pages. Change nothing on the live site before I say yes.`,
      ].join('\n\n')
    : [
        `Find what people type about the subjects of my website ${domain} that no page standing there answers.`,
        `If you can run commands on my computer, run \`${cli} unanswered ${domain}\`. It takes about two minutes. If it says the results stay on the computer, connect the folder first with \`${cli} connect\` and run it again, so I see them on my dashboard.`,
        `If you can't run commands: take five questions my next customers type, search each, open the pages that come up, and tell me what somebody asking still needs to know and none of those pages says. Quote the lines you rely on.`,
        'Then show me the best one, and ask me what only I know about it. Change nothing on the live site before I say yes.',
      ].join('\n\n');
};
