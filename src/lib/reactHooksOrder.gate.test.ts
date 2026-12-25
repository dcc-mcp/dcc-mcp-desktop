import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sourceDirectory = path.resolve(import.meta.dirname, '..');
const HOOK_NAME_RE = /^use[A-Z0-9_]/;

interface HookOrderViolation {
  file: string;
  component: string;
  hook: string;
  hookLine: number;
  reason: string;
}

function listSourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'vendor') return [];
      return listSourceFiles(entryPath);
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) return [];
    if (/\.test\.(ts|tsx)$/.test(entry.name)) return [];
    return [entryPath];
  });
}

function findHookOrderViolations(filePath: string, sourceText: string): HookOrderViolation[] {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const violations: HookOrderViolation[] = [];

  const getLine = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  function statementContainsReturn(node: ts.Node): boolean {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
    if (ts.isReturnStatement(node)) return true;
    let found = false;
    ts.forEachChild(node, (child) => {
      if (statementContainsReturn(child)) found = true;
    });
    return found;
  }

  function scanHooksInStatement(
    node: ts.Node,
    componentName: string,
    inConditionalBranch: boolean,
    earlyReturnLine: number | null,
  ) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;

    if (ts.isCallExpression(node)) {
      let callee = '';
      if (ts.isIdentifier(node.expression)) {
        callee = node.expression.text;
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        callee = node.expression.name.text;
      }
      if (HOOK_NAME_RE.test(callee)) {
        if (earlyReturnLine !== null) {
          violations.push({
            file: filePath,
            component: componentName,
            hook: callee,
            hookLine: getLine(node),
            reason: `called after conditional return on line ${earlyReturnLine} (causes React Error #300)`,
          });
        } else if (inConditionalBranch) {
          violations.push({
            file: filePath,
            component: componentName,
            hook: callee,
            hookLine: getLine(node),
            reason: 'called inside conditional/loop branch (causes React Error #300/#310)',
          });
        }
      }
    }

    const entersBranch =
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isConditionalExpression(node);

    if (ts.isIfStatement(node)) {
      scanHooksInStatement(node.expression, componentName, inConditionalBranch, earlyReturnLine);
      scanHooksInStatement(node.thenStatement, componentName, true, earlyReturnLine);
      if (node.elseStatement) {
        scanHooksInStatement(node.elseStatement, componentName, true, earlyReturnLine);
      }
      return;
    }

    if (ts.isConditionalExpression(node)) {
      scanHooksInStatement(node.condition, componentName, inConditionalBranch, earlyReturnLine);
      scanHooksInStatement(node.whenTrue, componentName, true, earlyReturnLine);
      scanHooksInStatement(node.whenFalse, componentName, true, earlyReturnLine);
      return;
    }

    ts.forEachChild(node, (child) => {
      scanHooksInStatement(
        child,
        componentName,
        inConditionalBranch || entersBranch,
        earlyReturnLine,
      );
    });
  }

  function inspectComponentBody(componentName: string, body: ts.ConciseBody | undefined) {
    if (!body || !ts.isBlock(body)) return;
    let earlyReturnLine: number | null = null;
    for (const stmt of body.statements) {
      scanHooksInStatement(stmt, componentName, false, earlyReturnLine);
      if (!ts.isReturnStatement(stmt) && statementContainsReturn(stmt) && earlyReturnLine === null) {
        earlyReturnLine = getLine(stmt);
      }
    }
  }

  function unwrapComponentFn(expr: ts.Expression): ts.ArrowFunction | ts.FunctionExpression | null {
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return expr;
    if (ts.isParenthesizedExpression(expr)) return unwrapComponentFn(expr.expression);
    if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
      return unwrapComponentFn(expr.expression);
    }
    if (ts.isCallExpression(expr) && expr.arguments.length > 0) {
      let callee = '';
      if (ts.isIdentifier(expr.expression)) {
        callee = expr.expression.text;
      } else if (ts.isPropertyAccessExpression(expr.expression)) {
        callee = expr.expression.name.text;
      }
      if (callee === 'memo' || callee === 'forwardRef') {
        const firstArg = expr.arguments[0];
        if (firstArg && !ts.isSpreadElement(firstArg)) {
          return unwrapComponentFn(firstArg);
        }
      }
    }
    return null;
  }

  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      if (/^[A-Z]|^use[A-Z]/.test(node.name.text)) {
        inspectComponentBody(node.name.text, node.body);
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (/^[A-Z]|^use[A-Z]/.test(node.name.text)) {
        const componentFn = unwrapComponentFn(node.initializer);
        if (componentFn) {
          inspectComponentBody(node.name.text, componentFn.body);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return violations;
}

describe('React Rules-of-Hooks static AST gate', () => {
  it('catches hooks placed after an early return or inside conditional branches', () => {
    const buggy = `
      function BrokenSidebar({ mode }: { mode: string }) {
        const [x] = useState(0);
        if (mode === 'plugins') return null;
        const y = useMemo(() => x + 1, [x]);
        return <div>{y}</div>;
      }
    `;
    const found = findHookOrderViolations('BrokenSidebar.tsx', buggy);
    expect(found).toHaveLength(1);
    expect(found[0]?.hook).toBe('useMemo');
  });

  it('catches hooks placed after an early return inside memo and forwardRef wrappers', () => {
    const buggyWrapped = `
      const BrokenMemo = memo(function BrokenMemo({ open }: { open: boolean }) {
        if (!open) return null;
        const [count] = useState(0);
        return <div>{count}</div>;
      });
      const BrokenForward = React.memo(React.forwardRef<HTMLDivElement, { ready: boolean }>((props, ref) => {
        if (!props.ready) return null;
        useEffect(() => {}, []);
        return <div ref={ref} />;
      }));
    `;
    const found = findHookOrderViolations('BrokenWrapped.tsx', buggyWrapped);
    expect(found).toHaveLength(2);
    expect(found.map((v) => v.component)).toEqual(['BrokenMemo', 'BrokenForward']);
    expect(found.map((v) => v.hook)).toEqual(['useState', 'useEffect']);
  });

  // Full-suite worker contention measured this synchronous AST scan at 5.8s
  // while an isolated run took 1.8s. Keep the assertion and give the scan a
  // budget that covers a saturated runner instead of timing out on load.
  it('guarantees zero hook-ordering violations across all components and custom hooks in src/', () => {
    const allViolations: HookOrderViolation[] = [];
    for (const file of listSourceFiles(sourceDirectory)) {
      const relative = path.relative(sourceDirectory, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      allViolations.push(...findHookOrderViolations(relative, text));
    }
    expect(allViolations).toEqual([]);
  }, 30_000);
});
