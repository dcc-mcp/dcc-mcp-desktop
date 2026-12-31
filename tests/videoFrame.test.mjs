import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mediaFrameAt, resolveSourceFrameRate } from '@auroraview/agent-ui/media-preview';

test('only a declared constant FPS yields 1-based frame numbers', () => {
  assert.equal(resolveSourceFrameRate(60), 60);
  assert.equal(resolveSourceFrameRate(0), undefined);
  assert.equal(resolveSourceFrameRate(Number.NaN), undefined);
  assert.deepEqual(mediaFrameAt(0.5, 60), { time: 0.5, fps: 60, frame: 31 });
  assert.deepEqual(mediaFrameAt(1 / 60, 60), { time: 1 / 60, fps: 60, frame: 2 });
  assert.deepEqual(mediaFrameAt(0.5, undefined), { time: 0.5 });
  assert.deepEqual(mediaFrameAt(-1, 60), { time: 0, fps: 60, frame: 1 });
});
