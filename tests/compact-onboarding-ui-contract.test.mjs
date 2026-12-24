import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assistantSetup = readFileSync(join(root, 'src/components/guidance/AssistantSetup.tsx'), 'utf8');
const enginePicker = readFileSync(join(root, 'src/components/guidance/AgentEnginePicker.tsx'), 'utf8');

test('collapsed assistant setup does not leave hidden controls in the compact audit tree', () => {
  assert.match(assistantSetup, /const \[setupOpen, setSetupOpen\]/);
  assert.match(assistantSetup, /open=\{setupOpen\}/);
  assert.match(assistantSetup, /\{setupOpen && \(/);
  assert.doesNotMatch(assistantSetup, /<details open=\{!hasLocal && !checking && !choices\.length\}>/);
});

test('uninstalled engine platforms keep readable contrast', () => {
  assert.doesNotMatch(enginePicker, /opacity-45/);
  assert.match(enginePicker, /installed \? entry\.accentColor : 'var\(--dcc-secondary\)'/);
});
