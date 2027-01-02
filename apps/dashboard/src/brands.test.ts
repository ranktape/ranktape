import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { RARE_NAMES, RARE_ORG_NAMES } from './components/logoNames';
import { RARE, RARE_ORGS } from './components/logosRare';

/**
 * A mark asked for by a name we don't have draws nothing, or a grey stand-in, and nobody notices. So every
 * name written in the code is one we have.
 */
test('every logo asked for by name exists', async () => {
  // Read as text: the file itself needs a browser.
  const logos = await Bun.file(`${import.meta.dir}/components/logos.tsx`).text();
  const from = logos.indexOf('const BRANDS');
  const common = [...logos.slice(from, logos.indexOf('\n};', from)).matchAll(/^\s+(?:'([^'\n]+)'|(\w+)):/gm)].map(
    (m) => m[1] ?? m[2]!,
  );
  const have = new Set([...common, ...RARE_NAMES]);
  // One place each: a name in both lists would be fetched for nothing.
  expect(common.filter((n) => RARE_NAMES.has(n))).toEqual([]);
  expect(have.size).toBeGreaterThan(100);
  const missing: string[] = [];
  for await (const file of new Glob('**/*.tsx').scan(import.meta.dir)) {
    const src = await Bun.file(`${import.meta.dir}/${file}`).text();
    const names = [
      ...[...src.matchAll(/<(?:BrandIcon|AppLogo) (?:name|app)="([^"]+)"/g)].map((m) => m[1]!),
      // the maps from what an AI calls itself to its logo
      ...[...src.matchAll(/const AGENT_LOGO[^=]*= \{([^}]*)\}/g)].flatMap((m) =>
        [...m[1]!.matchAll(/: '([^']+)'/g)].map((x) => x[1]!),
      ),
      ...[...src.matchAll(/const BRAND: [^=]*= \[([\s\S]*?)\n\];/g)].flatMap((m) =>
        [...m[1]!.matchAll(/, '([^']+)'\]/g)].map((x) => x[1]!),
      ),
      // a fixed row of logos
      ...[...src.matchAll(/\{\[((?:'[^']+',? ?)+)\]\.map\(\((\w+)\) => \(\s*<LogoTile[^>]*>\s*<BrandIcon/g)].flatMap(
        (m) => [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!),
      ),
    ];
    for (const n of names) if (!have.has(n)) missing.push(`${file}: ${n}`);
  }
  expect(missing).toEqual([]);
});

test('a logo that comes later is really in the file that brings it, and nothing else is', () => {
  expect(Object.keys(RARE).sort()).toEqual([...RARE_NAMES].sort());
  expect(Object.keys(RARE_ORGS).sort()).toEqual([...RARE_ORG_NAMES].sort());
});
