import { priceInWords, priceOn } from './price';
import type { PageFacts } from './types';

export interface AiFileFault {
  what: 'price' | 'version' | 'dead' | 'moved';
  says: string;
  really: string;
}

const PAID =
  /\b(?:paid (?:once|app|product|licen[cs]e)|pay once|one[- ]time (?:payment|purchase|price|fee)|lifetime licen[cs]e|(?:costs?|priced at|price is)\s+(?:US)?[$€£₹]\s?[1-9][\d.,]*)/i;
const PART =
  /\b(?:plans?|tiers?|add[- ]?ons?|adds?|additional|extra|upgrade|seats?|per|month(?:ly)?|year(?:ly)?|annual(?:ly)?)\b|\/\s?(?:mo|yr)/i;
const VERSION_AT = /(?=\bv(?:ersion)?[ :]{0,2}\d{1,3}\.\d)/i;
const NOT_NOW =
  /\b(?:used to|no longer|was|were|previously|formerly|before|until|isn['’]t|not|never|out of date|older snapshot|competitors?|alternatives?|unlike|others?|vs\.?|than|instead of|coffee|tip|donat\w+|support(?:er)?)\b/i;
const VERSION = /\bv(?:ersion)?[ :]{0,2}(\d{1,3}\.\d{1,3}(?:\.\d{1,4})?)\b/gi;

const OLD_NEWS =
  /\/(?:blog|news|changelog|releases?|updates|posts?|migrat\w*|upgrad\w*)\b|\b(?:shipped|released|introduc\w+|announc\w+|since|from|with|requires?|supports?|migrat\w+|upgrad\w+|deprecated|removed|added)\b[^.]{0,60}$/i;
const FOR_PROGRAMS = /\/(?:mcp|api|sse|graphql|rpc|webhooks?)(?:\/|$)|\.(?:xml|json|ya?ml)$/i;

const forPrograms = (url: string): boolean => FOR_PROGRAMS.test(url.replace(/[?#].*$/, ''));

const newer = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
const newest = (all: string[]): string | null =>
  all.reduce<string | null>((m, v) => (m === null || newer(v, m) ? v : m), null);
const versionsIn = (text: string): string[] => [...text.matchAll(VERSION)].map((m) => m[1]!);
function versionOf(home: PageFacts): string | null {
  const data = home.jsonLd
    .map((j) => j.data.softwareVersion)
    .filter((v): v is string => typeof v === 'string' && /^\d+\.\d+/.test(v));
  return newest(data) ?? newest(versionsIn(home.text));
}

export function aiFileFaults(
  file: string,
  home: PageFacts,
  links: { dead: string[]; moved: Array<{ url: string; to: string }> },
): AiFileFault[] {
  const out: AiFileFault[] = [];
  const lines = file
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const price = priceOn(home, 'home');
  if (price?.free) {
    const line = lines
      .flatMap((l) => l.split(/(?<=[.!?])\s+/))
      .find((s) => PAID.test(s) && !NOT_NOW.test(s) && !PART.test(s));
    if (line) out.push({ what: 'price', says: line.slice(0, 160), really: 'Your home page says it is free' });
  } else if (price) {
    const said = priceInWords(file, 'home');
    if (said?.free && !/free (?:plan|tier|trial)/i.test(home.text))
      out.push({ what: 'price', says: 'It is free', really: `Your home page says ${price.text}` });
  }

  const [there, here] = [
    newest(
      versionsIn(
        lines
          .filter(
            (l) =>
              !NOT_NOW.test(l) &&
              !l
                .split(VERSION_AT)
                .slice(0, -1)
                .some((before) => OLD_NEWS.test(before)) &&
              !/\/(?:blog|news|changelog|releases?|updates)\b/i.test(l),
          )
          .join('\n'),
      ),
    ),
    versionOf(home),
  ];
  if (there && here && newer(here, there))
    out.push({ what: 'version', says: `Version ${there}`, really: `Your site has version ${here}` });

  for (const url of links.dead.filter((u) => !forPrograms(u)).slice(0, 5))
    out.push({ what: 'dead', says: url, really: 'That page is gone' });
  for (const m of links.moved.filter((x) => !forPrograms(x.url)).slice(0, 5))
    out.push({ what: 'moved', says: m.url, really: `Sends people on to ${m.to}` });
  return out;
}
