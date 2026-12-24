#!/usr/bin/env node
/**
 * Deterministic TypeScript AST Rules-of-Hooks Gate for dcc-mcp-desktop.
 * Prevents React Error #300 ("Rendered more hooks than during the previous render")
 * by failing whenever any function calls a React hook (`use*`) after an early return
 * or inside a conditional branch (`if`/`else`/`switch`/`for`/`while`/`ternary`/`&&`/`||`/`??`/`try`/`catch`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');

const HOOK_RE = /^use[A-Z]/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (
      (full.endsWith('.tsx') || full.endsWith('.ts')) &&
      !full.endsWith('.d.ts') &&
      !full.includes('.test.')
    ) {
      out.push(full);
    }
  }
  return out;
}

function getHookName(node) {
  if (!ts.isCallExpression(node)) return null;
  const expr = node.expression;
  if (ts.isIdentifier(expr) && HOOK_RE.test(expr.text)) return expr.text;
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.name) &&
    HOOK_RE.test(expr.name.text)
  ) {
    return expr.name.text;
  }
  return null;
}

export function scanSourceForHookViolations(rootDir = SRC_DIR) {
  const violations = [];
  for (const filePath of walk(rootDir)) {
    const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
    const sourceText = fs.readFileSync(filePath, 'utf8');
    const sf = ts.createSourceFile(
      filePath,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    const checkFunction = (fnNode) => {
      if (!fnNode.body || !ts.isBlock(fnNode.body)) return;

      let hasAnyHook = false;
      const detectHook = (node) => {
        if (node !== fnNode && ts.isFunctionLike(node)) return;
        if (getHookName(node)) hasAnyHook = true;
        ts.forEachChild(node, detectHook);
      };
      detectHook(fnNode.body);
      if (!hasAnyHook) return;

      const fnLine = sf.getLineAndCharacterOfPosition(fnNode.getStart(sf)).line + 1;
      let sawReturnLine = null;

      const reportHooks = (node, reason) => {
        if (ts.isFunctionLike(node)) return;
        const hookName = getHookName(node);
        if (hookName) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push({
            file: rel,
            line,
            fnLine,
            hookName,
            reason,
          });
        }
        ts.forEachChild(node, (child) => reportHooks(child, reason));
      };

      const containsReturn = (node) => {
        if (ts.isFunctionLike(node)) return false;
        if (ts.isReturnStatement(node)) return true;
        let found = false;
        ts.forEachChild(node, (child) => {
          if (containsReturn(child)) found = true;
        });
        return found;
      };

      const walkStatementTop = (node) => {
        if (ts.isFunctionLike(node)) return;
        if (ts.isIfStatement(node)) {
          walkStatementTop(node.expression);
          reportHooks(node.thenStatement, 'conditional-if');
          if (node.elseStatement) reportHooks(node.elseStatement, 'conditional-else');
          return;
        }
        if (ts.isSwitchStatement(node)) {
          walkStatementTop(node.expression);
          reportHooks(node.caseBlock, 'conditional-switch');
          return;
        }
        if (
          ts.isForStatement(node) ||
          ts.isForOfStatement(node) ||
          ts.isForInStatement(node) ||
          ts.isWhileStatement(node) ||
          ts.isDoStatement(node)
        ) {
          reportHooks(node, 'loop');
          return;
        }
        if (ts.isConditionalExpression(node)) {
          walkStatementTop(node.condition);
          reportHooks(node.whenTrue, 'conditional-ternary');
          reportHooks(node.whenFalse, 'conditional-ternary');
          return;
        }
        if (
          ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
          walkStatementTop(node.left);
          reportHooks(node.right, 'conditional-short-circuit');
          return;
        }
        if (ts.isTryStatement(node)) {
          reportHooks(node.tryBlock, 'try-block');
          if (node.catchClause) reportHooks(node.catchClause.block, 'catch-block');
          return;
        }
        ts.forEachChild(node, walkStatementTop);
      };

      for (const stmt of fnNode.body.statements) {
        if (sawReturnLine !== null) {
          reportHooks(stmt, `after-early-return-L${sawReturnLine}`);
        } else {
          walkStatementTop(stmt);
          if (containsReturn(stmt)) {
            sawReturnLine = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
          }
        }
      }
    };

    const visit = (node) => {
      if (ts.isFunctionLike(node)) {
        checkFunction(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = scanSourceForHookViolations();
  if (violations.length > 0) {
    console.error(`[check-hooks] Found ${violations.length} React Rules-of-Hooks violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v.file}:${v.line} (fn@L${v.fnLine}): ${v.hookName}() [${v.reason}]`);
    }
    process.exit(1);
  }
  console.log('[check-hooks] OK: 0 conditional or post-return React Hook violations across src/');
}
