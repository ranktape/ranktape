import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const DB_DIR = import.meta.dir;
const SRC = join(DB_DIR, '..');
const schema = readFileSync(join(DB_DIR, 'clickhouse.ts'), 'utf8');

function tableColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const m of schema.matchAll(/CREATE TABLE IF NOT EXISTS \$\{DB\}\.(\w+) \(([\s\S]*?)\n\s*\)/g)) {
    const cols = new Set<string>();
    for (const line of m[2]!.split('\n')) {
      const c = line.match(/^\s+([a-z_][a-z0-9_]*)\s+[A-Z]/);
      if (c) cols.add(c[1]!);
    }
    tables.set(m[1]!, cols);
  }
  for (const m of schema.matchAll(/ALTER TABLE \$\{DB\}\.(\w+) ADD COLUMN IF NOT EXISTS (\w+)/g))
    tables.get(m[1]!)?.add(m[2]!);
  return tables;
}

function tableConstants(): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of schema.matchAll(/export const ([A-Z_]+) = `\$\{DB\}\.(\w+)`/g)) map.set(m[1]!, m[2]!);
  return map;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

function bareWords(clause: string): string[] {
  const words: string[] = [];
  let depth = 0;
  for (const m of clause.matchAll(/\(|\)|'[^']*'|\{[^}]*\}|[A-Za-z_][A-Za-z0-9_.]*(\s*\()?/g)) {
    const t = m[0];
    if (t === '(') depth++;
    else if (t === ')') depth--;
    else if (t.endsWith('(')) depth++;
    else if (depth === 0 && /^[a-z_]/.test(t)) words.push(t);
  }
  return words;
}

function problems(): string[] {
  const columns = tableColumns();
  const constants = tableConstants();
  const found: string[] = [];
  for (const file of sourceFiles(SRC)) {
    for (const sql of readFileSync(file, 'utf8').split('`')) {
      if (!/\bSELECT\b/.test(sql) || !/\bGROUP BY\b/.test(sql)) continue;
      const from = [...sql.matchAll(/\bFROM\s+(\$\{([A-Z_]+)\}|\()/g)];
      if (from.length !== 1 || from[0]![1] === '(') continue;
      const cols = columns.get(constants.get(from[0]![2]!) ?? '');
      if (!cols) continue;
      const keys = new Set(
        bareWords(sql.match(/\bGROUP BY\s+([\s\S]*?)(?=\bHAVING\b|\bORDER BY\b|\bLIMIT\b|\bSETTINGS\b|$)/)?.[1] ?? ''),
      );
      for (const [, clause, words] of [
        ...sql.matchAll(/\b(ORDER BY|HAVING)\s+([\s\S]*?)(?=\bORDER BY\b|\bLIMIT\b|\bSETTINGS\b|\bWITH FILL\b|$)/g),
      ]) {
        for (const w of bareWords(words!)) {
          if (cols.has(w) && !keys.has(w) && !/^(asc|desc|and|or|not|nulls|first|last)$/i.test(w)) {
            found.push(
              `${relative(SRC, file)}: ${clause} ${w} means the column ${w}, not a total. Use an aggregate, like sum(${w}).`,
            );
          }
        }
      }
    }
  }
  return found;
}

test('reads the tables it checks against', () => {
  const columns = tableColumns();
  expect(columns.get('events')?.has('revenue')).toBe(true);
  expect(columns.get('events')?.has('lat')).toBe(true);
  expect(columns.get('gsc')?.has('impressions')).toBe(true);
  expect(tableConstants().get('GSC')).toBe('gsc');
});

test('catches a sort by a column hiding behind a total of the same name', () => {
  expect(bareWords('impressions DESC LIMIT 5')).toContain('impressions');
  expect(bareWords('sum(impressions) DESC')).not.toContain('impressions');
  expect(bareWords("visitors > 0 OR countIf(type = 'revenue') > 0")).toEqual(['visitors']);
});

test('no query sorts or filters by a raw column after adding things up', () => {
  expect(problems()).toEqual([]);
});
