import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { db, numbered } from './sql';

/**
 * Every SQL statement in the server's code must be valid on Postgres, including ones on paths no test runs:
 * wrong columns, leftover SQLite syntax and parameters Postgres can't type all fail here instead of in
 * production. Each statement is prepared against the real schema, never executed.
 */

const ROOT = join(import.meta.dir, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) sourceFiles(file, out);
    else if (file.endsWith('.ts') && !file.endsWith('.test.ts')) out.push(file);
  }
  return out;
}

interface Statement {
  where: string;
  sql: string;
}

/**
 * The text of a string or template, following ${names} to constants in the same file. null when it can't be
 * known.
 */
function textOf(node: ts.Node, consts: Map<string, ts.Node>, src: ts.SourceFile, depth = 0): string | null {
  if (depth > 6) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isIdentifier(node)) {
    const found = consts.get(node.text);
    return found ? textOf(found, consts, src, depth + 1) : null;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const part = textOf(span.expression, consts, src, depth + 1);
      if (part === null) return null;
      out += part + span.literal.text;
    }
    return out;
  }
  return null;
}

function statementsIn(file: string): { found: Statement[]; unknown: number } {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Node>();
  const found: Statement[] = [];
  let unknown = 0;
  const collect = (n: ts.Node) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isStringLiteralLike(n.initializer) || ts.isTemplateExpression(n.initializer))
    )
      consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(src);
  // A rule imported from another file of the server (SALE_ROW from analytics/money.ts): its plain text is
  // followed too.
  for (const st of src.statements) {
    if (
      !ts.isImportDeclaration(st) ||
      !ts.isStringLiteral(st.moduleSpecifier) ||
      !st.moduleSpecifier.text.startsWith('.')
    )
      continue;
    const named = st.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const from = join(file, '..', `${st.moduleSpecifier.text}.ts`);
    let other: ts.SourceFile;
    try {
      other = ts.createSourceFile(from, readFileSync(from, 'utf8'), ts.ScriptTarget.Latest, true);
    } catch {
      continue;
    }
    for (const el of named.elements) {
      const name = (el.propertyName ?? el.name).text;
      for (const top of other.statements) {
        if (!ts.isVariableStatement(top)) continue;
        for (const d of top.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer && ts.isStringLiteralLike(d.initializer))
            consts.set(el.name.text, d.initializer);
        }
      }
    }
  }
  const add = (node: ts.Node) => {
    const sql = textOf(node, consts, src);
    const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
    if (sql === null) unknown++;
    else found.push({ where: `${relative(ROOT, file)}:${line}`, sql });
  };
  const visit = (n: ts.Node) => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.expression.getText(src) === 'db' &&
      n.arguments[0]
    ) {
      const method = n.expression.name.text;
      if (['get', 'all', 'run'].includes(method)) add(n.arguments[0]);
      // db.together([[sql, ...values], …]): each write is checked on its own.
      else if (method === 'together' && ts.isArrayLiteralExpression(n.arguments[0])) {
        for (const w of n.arguments[0].elements) {
          if (ts.isArrayLiteralExpression(w) && w.elements[0]) add(w.elements[0]);
          else unknown++;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return { found, unknown };
}

describe('SQL in the code', () => {
  test('every statement is valid on Postgres', async () => {
    const all: Statement[] = [];
    let unknown = 0;
    for (const file of sourceFiles(ROOT)) {
      const r = statementsIn(file);
      all.push(...r.found);
      unknown += r.unknown;
    }
    const failures: string[] = [];
    let i = 0;
    for (const s of all) {
      const name = `sql_check_${i++}`;
      try {
        // One transaction, so both steps use the same connection.
        await db.tx(async () => {
          await db.exec(`PREPARE ${name} AS ${numbered(s.sql)}`);
          await db.exec(`DEALLOCATE ${name}`);
        });
      } catch (e) {
        failures.push(`${s.where}: ${(e as Error).message}\n    ${s.sql.replace(/\s+/g, ' ').slice(0, 180)}`);
      }
    }
    expect(failures).toEqual([]);
    // Guards the check itself: it must really be reading the code.
    expect(all.length).toBeGreaterThan(200);
    // Built at runtime (lists of placeholders, table names), so they can't be checked here. Keep this small.
    expect(unknown).toBeLessThan(25);
  }, 30_000);
});
