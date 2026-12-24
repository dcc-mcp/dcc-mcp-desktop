import assert from 'node:assert/strict';
import test from 'node:test';
import { scanSourceForHookViolations } from '../scripts/check-hooks.mjs';

test('React Rules-of-Hooks AST gate finds zero conditional or post-return hook calls', () => {
  const violations = scanSourceForHookViolations();
  assert.deepEqual(
    violations,
    [],
    `Found React Rules-of-Hooks violation(s) that can trigger React Error #300:\n${violations
      .map((v) => `  - ${v.file}:${v.line} (fn@L${v.fnLine}): ${v.hookName}() [${v.reason}]`)
      .join('\n')}`,
  );
});
