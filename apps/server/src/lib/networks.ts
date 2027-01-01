import { monthly } from './monthly';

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

const FARMS = new Set([
  16509, 14618, 15169, 396982, 8075, 14061, 16276, 24940, 213230, 63949, 20473, 45102, 37963, 45090, 132203, 31898,
  12876, 51167, 40021, 60781, 28753, 30633, 8560, 47583, 136907, 9009, 26496, 46606, 53667, 29802, 61317, 197540, 42708,
  49981, 398324, 398705, 23470, 55286, 46664, 19318, 40676, 35916, 63023, 29066, 24961, 44066, 58061, 62240, 49505,
  50673, 57043, 199524, 150436, 3223,
]);
const FARM_NAME =
  /\b(hosting|hoster|host|vps|cloud|data ?cent(er|re)|datacamp|colo(cation)?|dedicated|servers?|vserver)\b/i;
const PEOPLE = new Set([13335, 20940, 36183, 54113, 714, 6185, 22616, 62044, 55256, 54538, 36692]);

export function farmOf(ip: string): string | null {
  const list = networks.list();
  if (!list || !ip) return null;
  const f = list.get(ip) as Found | null;
  const [n, name] = [f?.autonomous_system_number ?? 0, f?.autonomous_system_organization ?? ''];
  if (!n || PEOPLE.has(n)) return null;
  return FARMS.has(n) || FARM_NAME.test(name) ? name || `AS${n}` : null;
}
