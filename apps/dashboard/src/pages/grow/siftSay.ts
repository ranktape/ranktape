import { isFormula, LENSES, partsOf, readWords, type LensId, type Sift } from '@ranktape/shared/src/sift';

export interface Offer {
  key: string;
  sift: Sift;
  says: string[];
}

const same = (a: Sift, b: Sift) => JSON.stringify(partsOf(a)) === JSON.stringify(partsOf(b));

export function offersFor(text: string, most = 4): Offer[] {
  const t = text.trim();
  if (!t) return [];
  const read = readWords(t).sift;
  if (isFormula(t)) return [{ key: 'formula', sift: read, says: partsOf(read).map((p) => p.says) }];
  const low = t.toLowerCase();
  const words = low.split(/\s+/);
  const out: Offer[] = [];
  const offer = (sift: Sift) => {
    const says = partsOf(sift).map((p) => p.says);
    if (says.length && out.length < most && !out.some((o) => same(o.sift, sift)))
      out.push({ key: says.join('+'), sift, says });
  };
  const named =
    low.length < 2
      ? []
      : LENSES.filter(
          (l) => l.name.toLowerCase().startsWith(low) || (low.length > 3 && l.name.toLowerCase().includes(` ${low}`)),
        );
  const exact: Sift = { lenses: [], has: [low] };
  if (words.length < 3) {
    for (const l of named.filter((x) => x.name.toLowerCase().startsWith(low))) offer({ lenses: [l.id] });
    if (words.length === 1) offer(exact);
    offer(read);
    offer(exact);
  } else {
    offer(read);
    if (words.length < 6) offer(exact);
  }
  for (const l of named) offer({ lenses: [l.id] });
  return out;
}

export const FIRST: LensId[] = ['long', 'unseen', 'almost', 'buy', 'compare', 'new', 'down'];
