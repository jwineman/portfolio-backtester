#!/usr/bin/env node
/**
 * Zero-dependency TypeScript AST lint rule enforcing explicit `catch (err) { ... }` handling.
 *
 * Rejects:
 *   1. Optional catch bindings (`catch {` without a parameter name).
 *   2. Empty catch blocks (`catch (err) {}`).
 *
 * Paired with `noUnusedLocals: true` in `tsconfig.json`, every `catch` clause must both bind
 * and meaningfully use (log, wrap, rethrow, or handle) the caught error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');
const srcDir = path.join(frontendDir, 'src');

function collectSourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

const violations = [];

for (const filePath of collectSourceFiles(srcDir)) {
  const content = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);

  function visit(node) {
    if (ts.isCatchClause(node)) {
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const rel = path.relative(frontendDir, filePath);
      if (!node.variableDeclaration) {
        violations.push(
          `${rel}:${line + 1}:${character + 1} Bare \`catch {\` is disallowed — bind and handle \`catch (err) {\`.`
        );
      } else if (node.block.statements.length === 0) {
        violations.push(
          `${rel}:${line + 1}:${character + 1} Empty \`catch\` block is disallowed — log, rethrow, or handle the error.`
        );
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

if (violations.length > 0) {
  console.error(`Catch-handling lint failed (${violations.length} violation${violations.length === 1 ? '' : 's'}):`);
  for (const msg of violations) {
    console.error(`  ${msg}`);
  }
  process.exit(1);
}

console.log('Catch-handling lint passed.');
