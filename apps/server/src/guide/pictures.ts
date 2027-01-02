import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dir, '../../assets/guides');

/** Left, top, width and height of the button, in thousandths of the picture. */
export type Spot = [number, number, number, number];
interface Shot {
  pic: string;
  box: Spot;
}
const index: Record<string, Array<Shot | null>> = existsSync(join(DIR, 'index.json'))
  ? JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8'))
  : {};
export const shotsOf = (guide: string): Array<Shot | null> => index[guide] ?? [];

const known = new Set(
  Object.values(index)
    .flat()
    .flatMap((s) => (s ? [s.pic] : [])),
);
const kept = new Map<string, Uint8Array<ArrayBuffer>>();
/**
 * One picture, by its name. Only names the index gives: nothing else in the folder, or outside it, can be
 * asked for.
 */
export function picture(name: string): Uint8Array<ArrayBuffer> | null {
  if (!known.has(name)) return null;
  let file = kept.get(name);
  if (!file) {
    try {
      file = new Uint8Array(readFileSync(join(DIR, name)));
    } catch (e) {
      // A picture that isn't there must not take the steps away with it: they are the answer, the picture
      // only helps.
      console.error('[guide] a picture could not be read:', name, (e as Error).message);
      return null;
    }
    kept.set(name, file);
  }
  return file;
}
export const pictureBase64 = (name: string): string | null => {
  const file = picture(name);
  return file && Buffer.from(file).toString('base64');
};
