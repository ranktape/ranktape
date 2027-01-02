import { monthly } from './monthly';
import type { Mmdb } from './mmdb';

/**
 * Whose network an address belongs to: a home or phone company, or a place full of rented servers. From
 * DB-IP's free monthly list ("IP to ASN Lite", kept by monthly.ts). Nobody browses the web from a server
 * farm, but people do pass through one: a VPN, a company's safe browser. So this is one sign among several
 * (ingest/posing.ts) and never decides by itself. Other tools throw all of these visits away, and the real
 * people behind a VPN with them.
 */
type Found = { autonomous_system_number?: number; autonomous_system_organization?: string };

const networks = monthly({
  file: 'dbip-asn-lite',
  name: 'the list of networks',
  tag: 'networks',
  check: (list) => {
    const owner = (ip: string) => (list.get(ip) as Found | null)?.autonomous_system_number;
    if (owner('8.8.8.8') !== 15169 || owner('1.1.1.1') !== 13335)
      throw new Error("the list of networks doesn't know the addresses everybody knows");
  },
});

export const networksFrom = networks.from;
export const startNetworks = networks.start;
export const networksForTests = (made: Mmdb | null, m = ''): void => networks.forTests(made, m);

const FARMS = new Set([
  16509, 14618, 15169, 396982, 8075, 14061, 16276, 24940, 213230, 63949, 20473, 45102, 37963, 45090, 132203, 31898,
  12876, 51167, 40021, 60781, 28753, 30633, 8560, 47583, 136907, 9009, 26496, 46606, 53667, 29802, 61317, 197540, 42708,
  49981, 398324, 398705, 23470, 55286, 46664, 19318, 40676, 35916, 63023, 29066, 24961, 44066, 58061, 62240, 49505,
  50673, 57043, 199524, 150436, 3223,
]);
/** And everybody who calls themselves one: 1,312 of the list's 83,557 networks. */
const FARM_NAME =
  /\b(hosting|hoster|host|vps|cloud|data ?cent(er|re)|datacamp|colo(cation)?|dedicated|servers?|vserver)\b/i;
/**
 * Real people come out of these: Apple's Private Relay (through Cloudflare, Akamai and Fastly), Cloudflare's
 * WARP, and the safe browsers companies put their staff behind (Zscaler, Netskope, Palo Alto, Cisco).
 */
const PEOPLE = new Set([13335, 20940, 36183, 54113, 714, 6185, 22616, 62044, 55256, 54538, 36692]);

/**
 * The company behind a server farm this address belongs to, or null: a home, a phone, an office, or not
 * known.
 */
export function farmOf(ip: string): string | null {
  const list = networks.list();
  if (!list || !ip) return null;
  const f = list.get(ip) as Found | null;
  const [n, name] = [f?.autonomous_system_number ?? 0, f?.autonomous_system_organization ?? ''];
  if (!n || PEOPLE.has(n)) return null;
  return FARMS.has(n) || FARM_NAME.test(name) ? name || `AS${n}` : null;
}
