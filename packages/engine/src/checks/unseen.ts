import type { Crawl } from '../crawl';
import { copyKeeper } from '../plaincopy';
import type { Check } from '../types';

const PEOPLE: Record<string, string> = {
  h1: 'your main heading',
  alts: 'your pictures’ descriptions',
  'category-words': 'whether your page says what you are',
  specialty: 'whether your page says what you do best',
  different: 'what makes you different',
  audience: 'who it is for',
  'price-public': 'your price',
  'five-seconds': 'what people understand in five seconds',
  'one-button': 'your main button',
  proof: 'signs that others use this',
  people: 'who is behind it',
  contact: 'how to reach a person',
  legal: 'your privacy policy and terms',
  reading: 'how easy your first lines are to read',
  'empty-words': 'whether your first lines say something',
  fresh: 'the date in your footer',
};

const MACHINES: Record<string, string> = {
  answers: 'questions in your headings',
  facts: 'facts a machine can quote',
  definition: 'the one sentence that says what you are',
  'org-schema': 'who you are, in a form machines read',
  'page-schema': 'what kind of page it is, in a form machines read',
};

const NOT_IN_A_COPY: Record<string, string> = {
  'one-button': PEOPLE['one-button']!,
  'org-schema': MACHINES['org-schema']!,
  'page-schema': MACHINES['page-schema']!,
};

export const neverSeen = (c: Pick<Crawl, 'home' | 'challenged'>): boolean => Boolean(c.home?.unseen) && !c.challenged;

export function onlyWhatWeSaw(checks: Check[], crawl: Crawl): { checks: Check[]; left: number } {
  const blind = neverSeen(crawl);
  if (!blind && !crawl.home?.fromCopy) return { checks, left: 0 };
  const unseen = !blind ? NOT_IN_A_COPY : copyKeeper(crawl.homeHtml, crawl.host) ? { ...PEOPLE, ...MACHINES } : PEOPLE;
  const why = blind
    ? 'Your page arrived empty, so we never saw its words. Run the test again once they are in the page itself.'
    : 'Your page arrives empty, so we read the plain copy your host keeps. This is left out of such a copy, and may well be on your page.';
  let left = 0;
  const out = checks.map((c): Check => {
    const what = Object.hasOwn(unseen, c.id) ? unseen[c.id] : undefined;
    if (!what || c.status === 'unknown' || (!blind && (c.status === 'pass' || (c.status === 'info' && !c.fix))))
      return c;
    left++;
    const { fix: _fix, evidence: _evidence, ...rest } = c;
    return { ...rest, status: 'unknown', title: `Not checked: ${what}`, why };
  });
  return { checks: out, left: blind ? left : 0 };
}
