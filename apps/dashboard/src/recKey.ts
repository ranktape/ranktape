import { keysFromCode, type OwnerKey } from '@ranktape/shared/src/seal';

const DB = 'omh-keys';
const STORE = 'rec';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('This browser keeps no keys (private window?)'));
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Could not read the key'));
    });
  } finally {
    db.close();
  }
}

export async function keysHere(siteId: string): Promise<OwnerKey[]> {
  try {
    return ((await run<OwnerKey[] | undefined>('readonly', (s) => s.get(siteId))) ?? []).filter(
      (k) => k?.pair?.privateKey,
    );
  } catch (e) {
    console.warn('[rec] keys here', (e as Error).message);
    return [];
  }
}

export async function keepKey(siteId: string, key: OwnerKey): Promise<void> {
  const have = (await keysHere(siteId)).filter((k) => k.publicKey !== key.publicKey);
  await run('readwrite', (s) => s.put([key, ...have].slice(0, 5), siteId));
  known.delete(siteId);
}

const known = new Map<string, Promise<OwnerKey[]>>();
export function keysKnown(siteId: string): Promise<OwnerKey[]> {
  let k = known.get(siteId);
  if (!k) known.set(siteId, (k = keysHere(siteId)));
  return k;
}

const typed = new Map<string, string>();
export const rememberCode = (siteId: string, code: string): void => void typed.set(siteId, code);
export const codeThisVisit = (siteId: string): string | null => typed.get(siteId) ?? null;

export const keyFromCode = (code: string): Promise<OwnerKey | null> => keysFromCode(code);

export function keyFile(domain: string, code: string): string {
  return [
    `RankTape key for ${domain}`,
    '',
    code,
    '',
    'This key opens your recordings and shows who your signed-in users are. RankTape never sees it and cannot open them without it.',
    'Keep it somewhere safe, like a password manager. If it is lost, the recordings it locked can never be opened.',
    `Made ${new Date().toISOString().slice(0, 10)}.`,
    '',
  ].join('\n');
}
