/**
 * Google in one country and one language. The same search gives other results in India than in the United
 * States, so a place, a rival and a monthly number only mean something together with the market they were
 * read in. These are the markets our search data supplier covers, its biggest language first.
 */
const LIST: Array<[country: string, location: number, name: string, languages: string]> = [
  ['AL', 2008, 'Albania', 'sq'],
  ['DZ', 2012, 'Algeria', 'fr ar'],
  ['AO', 2024, 'Angola', 'pt'],
  ['AR', 2032, 'Argentina', 'es'],
  ['AM', 2051, 'Armenia', 'hy'],
  ['AU', 2036, 'Australia', 'en'],
  ['AT', 2040, 'Austria', 'de'],
  ['AZ', 2031, 'Azerbaijan', 'az'],
  ['BH', 2048, 'Bahrain', 'ar'],
  ['BD', 2050, 'Bangladesh', 'bn'],
  ['BE', 2056, 'Belgium', 'nl fr de'],
  ['BO', 2068, 'Bolivia', 'es'],
  ['BA', 2070, 'Bosnia and Herzegovina', 'bs'],
  ['BR', 2076, 'Brazil', 'pt'],
  ['BG', 2100, 'Bulgaria', 'bg'],
  ['BF', 2854, 'Burkina Faso', 'fr'],
  ['KH', 2116, 'Cambodia', 'en'],
  ['CM', 2120, 'Cameroon', 'fr'],
  ['CA', 2124, 'Canada', 'en fr'],
  ['CL', 2152, 'Chile', 'es'],
  ['CO', 2170, 'Colombia', 'es'],
  ['CR', 2188, 'Costa Rica', 'es'],
  ['CI', 2384, 'Côte d’Ivoire', 'fr'],
  ['HR', 2191, 'Croatia', 'hr'],
  ['CY', 2196, 'Cyprus', 'el en'],
  ['CZ', 2203, 'Czechia', 'cs'],
  ['DK', 2208, 'Denmark', 'da'],
  ['EC', 2218, 'Ecuador', 'es'],
  ['EG', 2818, 'Egypt', 'ar en'],
  ['SV', 2222, 'El Salvador', 'es'],
  ['EE', 2233, 'Estonia', 'et'],
  ['FI', 2246, 'Finland', 'fi'],
  ['FR', 2250, 'France', 'fr'],
  ['DE', 2276, 'Germany', 'de'],
  ['GH', 2288, 'Ghana', 'en'],
  ['GR', 2300, 'Greece', 'el en'],
  ['GT', 2320, 'Guatemala', 'es'],
  ['HK', 2344, 'Hong Kong', 'zh-TW en'],
  ['HU', 2348, 'Hungary', 'hu'],
  ['IN', 2356, 'India', 'en hi'],
  ['ID', 2360, 'Indonesia', 'id en'],
  ['IE', 2372, 'Ireland', 'en'],
  ['IL', 2376, 'Israel', 'he ar'],
  ['IT', 2380, 'Italy', 'it'],
  ['JP', 2392, 'Japan', 'ja'],
  ['JO', 2400, 'Jordan', 'ar'],
  ['KZ', 2398, 'Kazakhstan', 'ru'],
  ['KE', 2404, 'Kenya', 'en'],
  ['LV', 2428, 'Latvia', 'lv'],
  ['LT', 2440, 'Lithuania', 'lt'],
  ['MY', 2458, 'Malaysia', 'en ms'],
  ['MT', 2470, 'Malta', 'en'],
  ['MX', 2484, 'Mexico', 'es'],
  ['MD', 2498, 'Moldova', 'ro'],
  ['MC', 2492, 'Monaco', 'fr'],
  ['MA', 2504, 'Morocco', 'ar fr'],
  ['MM', 2104, 'Myanmar', 'en'],
  ['NL', 2528, 'Netherlands', 'nl'],
  ['NZ', 2554, 'New Zealand', 'en'],
  ['NI', 2558, 'Nicaragua', 'es'],
  ['NG', 2566, 'Nigeria', 'en'],
  ['MK', 2807, 'North Macedonia', 'mk'],
  ['NO', 2578, 'Norway', 'nb'],
  ['PK', 2586, 'Pakistan', 'en ur'],
  ['PA', 2591, 'Panama', 'es'],
  ['PY', 2600, 'Paraguay', 'es'],
  ['PE', 2604, 'Peru', 'es'],
  ['PH', 2608, 'Philippines', 'en tl'],
  ['PL', 2616, 'Poland', 'pl'],
  ['PT', 2620, 'Portugal', 'pt'],
  ['RO', 2642, 'Romania', 'ro'],
  ['SA', 2682, 'Saudi Arabia', 'ar en'],
  ['SN', 2686, 'Senegal', 'fr'],
  ['RS', 2688, 'Serbia', 'sr'],
  ['SG', 2702, 'Singapore', 'en zh-CN'],
  ['SK', 2703, 'Slovakia', 'sk'],
  ['SI', 2705, 'Slovenia', 'sl'],
  ['ZA', 2710, 'South Africa', 'en'],
  ['KR', 2410, 'South Korea', 'ko'],
  ['ES', 2724, 'Spain', 'es'],
  ['LK', 2144, 'Sri Lanka', 'en'],
  ['SE', 2752, 'Sweden', 'sv'],
  ['CH', 2756, 'Switzerland', 'de fr it'],
  ['TW', 2158, 'Taiwan', 'zh-TW'],
  ['TH', 2764, 'Thailand', 'th'],
  ['TN', 2788, 'Tunisia', 'ar'],
  ['TR', 2792, 'Türkiye', 'tr'],
  ['UA', 2804, 'Ukraine', 'uk ru'],
  ['AE', 2784, 'United Arab Emirates', 'en ar'],
  ['GB', 2826, 'United Kingdom', 'en'],
  ['US', 2840, 'United States', 'en es'],
  ['UY', 2858, 'Uruguay', 'es'],
  ['VE', 2862, 'Venezuela', 'es'],
  ['VN', 2704, 'Vietnam', 'vi en'],
];

const LANGUAGES: Record<string, string> = {
  ar: 'Arabic',
  az: 'Azeri',
  bg: 'Bulgarian',
  bn: 'Bengali',
  bs: 'Bosnian',
  cs: 'Czech',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  en: 'English',
  es: 'Spanish',
  et: 'Estonian',
  fi: 'Finnish',
  fr: 'French',
  he: 'Hebrew',
  hi: 'Hindi',
  hr: 'Croatian',
  hu: 'Hungarian',
  hy: 'Armenian',
  id: 'Indonesian',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  lt: 'Lithuanian',
  lv: 'Latvian',
  mk: 'Macedonian',
  ms: 'Malay',
  nb: 'Norwegian (Bokmål)',
  nl: 'Dutch',
  pl: 'Polish',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  sk: 'Slovak',
  sl: 'Slovenian',
  sq: 'Albanian',
  sr: 'Serbian',
  sv: 'Swedish',
  th: 'Thai',
  tl: 'Tagalog',
  tr: 'Turkish',
  uk: 'Ukrainian',
  ur: 'Urdu',
  vi: 'Vietnamese',
  'zh-CN': 'Chinese (Simplified)',
  'zh-TW': 'Chinese (Traditional)',
};

export interface Market {
  /** two letters: IN */
  country: string;
  /** Google's own number for the place */
  location: number;
  name: string;
  /** two letters, sometimes more: en, zh-TW */
  language: string;
  languageName: string;
}

export interface MarketPlace extends Omit<Market, 'language' | 'languageName'> {
  languages: Array<{ code: string; name: string }>;
}

export const MARKETS: MarketPlace[] = LIST.map(([country, location, name, languages]) => ({
  country,
  location,
  name,
  languages: languages.split(' ').map((code) => ({ code, name: LANGUAGES[code] ?? code })),
}));

const byCountry = new Map(MARKETS.map((m) => [m.country, m]));

/**
 * A country and language as a market, or null when that country isn't covered. An unknown language gives its
 * biggest.
 */
export function market(country: string, language?: string): Market | null {
  const m = byCountry.get(country.toUpperCase());
  if (!m) return null;
  const l = m.languages.find((x) => x.code === language) ?? m.languages.find((x) => x.code === 'en') ?? m.languages[0]!;
  return { country: m.country, location: m.location, name: m.name, language: l.code, languageName: l.name };
}

export const US = market('US', 'en')!;

const THE = new Set(['US', 'GB', 'AE', 'NL', 'PH']);

/** "Google in India, in English" */
export const marketWords = (m: Pick<Market, 'country' | 'name' | 'languageName'>): string =>
  `Google in ${THE.has(m.country) ? 'the ' : ''}${m.name}, in ${m.languageName}`;
