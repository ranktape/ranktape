import type { Book, Link } from '../../apps/server/src/linkmap/book';
import { realScale } from '../../apps/server/src/linkmap/little-web';

/**
 * A few made-up websites, standing on the real web's curve: enough of a web for the demo shop's domain to be
 * worked out by the same code that reads the real map (linkmap/watch.ts).
 */

interface Made {
  place: number;
  /** websites it links to */
  gives: number;
  /** websites that link to it, when that is all that is known */
  linked?: number;
}

const BIG: Record<string, Made> = {
  'smallshopweekly.example': { place: 61_000, gives: 74, linked: 1_510 },
  'freelancetools.example': { place: 48_200, gives: 212 },
  'accountantsdesk.example': { place: 96_000, gives: 130 },
  'opentemplates.example': { place: 214_000, gives: 88, linked: 470 },
  'invoicehelp.example': { place: 640_000, gives: 41, linked: 190 },
  'bengalurumakers.example': { place: 1_350_000, gives: 29 },
};
/** People with a small website of their own who once wrote the shop's name down. */
const SMALL =
  'asha-designs kiranwrites studio-nila paperandpixel ravi-codes thelogoguy meera-translates noon-films hillstationcamera pune-photographers slowsocials verandahstudio inkandrupee desk41 coconutcopy madrasmotion theeditfolk oneperson-agency jaipurblocks sitar-studio blueauto tealeafbooks rangolilabs monsoonmusic kolkatakerning chaiandcode quietconsulting lotuslegal bansuribeats saffronstrategy tinytaxdesk'
    .split(' ')
    .map((n, i): [string, Made] => [`${n}.example`, { place: 2_100_000 + i * 760_000, gives: 18 + ((i * 7) % 45) }]);

const THEIRS: Record<string, Made> = {
  'contoso.example': { place: 74_300, gives: 96, linked: 1_240 },
  'fabrikam.example': { place: 168_400, gives: 61, linked: 860 },
  'northwind.example': { place: 622_000, gives: 44, linked: 310 },
  // The link that came after the map.
  'gstdiary.example': { place: 187_000, gives: 52 },
  'wikipedia.org': { place: 41, gives: 1_300_992, linked: 2_262_870 },
  'producthunt.com': { place: 776, gives: 177, linked: 38_888 },
  'indiehackers.com': { place: 16_568, gives: 1, linked: 6_117 },
};

/**
 * Google's first ten for "invoice generator free", made up like the shop: six places to make one, and what
 * else is there.
 */
export const PAGE_ONE: Array<{ url: string; title: string }> = [
  { url: 'https://fabrikam.example/free-invoice-generator', title: 'Free Invoice Generator' },
  { url: 'https://invoicehelp.example/invoice-generator', title: 'Invoice Generator: Make an Invoice Online' },
  { url: 'https://contoso.example/invoice-generator', title: 'Free Invoice Generator | Contoso' },
  { url: 'https://opentemplates.example/invoice-templates', title: 'Free Invoice Templates to Download' },
  { url: 'https://quickbill.example/invoice-generator', title: 'Invoice Generator Without Sign-up' },
  { url: 'https://toolsreviewed.example/best-free-invoice-generators', title: '9 Best Free Invoice Generators' },
  { url: 'https://billmaker.example/invoice-maker', title: 'Invoice Maker' },
  {
    url: 'https://askshopkeepers.example/forum/free-invoice-generator',
    title: 'Which free invoice generator do you use? - Forum',
  },
  { url: 'https://smallshopweekly.example/guides/how-to-make-an-invoice', title: 'How to Make an Invoice' },
  { url: 'https://paperbill.example/invoice-generator', title: 'Online Invoice Generator' },
];
/** Those of them that have nothing else to do with the shop. */
const STRANGERS: Record<string, Made> = {
  'toolsreviewed.example': { place: 40_000, gives: 610, linked: 1_980 },
  'askshopkeepers.example': { place: 320_000, gives: 940, linked: 260 },
  'paperbill.example': { place: 1_350_000, gives: 9, linked: 38 },
  'quickbill.example': { place: 2_310_000, gives: 12, linked: 21 },
  'billmaker.example': { place: 7_190_000, gives: 5, linked: 6 },
};

/**
 * The shop's own page in the book: its links in `from`, and the place they bring it by the map's own
 * arithmetic.
 */
export function demoBook(map: string, own: string, small: number): Book {
  const scale = realScale();
  const web = new Map<string, Made>([
    ...Object.entries(BIG),
    ...SMALL,
    ...Object.entries(THEIRS),
    ...Object.entries(STRANGERS),
    [own, { place: 0, gives: 3 }],
  ]);
  const names = [...web.keys()];
  const at = (id: number) => web.get(names[id]!)!;
  const from = [...Object.keys(BIG), ...SMALL.slice(0, small).map(([n]) => n)]
    .map((n): Link => ({ id: names.indexOf(n), share: scale.scoreAt(web.get(n)!.place) / web.get(n)!.gives }))
    .sort((a, b) => b.share - a.share);
  web.get(own)!.place = scale.placeAt(scale.base + 0.85 * from.reduce((a, l) => a + l.share, 0));
  const each = <T>(ids: number[], of: (id: number) => T) => Promise.resolve(new Map(ids.map((id) => [id, of(id)])));
  return {
    scale,
    meta: { map, sites: scale.sites, base: scale.base },
    find: (host: string) => Promise.resolve(web.has(host) ? names.indexOf(host) : null),
    places: (ids: number[]) => each(ids, (id) => at(id).place),
    gives: (ids: number[]) => each(ids, (id) => at(id).gives),
    names: (ids: number[]) => each(ids, (id) => names[id]!),
    links: (id: number) =>
      Promise.resolve(names[id] === own ? { count: from.length, kept: from } : { count: at(id).linked ?? 0, kept: [] }),
  } as unknown as Book;
}
