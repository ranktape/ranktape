/** What the blind test's card knows and says, without the screen (BlindTest.tsx). */
export interface Row {
  url: string;
  yours: boolean;
  parts: number[];
  picked: number;
  share: number;
  line: string;
}
interface Run {
  at: number;
  rounds: number;
  rows: Row[];
  words: string | null;
}
export interface BlindView {
  question: string;
  page: string;
  how: 'chat' | 'cli';
  now: Run;
  first: Run | null;
  why: Array<{ says: string; fix: string }>;
}

const yours = (t: BlindView): Row | undefined => t.now.rows.find((r) => r.yours);
/** Left out of at least one answer: there is something to win. */
export const lost = (t: BlindView): boolean => (yours(t)?.picked ?? 0) < t.now.rounds;
const used = (t: BlindView): number => (yours(t)?.picked ?? 0) / Math.max(1, t.now.rounds);
/** What was used least stands first: there is the most to win. */
export const inOrder = (tests: BlindView[]): BlindView[] => [...tests].sort((a, b) => used(a) - used(b));

const HAND =
  'search the web for the question, call blind_test with three to eight of the pages you found, answer the rounds, and send them with send_blind_answers';
/** What the owner hands to their AI. It works in an app that can run commands and in one that can't. */
export const blindPrompt = (domain: string, cli: string, question?: string, page = '/<page>'): string =>
  question
    ? [
        `I want an AI to use the words on my website ${domain} when somebody asks: "${question}".`,
        // The question goes into a command line: nothing in it may end the quotes or start another command.
        `If you can run commands on my computer, run \`${cli} blind https://${domain}${page} "${question.replace(/["`$\\]/g, '')}" --rewrite\`: every round is a fresh AI. If you can't, ${HAND}.`,
        'Tell me what mine was missing, and which facts only I can give. Then write a better paragraph, only with facts that are on the page or that I give you, and test it again. Change nothing on the live site before I say yes.',
      ].join('\n\n')
    : [
        `Find out for which questions an AI would use the words on my website ${domain}.`,
        `If you can run commands on my computer, run \`${cli} blind ${domain} --map\`. It finds eight questions people ask before they know my name, and tests the page of mine that answers each. If it says the results stay on this computer, run \`${cli} connect\` first, and I'll approve it. If you can't run commands, pick the three questions that bring the most customers, and for each: ${HAND}.`,
        'Then show me where I lose, the first one to win, and what my words were missing there. Change nothing on the live site before I say yes.',
      ].join('\n\n');
