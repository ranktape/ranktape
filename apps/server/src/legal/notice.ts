import { KEPT, NEVER } from './seen';

/**
 * A ready-made notice a site shows its visitors, for India's Digital Personal Data Protection Act 2023 and
 * its Rules. What it must hold (Act s.5, Rule 3): on its own, in plain words, an itemised list of the
 * personal data and the purpose of each, what the processing makes possible, how to withdraw consent as
 * easily as it was given, how to use one's rights, and how to complain to the Data Protection Board.
 *
 * Every line about data comes from `KEPT` (seen.ts), the list the public "What we can see" page is drawn from
 * and that seen.test.ts holds to the real tables: a kept thing without a sentence here fails notice.test.ts.
 * So the notice can't say less, or other, than the code keeps. Retention comes from the same list.
 *
 * Not legal advice: the owner reads it once before publishing it (the screen says so).
 */

/** What changes the notice for one site. */
interface NoticeFacts {
  /** the site's address, e.g. shop.example.in */
  site: string;
  /** who runs it, as the owner types it; the site's name until then */
  owner: string;
  /** where visitors write for their rights and grievances, as the owner types it */
  contact: string;
  /** recordings switched on (settings.rec.on) */
  recordings: boolean;
  /** private pages set (settings.privatePaths) */
  privatePages: boolean;
  /** a payment company connected */
  payments: boolean;
  /** PostHog is connected (connect/posthog.ts): its browser id is kept with page views */
  posthog?: boolean;
  /** the day it was made, e.g. */
  date: string;
}

type When = 'recordings' | 'private' | 'payments' | 'posthog';

/**
 * Each kept thing, said to the visitor. `when`: only on a site that has it. `null`: kept, but nothing about a
 * person (it still has to be decided here, so a new kept thing is never silently left out).
 */
export const FOR_VISITORS: Record<string, { name: string; says: string; when?: When } | null> = {
  recordings: {
    name: 'recordings',
    says: "A recording of how you used a page (scrolling, clicks, what changed on screen), locked in your browser with {owner}'s key before it is sent. RankTape stores it and can't open it. What you type shows as ***.",
    when: 'recordings',
  },
  'recording-label': {
    name: 'what a recording belongs to',
    says: 'Which visit and page a recording belongs to, its size and when it came.',
    when: 'recordings',
  },
  when: {
    name: 'which pages you opened',
    says: 'Which page of {site} you opened and when, with an id for each hit so one sent twice counts once.',
  },
  aside: {
    name: 'whether your visit was a robot',
    says: 'When many visits together turn out to be one robot, they are taken out of the numbers of {owner} and set aside as they were, so a mistake can be put right.',
  },
  arrival: {
    name: 'how your visit arrived',
    says: 'How your visit arrived, so a number {owner} doubts can be worked out again: the address of the page that linked here (without the part after "?"), the campaign tags on the link (any other part of the address by name only, never its value), whether your browser was inside an app, and the words the link pointed at.',
  },
  'hit-number': {
    name: 'hit numbers',
    says: "A random number for each page load and each hit's place in it, to count hits that never arrived. It isn't tied to your visitor number.",
  },
  visitor: {
    name: 'the visitor number',
    says: "A visitor number made from your IP address and browser with a key that changes every day and is deleted after two days, so today's number can't be tied to yesterday's. Your IP address isn't kept. Where {owner} turns on attribution, a random number kept in your browser instead, never if your browser sends Global Privacy Control.",
  },
  page: {
    name: 'pages and actions',
    says: 'The pages you open (without the part of the address after "?"), the first page of your visit, and the names of actions you take.',
  },
  source: {
    name: 'where you came from',
    says: 'Where you came from: the site or app that linked here, campaign tags, and the tracked link or QR code you used.',
  },
  place: {
    name: 'rough place',
    says: 'Your rough place: country, region and city, guessed from your IP address. Never your address.',
  },
  device: {
    name: 'device',
    says: 'Phone, tablet or computer, your browser and system by name, screen width and language.',
  },
  use: {
    name: 'how you used the page',
    says: 'How you used the page: time on it, scrolling, and the visible name of a link or button you pressed (emails and long numbers taken out). Never what you type or copy; a copy only says whether it was a price, an email, a number or text. Script errors on the page, with their links taken out.',
  },
  clicks: { name: 'clicks for heatmaps', says: 'Where you click on a page, for heatmaps. No mouse trail.' },
  speed: { name: 'page speed', says: 'How fast the page showed, how much it jumped and how fast it answered a tap.' },
  private: {
    name: 'private-page visits',
    says: "If you open one of {site}'s private pages: your rough place and device, under a number made from your IP address and device, so the same person is recognised. Your IP address isn't kept.",
    when: 'private',
  },
  events: {
    name: 'action details',
    says: 'Details {site} sends about an action, like a sign-up or the amount of a purchase.',
  },
  users: {
    name: 'sign-in details',
    says: "If you sign in: your user id and the details {site} sends, locked with {owner}'s key, in your browser before they are sent (or the moment they arrive, from an older page). RankTape keeps only the locked copy and can't open it.",
  },
  'user-fingerprint': {
    name: 'sign-in fingerprints',
    says: 'If you sign in: a one-way fingerprint of your user id and email, so your visits on different devices join up, and the role {site} gives you (like admin or seller). A fingerprint can be checked by someone who already knows the id or email, never turned back into one.',
  },
  posthog: {
    name: 'your PostHog id',
    says: 'If {site} also uses PostHog: the id PostHog gave your browser, kept with the pages you open, so the actions PostHog tells {owner} about (like a sign-up) join the visit that led to them.',
    when: 'posthog',
  },
  // A number a day, counted in the owner's own database: nothing about any one person reaches us.
  accounts: null,
  payments: {
    name: 'purchases',
    says: "If you buy: the amount, currency, product, the payment company's customer number and the visit that led to it. Your email is only kept as a one-way fingerprint.",
    when: 'payments',
  },
};

/** What is never kept, said to the visitor (seen.ts NEVER, in the same order). */
const NEVER_SAID: Record<string, string> = {
  'IP addresses': 'your IP address',
  'the full browser string': 'the full description your browser sends of itself',
  'what people type or copy': 'what you type or copy',
  cookies: 'cookies',
  'names, unless your site sends them': 'your name, unless you sign in and {site} sends it',
};

export interface Notice {
  title: string;
  parts: Array<{ heading: string; lines: string[]; list?: boolean }>;
  /** a button the site puts under the notice: "Stop counting my visits", and back */
  switchHtml: string;
}

const fill = (s: string, f: NoticeFacts) => s.replaceAll('{owner}', f.owner).replaceAll('{site}', f.site);
const days = (n: number) => `${n} days`;

/** The notice for one site, in English. */
export function indiaNotice(f: NoticeFacts): Notice {
  const has = (w?: When) => {
    return (
      !w ||
      (w === 'recordings'
        ? f.recordings
        : w === 'private'
          ? f.privatePages
          : w === 'posthog'
            ? Boolean(f.posthog)
            : f.payments)
    );
  };
  const kept = KEPT.filter((k) => FOR_VISITORS[k.id] && has(FOR_VISITORS[k.id]!.when));
  const collected = kept.map((k) => fill(FOR_VISITORS[k.id]!.says, f));
  // How long: the kept things with their own clock, then the rest.
  const timed = new Map<number, string[]>();
  for (const k of kept)
    if (k.days) timed.set(k.days, [...(timed.get(k.days) ?? []), fill(FOR_VISITORS[k.id]!.name, f)]);
  const keep = [...timed]
    .sort((a, b) => a[0] - b[0])
    .map(([n, what]) => `${what.join(', ').replace(/^./, (c) => c.toUpperCase())}: ${days(n)}.`);
  keep.push(`Everything else: until {owner} deletes it.`.replace('{owner}', f.owner));
  const why = [
    `To count visits and see which pages, sources and devices work well, so ${f.owner} can make ${f.site} better.`,
    ...(f.payments ? ['To see which visits led to a purchase.'] : []),
    ...(f.recordings ? ['To watch how a page was used, and fix what gets in the way.'] : []),
    'Never for advertising, and never sold.',
  ];
  return {
    title: `How ${f.owner} uses data about your visit`,
    parts: [
      {
        heading: '',
        lines: [
          `${f.owner} uses RankTape to understand how people use ${f.site}. This notice says what is collected when you visit, why, and what you can do about it. You don't need to read anything else.`,
        ],
      },
      { heading: 'What is collected', lines: collected, list: true },
      {
        heading: 'Never kept',
        lines: [`${NEVER.map((n) => fill(NEVER_SAID[n] ?? n, f)).join(', ')}.`.replace(/^./, (c) => c.toUpperCase())],
      },
      { heading: 'Why', lines: why, list: true },
      {
        heading: 'What it makes possible',
        lines: [
          `Charts of visits, pages and where visitors come from, for ${f.owner}'s team${f.recordings ? ', recordings of visits' : ''}, heatmaps of where people click, and page speed reports.`,
        ],
      },
      { heading: 'Where and how long', lines: [`On a server run by ${f.owner}, who decides how it is used.`, ...keep] },
      {
        heading: 'Your choice',
        lines: [
          'Press "Stop counting my visits" below and nothing more is sent from this browser, from that moment. Press it again to be counted again.',
        ],
      },
      {
        heading: 'Your rights',
        lines: [
          `You can ask ${f.owner} what is held about your visits, to correct or erase it, or to take back your consent, and you can raise a grievance: write to ${f.contact}. No name or address is kept, so a visit can usually be found only from what you tell us (the day, the page, or the account you signed in with).`,
        ],
      },
      {
        heading: 'Complaints',
        lines: [
          `If you are not satisfied with ${f.owner}'s answer, you can complain to the Data Protection Board of India.`,
        ],
      },
      { heading: '', lines: [`Last updated ${f.date}.`] },
    ],
    switchHtml: SWITCH,
  };
}

/** The off switch. */
export const SWITCH = `<button type="button" id="rt-off"></button>
<script>(function(b){var k='rt_ignore';function off(){try{return localStorage.getItem(k)==='true'}catch(e){return false}}function say(){b.textContent=off()?'Count my visits again':'Stop counting my visits'}b.onclick=function(){try{off()?localStorage.removeItem(k):localStorage.setItem(k,'true')}catch(e){}say()};say()})(document.getElementById('rt-off'))</script>`;

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** As plain text, to paste anywhere. */
export function noticeText(n: Notice): string {
  const out = [n.title, ''];
  for (const p of n.parts) {
    if (p.heading) out.push(p.heading);
    for (const l of p.lines) out.push(p.list ? `- ${l}` : l);
    out.push('');
  }
  return out.join('\n').trim() + '\n';
}

/** As HTML for the site's own page, every word the owner typed escaped, with the off switch under it. */
export function noticeHtml(n: Notice): string {
  const body = n.parts
    .map(
      (p) =>
        `${p.heading ? `<h3>${esc(p.heading)}</h3>\n` : ''}${p.list ? `<ul>\n${p.lines.map((l) => `<li>${esc(l)}</li>`).join('\n')}\n</ul>` : p.lines.map((l) => `<p>${esc(l)}</p>`).join('\n')}`,
    )
    .join('\n');
  return `<section id="privacy-notice">\n<h2>${esc(n.title)}</h2>\n${body}\n${n.switchHtml}\n</section>\n`;
}
