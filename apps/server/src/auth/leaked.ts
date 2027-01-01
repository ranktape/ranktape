import { createHash } from 'node:crypto';

export type Range = (prefix: string) => Promise<string>;

const ask: Range = async (prefix) => {
  const r = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { 'Add-Padding': 'true', 'User-Agent': 'RankTape' },
    signal: AbortSignal.timeout(1500),
  });
  if (!r.ok) throw new Error(`answered ${r.status}`);
  return r.text();
};
let range: Range | null = process.env.NODE_ENV === 'test' ? null : ask;
export const pretendLeaks = (r: Range | null): void => void (range = r);

export async function timesLeaked(password: string): Promise<number> {
  if (!range) return 0;
  const print = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const list = await range(print.slice(0, 5));
    const hit = list.split('\n').find((l) => l.startsWith(print.slice(5)));
    return hit ? Number(hit.split(':')[1]) || 0 : 0;
  } catch (e) {
    console.warn('[auth] the list of stolen passwords could not be asked:', (e as Error).message);
    return 0;
  }
}
