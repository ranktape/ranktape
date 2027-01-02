import { NOT_ADVISED } from '../../../../packages/shared/src/rewind';
import type { Front } from './front';
import { against, KINDS, kindOf, type Kind } from './kinds';

/**
 * A visitor who has never heard of you comes with questions: what does it cost, is it for somebody like me,
 * who makes this. A first page answers one when it says so ("$9 a month"), has a part for it ("Pricing"), or
 * leads to a page for it. The same rules read today's websites and the old copies of the web, so one can be
 * laid beside many (packages/shared/src/launches.ts). Changed one? READER in front.ts says what else has to
 * happen.
 */
export const ASKED = (Object.keys(KINDS) as Kind[]).filter((k) => !NOT_ADVISED.has(k) || k === 'about');

const IT = "(it|this|[\\p{L}\\p{N}][\\p{L}\\p{N}' .-]{0,28})";
/**
 * Headings that can hardly mean anything else, whole: "Simple, transparent pricing" is a price list, "Pricing
 * as code" is something they sell. Most small sites are one long page, and this is all that names its parts.
 * The questions are the ones people put in their list of questions.
 */
const HEADED: Array<[Kind, RegExp[]]> = [
  [
    'prices',
    [
      /^((simple|clear|fair|honest|transparent|straightforward|affordable|flexible|easy|upfront|predictable|our|one|early bird|pay as you go)( and|,| &)? )*(pricing|prices)( (plans?|options|tiers|table|details|that .+|for .+))?$/u,
      /^(our |subscription |membership )?(plans|packages)( (and|&) (pricing|prices))?$|^pricing (and|&) plans$/u,
      /^(choose|pick|find|select|get) (your|a|the) (right |perfect |best )?plan( .+)?$/u,
      /^how much (does|do|is|will|are) .+$|^what (does|will|do) .+ cost$|^what('s| is| are) (the|your) (prices?|costs?|pricing)( .+)?$|^how does (the |your )?(pricing|billing) work$/u,
      new RegExp(
        `^is ${IT} (really |completely |totally |100% )?free( (to use|forever|of charge))?$|^(do|will) i (need|have) to pay( .+)?$|^(is there|do you have|do you offer|does ${IT} have) a free (plan|version|tier)( .+)?$`,
        'u',
      ),
    ],
  ],
  [
    'how',
    [
      /^(see |learn |here's |and )?how (it|this) (all )?works$|^how (does|do) .+ work$/u,
      new RegExp(`^how ${IT} works$`, 'u'),
    ],
  ],
  [
    'docs',
    [
      /^how to (use|play|install|start|get started|set (it )?up)( .+)?$/u,
      /^(faqs?|f\.a\.q\.?s?)$|^((some |most )?(frequently|commonly|often) asked questions|common questions|questions (and|&) answers|q ?& ?a)( .+)?$/u,
      /^(your )?questions,? answered$|^(got |any |have )?(a )?questions\?? (we.ve got |we have |here are )?(some |the )?answers$/u,
    ],
  ],
  [
    'stories',
    [
      /^testimonials?$|^(see |read |hear |here's )?what .{2,40} (say|says|said|think|are saying|have to say)( about .+)?$|^don't (just )?take (our|my) word( for it)?$/u,
      /^((our|happy|real) )*(customers?|clients?|users?|success) (stories|reviews|testimonials|feedback|love)$|^case stud(y|ies)$|^(wall of love|reviews|success stories|kind words( from .+)?)$|^hear (it )?from .+$/u,
    ],
  ],
  [
    'community',
    [
      /^join (the|our|a) ([\w,]+ ){0,4}(community|discord|slack|forum)$|^community$/u,
      /^(proudly )?(trusted|used|loved) by .+$|^who (else )?(is using|uses) .+$/u,
    ],
  ],
  [
    'uses',
    [
      /^((popular|common|example|our|some|top) )*use cases?$|^who (is .+|it.?s|this is|.+ is|are .+) for$|^who (can|should) use .+$/u,
      /^(perfect|made|built|designed|great|ideal) for (you if|anyone who|everyone who) ?.*$/u,
      new RegExp(`^is ${IT} (right )?for (me|us|beginners|my .+)$`, 'u'),
    ],
  ],
  [
    'connects',
    [
      /^((our|all|popular|native|powerful|seamless) )*integrations?$|^(it )?(integrates|works|plays \w+) with .+$|^(integrate|connect) (it )?(with )?(your|the|any|all your) .*(tools?|apps?|stack|services?|platforms?|software).*$/u,
      new RegExp(`^(does|will|can) ${IT} (work|integrate|sync|connect) with .+$`, 'u'),
      /^(which|what) .*(integrations?|tools|apps|platforms|browsers|frameworks|websites|devices).* (supported|(do|does) .+ (support|work with|integrate with))$/u,
    ],
  ],
  [
    'compare',
    [
      /^how .+ compares?( to .+)?$|^how (we're|is .+|are .+) (different|better)( .+)?$|^what makes .+ (different|better|unique|special)( .+)?$|^why (is|are) .+ (different|better)( .+)?$/u,
      /^why not (just )?use .+$|^why (use|choose|pick) .+ (over|instead of) .+$|^(isn't|is) (it|this) (like|similar to|the same as|better than) .+$|^how (does|do) .+ (compare|differ|stand out)( .+)?$/u,
    ],
  ],
  [
    'about',
    [
      /^about( us| me| the (author|team|makers?|founders?|company|developer|creator))?$|^who (we are|i am|am i|are we|are you|(is|are) behind .+|made (this|it)|makes .+|(built|created|runs) .+)$/u,
      /^(our|my|the) story$|^meet (the|our|your) (team|founders?|makers?|creators?)$|^(our|the) team$|^(hi|hey|hello)( there| everyone)?[ ,!]+(i'm|i am|my name is|we're|we are) .+$/u,
    ],
  ],
  ['new', [/^what.?s new( in .+)?$|^change ?log$|^release notes$|^(latest|recent|product) updates$/u]],
  [
    'wishes',
    [
      /^((our|product|public|the) )*road ?map$|^what.?s (next|coming( next| soon)?|planned)$|^(can|how (do|can)) i (request|suggest) (a )?(new )?features?$/u,
    ],
  ],
  [
    'blog',
    [
      /^((latest |news |recent |more )?(posts |articles |news )?(from|on) )?(the|our) blog$|^blog$|^(latest|recent|featured) ((blog )?posts?|articles?|news|stories)$/u,
    ],
  ],
  ['learn', [/^(guides|tutorials)$|^(free |learning )resources$/u]],
  [
    'partners',
    [
      /^(((become|be) (a|an|our) )|our )?(affiliate|partner|referral)s?( program(me)?)?$|^(is there|do you have|do you offer) an? (affiliate|referral|partner) program(me)?$/u,
    ],
  ],
  ['templates', [/^((free|ready-made|popular|our|start (from|with) a) )*templates?$/u]],
  ['tools', [/^((our|more|explore) )*free ([\w-]+ )?(tools|checks|calculators|generators)$/u]],
  [
    'api',
    [
      /^(rest |public |open |simple |powerful |developer |our )*api$|^(for|built for) developers$|^((100%|fully|free and|proudly|completely) )*open[- ]source$/u,
      new RegExp(
        `^(is there|do you have|does ${IT} have) an? (public )?api( .+)?$|^is ${IT} open[- ]source$|^can i self[- ]?host( .+)?$`,
        'u',
      ),
    ],
  ],
];
/** The longest of those has fewer words than this. */
const A_HEADING = 14;

/**
 * What a link or a button is called when all it does is lead to one of them. As a heading most of these say
 * too little.
 */
const NAMED: Array<[Kind, RegExp]> = [
  [
    'prices',
    /^(see |view |check |our |compare |all )?(the |our )?(pricing|prices|plans|plans (and|&) pricing|pricing (and|&) plans)( plans| page)?$/u,
  ],
  ['how', /^((see|learn|watch|find out) )?how (it|this) works$/u],
  [
    'docs',
    /^((read|view|see|browse|open) )?(the |our )?(docs?|documentation|help|help (center|centre|desk|docs?|pages)|support( center| centre)?|faqs?|knowledge ?base|user (guide|manual)|getting started( guide)?|q ?& ?a)$/u,
  ],
  ['blog', /^((read|visit) )?(the |our |my )?(blog|articles|journal)$/u],
  [
    'about',
    /^(about|about (us|me)|who (we are|am i)|(our|my) story|(meet )?(the|our) (team|company|founders?|makers?)|company|team|(contact (&|and) )?about)$/u,
  ],
  [
    'stories',
    /^((read|see|our|more|all) )*(customers|customer (stories|reviews)|case studies|success stories|testimonials|reviews|wall of love)$/u,
  ],
  ['uses', /^(use cases?|solutions|industries|who (it's|is it|this is|is this) for)$/u],
  ['compare', /^(compare|comparisons?|alternatives|how we compare)$/u],
  ['connects', /^((see|all|view|browse|explore|our) )*(integrations?|plugins|add-?ons)$/u],
  ['learn', /^((free|our|all) )*(guides?|tutorials?|learn|academy|resources|courses?|learning center)$/u],
  ['templates', /^((browse|free|all|see|view|explore|our) )*(templates|examples|gallery|showcase)$/u],
  ['tools', /^((our|more|all) )*free tools$/u],
  [
    'community',
    /^((join|visit) )?(the |our )?(community|forums?|discord( server| community)?|slack (community|channel|group)|telegram group|subreddit)$|^join (us on |our |the )?(discord|slack|telegram)$/u,
  ],
  ['new', /^((see|read) )?(the |our )?(change ?log|what's new|release notes|releases|(product )?updates)$/u],
  [
    'wishes',
    /^((see|view) )?(the |our |public )*(road ?map|feature requests?|wish ?list)$|^(request|suggest) (a )?features?$/u,
  ],
  [
    'api',
    /^(the |our )*(api|api (docs?|documentation|reference)|developers?|for developers|developer (docs?|portal|hub)|sdks?|open[- ]source|source( code)?|(view |see |star |fork |get )?(it |us |the (source|code) |this project )?(on )?github( repo(sitory)?)?|(view|see) (the )?(source|code)( code)?)$/u,
  ],
  [
    'partners',
    /^((become|be) (a|an|our) )?(affiliates?|partners?|resellers?|ambassadors?)( program(me)?)?$|^(referral|affiliate|partner) program(me)?$|^refer a friend$/u,
  ],
  ['data', /^((our|original) )?(research|benchmarks|statistics)$/u],
];

const tidy = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{N}'&,./!?% -]+/gu, ' ')
    .replace(/[\s.,!?:-]+$/, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\s+/g, ' ');

/** What a part of a page is for, told from its heading. */
export function headed(heading: string, site = ''): Kind | null {
  const said = tidy(heading);
  // "Hi there! I’m Tom. I am a developer from the UK and I love …": the first words say it.
  if (/^(hi|hey|hello)\b.{0,16}\b(i'm|i am|my name is) /.test(said) || aboutIt(said, site)) return 'about';
  if (!said || said.split(' ').length >= A_HEADING) return null;
  if (/ (vs|versus)\.? /.test(said) && against(said.replace(/[^\p{L}\p{N}]+/gu, '-'), site)) return 'compare';
  // "Simple pricing. No sales calls.": the first sentence names the part, the rest sells it.
  const first = tidy(said.split(/[.!] /)[0]!);
  return HEADED.find(([, list]) => list.some((re) => re.test(said) || re.test(first)))?.[0] ?? null;
}

/**
 * Where a link or a button leads, told from its words alone: a menu may be buttons, and an address can say
 * nothing.
 */
export function named(words: string, site = '', to = ''): Kind | null {
  const said = tidy(words);
  if (aboutIt(said, site)) return 'about';
  const kind = said && said.length <= 40 ? (NAMED.find(([, re]) => re.test(said))?.[0] ?? null) : null;
  // "GitHub" may lead to the code of this, or to everything its maker ever did.
  return kind === 'api' && said.includes('github') && !REPOSITORY.test(to) ? null : kind;
}
/** "About Acme" on acme.com. "About the game" is about the game. */
const aboutIt = (said: string, site: string): boolean =>
  said.startsWith('about ') && said.length < 40 && alike(said.slice(6), site);
const REPOSITORY = /^(?:https?:)?\/\/(?:www\.)?(?:github|gitlab)\.com\/([\w.-]+)\/([\w.-]+)/i;

/** A button that sells. With a price anywhere on the page, that is what it costs. */
export const sells = (words: string): boolean =>
  /^(buy|order|pre-?order|purchase|add to (cart|basket|bag))\b/.test(tidy(words));
/** The first price in a text. "$0.00" is an empty basket. */
export function priceIn(text: string): string | null {
  for (const [price] of text.matchAll(PRICE)) if (/[1-9]/.test(price)) return price;
  return null;
}

/**
 * Money a person would pay for something: "$45,000 a year" is somebody's salary. Where a coin is worth
 * little, prices are longer.
 */
const MONEY =
  '(?:(?:[$€£]|USD |EUR |GBP )\\s?\\d{1,4}(?:[.,]\\d{1,2})?|(?:[₹¥₩₺]|INR |Rs\\.? ?)\\s?\\d{1,3}(?:[,.]?\\d{3})?)(?![\\d.,]{0,9}\\d)';
const FOR_EACH =
  '(?:mo|mth|month|months|yr|year|annum|week|wk|day|user|seat|member|person|site|website|project|credit|minute|hour|page|mois|mes|m[eê]s|monat|jahr|ann?o)';
const PRICE = new RegExp(MONEY, 'giu');
const CROWD =
  '(?:\\d[\\d,.]{0,9}(?:\\s?[km](?!\\p{L}))?\\+?(?: \\p{L}{3,14})?|thousands|hundreds|millions|teams?|people|companies|developers|designers|founders|makers|creators|engineers|professionals|startups|brands|businesses|students|teachers|freelancers|marketers|agencies|folks|leading|top|the (?:best|world))';
/** Said in the middle of a text, where no heading names it. */
const SAID: Array<[Kind, RegExp]> = [
  [
    'prices',
    new RegExp(
      `${MONEY}\\s{0,3}(?:USD\\s?|EUR\\s?)?(?:\\/|per|a|an|each|every|one[- ]time|once\\b|lifetime\\b|billed)\\s{0,3}(?:${FOR_EACH}\\b|(?<=time|once|lifetime|billed))|\\b\\d[\\d,.]{0,9}\\s?[€$£₹]\\s{0,3}(?:\\/|per|par|pro|al|por|a)\\s{0,3}${FOR_EACH}\\b`,
      'iu',
    ),
  ],
  [
    'prices',
    /\b(?:100% free|(?:completely|totally|entirely|absolutely|always|forever) free|free (?:forever|for (?:everyone|everybody|life|ever|all|personal use)|of charge|to use|to play|and open[- ]source|&(?:amp;)? open[- ]source|, open[- ]source|plan\b|tier\b)|(?:it.?s|is|are) (?:and always will be |and will always be |currently )?free(?: (?:to use|to play|while|during|for (?!\d))|[.!,;)]| ?$)|costs? (?:you )?nothing|pay what you want|no (?:cost|charge|fees?)(?: (?:to|for|at all|whatsoever|ever)\b|[.!,;)]| ?$))/iu,
  ],
  [
    'community',
    new RegExp(
      `\\b(?:trusted|used|loved) (?:and (?:trusted|used|loved) )?by (?:over |more than |the |many |some of |\\w+ of )?${CROWD}(?![\\p{L}\\p{N}])|\\bjoin (?:over |more than |the )?\\d[\\d,.]{0,9}\\s?[km]?\\+? (?:other |happy )?(?:teams|people|companies|developers|designers|founders|makers|creators|engineers|customers|users|businesses|students|freelancers)\\b`,
      'iu',
    ),
  ],
];
/** The longest of those, so none is cut in two where one piece of text ends and the next begins. */
export const A_SAYING = 90;
/** What a piece of text says outright: each kind with the words that say it. */
export function said(text: string, yet: (kind: Kind) => boolean): Array<[Kind, string]> {
  const out: Array<[Kind, string]> = [];
  for (const [kind, re] of SAID) {
    if (yet(kind) || out.some(([k]) => k === kind)) continue;
    const m = re.exec(text);
    if (m) out.push([kind, m[0]]);
  }
  return out;
}

/**
 * "Made with love by", with a link right after it: that is who makes it. "Website made by" is who made the
 * website.
 */
const BY =
  /(?:^|[^\p{L}])(?:made|built|created|crafted|developed|coded|founded|run|brought to you|an? (?:[\w-]+ )?(?:product|project|tool|app|creation|experiment))\b(?: in [\p{L} ,]{2,24})?(?: with\b[^.]{1,30}?)?\s+(?:by|of)\s*$/iu;
const OF_THE_SITE =
  /\b(?:web ?site|site|web ?page|theme|template|design(?:ed)?|icons?|logo|photos?|illustrations?|images?|fonts?|artwork|music)\b[^.]{0,24}$/iu;
export function madeBy(before: string): boolean {
  const m = BY.exec(before.slice(-80));
  return (
    m !== null &&
    !OF_THE_SITE.test(
      before
        .slice(-80)
        .slice(0, m.index + 1)
        .slice(-40),
    )
  );
}

/** Doors a small site leaves to others: its Discord, its public roadmap, a help centre somebody else runs. */
const ELSEWHERE: Array<[Kind, RegExp]> = [
  [
    'community',
    /^(discord\.(gg|com\/invite)|t\.me|join\.slack\.com|[\w-]+\.slack\.com|chat\.whatsapp\.com|[\w-]+\.(discourse\.group|circle\.so)|(www\.)?facebook\.com\/groups)\/|^((www|old)\.)?reddit\.com\/r\/\w+\/?$/,
  ],
  [
    'wishes',
    /^([\w-]+\.(canny\.io|nolt\.io|frill\.co|featurebase\.app|upvoty\.com|productlane\.com|sleekplan\.app)|trello\.com\/b|(app\.)?productboard\.com|portal\.productboard\.com|feedback\.userreport\.com)\//,
  ],
  [
    'docs',
    /^[\w-]+\.(gitbook\.io|readme\.io|readthedocs\.io|helpscoutdocs\.com|crisp\.help|zendesk\.com|freshdesk\.com|mintlify\.app|helpkit\.so|tawk\.help|intercom\.help)\/|^intercom\.help\//,
  ],
  [
    'blog',
    /^(medium\.com\/(@|[\w-]+$)|[\w-]+\.(medium\.com|substack\.com|hashnode\.dev|ghost\.io|beehiiv\.com)\/|dev\.to\/)/,
  ],
  ['new', /^([\w-]+\.(headwayapp\.co|announcekit\.app|beamer\.com)|headwayapp\.co)\//],
];
/**
 * What a link to somebody else's address leads to, when it is one of those, or when its code lies there under
 * its name.
 */
export function elsewhere(to: URL, site: string): Kind | null {
  if (!/^https?:$/.test(to.protocol)) return null;
  const at = `${to.hostname.toLowerCase()}${to.pathname}`;
  // A program that writes back is nobody's meeting place.
  if (/^t\.me\/\w*bot$/i.test(at)) return null;
  const code = REPOSITORY.exec(to.href);
  if (code) return code.slice(1).some((name) => alike(name, site)) ? 'api' : null;
  return ELSEWHERE.find(([, re]) => re.test(at))?.[0] ?? null;
}
/** "koko-analytics" is kokoanalytics.com's. A short name has to be the very same. */
function alike(name: string, site: string): boolean {
  const [a, b] = [name, site.split('.')[0]!].map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) as [
    string,
    string,
  ];
  return a === b || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a)));
}

/**
 * The questions a first page answers, in the order of KINDS, each with what answers it: “$9 a month”, or
 * "/pricing".
 */
export function proofOf(front: Pick<Front, 'links' | 'says'>, site: string): Map<Kind, string> {
  const by = new Map<Kind, string>();
  // An address stands as it is, words stand in quotes.
  for (const [k, words] of front.says)
    if (!by.has(k)) by.set(k, /^#|^[\w.-]+\.[a-z]{2,}\//i.test(words) ? words : `“${words}”`);
  for (const p of front.links) {
    const k = kindOf(p, site);
    if (k && !by.has(k)) by.set(k, p.door ? `${p.door}.${site}${p.path}` : p.path.replace(/^\/#/, '#'));
  }
  return new Map(ASKED.flatMap((k) => (by.has(k) ? [[k, by.get(k)!] as const] : [])));
}
export const answeredBy = (front: Pick<Front, 'links' | 'says'>, site: string): Kind[] => [
  ...proofOf(front, site).keys(),
];
