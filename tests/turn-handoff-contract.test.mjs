// Source contracts for review-thread fixes that are hard to cover with unit
// tests: the header live-call busy guard and the image-handoff DCC identity.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pane = readFileSync(join(root, 'src/windows/main/CenterChatPane.tsx'), 'utf8');

test('header live-call toggle uses a pre-await busy guard and finally release', () => {
  const start = pane.indexOf('const handleHeaderToggleLiveCall');
  assert.notEqual(start, -1, 'header toggle handler not found');
  const end = pane.indexOf('const handleCopyFullTranscript', start);
  // Strip comment-only lines so the word "await" inside explanatory prose does
  // not confuse the ordering assertions.
  const handler = pane
    .slice(start, end)
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');

  assert.ok(
    /if\s*\(\s*headerCallBusyRef\.current\s*\|\|\s*livePhase\s*===\s*'connecting'\s*\)\s*return/.test(handler),
    'header toggle must guard on the busy ref and connecting phase before the first await',
  );
  const guardIdx = handler.indexOf('headerCallBusyRef.current = true');
  const firstAwait = handler.search(/\bawait\b/);
  assert.ok(guardIdx !== -1 && firstAwait !== -1 && guardIdx < firstAwait,
    'busy ref must be set before the first await');
  assert.ok(handler.includes('finally'), 'busy ref must be released in a finally block');
  assert.ok(/finally\s*\{[\s\S]*headerCallBusyRef\.current = false/.test(handler),
    'finally block must clear the busy ref');
});

test('header live-call button is disabled while connecting', () => {
  const buttonStart = pane.indexOf('active={callActive}', pane.indexOf('handleHeaderToggleLiveCall'));
  assert.notEqual(buttonStart, -1, 'header call button not found');
  const button = pane.slice(buttonStart, buttonStart + 500);
  assert.ok(button.includes("disabled={livePhase === 'connecting'}"),
    'header call button must be disabled during a pending dial');
});

test('image handoff prompt uses only the selected task and target DCC', () => {
  const start = pane.indexOf('const handoffPrompt');
  assert.notEqual(start, -1, 'handoff prompt builder not found');
  const line = pane.slice(start, start + 200);
  assert.ok(line.includes('targetDcc'), 'prompt must use the target DCC');
  assert.ok(line.includes('prompt'), 'prompt must use the selected image prompt');
  assert.ok(!/Maya\s*\/\s*Houdini\s*\/\s*Unreal/.test(line),
    'prompt must not hardcode unrelated DCC targets');
  assert.ok(!line.includes('可击穿地面'),
    'prompt must not inject unrelated destructible-ground geometry');
});

test('history dispatch carries assistant reply and preserves the draft', () => {
  const start = pane.indexOf('const specification = parts.join');
  assert.notEqual(start, -1, 'history dispatch builder not found');
  const end = pane.indexOf('preserveDraft: true', start);
  const region = pane.slice(start - 500, end + 200);
  assert.ok(region.includes('turn.replyMarkdown'),
    'history dispatch must include the assistant plan, not just user text');
  assert.ok(region.includes('preserveDraft: true'),
    'history dispatch must preserve the current draft and pending inputs');
});
