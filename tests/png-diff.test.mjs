import assert from 'node:assert/strict';
import test from 'node:test';
import { comparePngBuffers, decodePng, encodeRgbaPng } from '../scripts/lib/png-diff.mjs';

function makeSolidPng(width, height, r, g, b, a = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return encodeRgbaPng(width, height, rgba);
}

test('decodePng round-trips encodeRgbaPng cleanly', () => {
  const buf = makeSolidPng(16, 12, 27, 27, 30, 255);
  const decoded = decodePng(buf);
  assert.equal(decoded.width, 16);
  assert.equal(decoded.height, 12);
  assert.equal(decoded.rgba[0], 27);
  assert.equal(decoded.rgba[1], 27);
  assert.equal(decoded.rgba[2], 30);
  assert.equal(decoded.rgba[3], 255);
});

test('comparePngBuffers passes identical images and fails unexpected visual changes', () => {
  const base = makeSolidPng(20, 20, 27, 27, 30);
  const same = makeSolidPng(20, 20, 29, 27, 31); // within channelTolerance=10
  const passRes = comparePngBuffers(same, base, { channelTolerance: 10, maxDiffRatio: 0.01 });
  assert.equal(passRes.passed, true);
  assert.equal(passRes.diffPixels, 0);

  // Paint 100 pixels bright white (25% of 20x20 image) -> must fail maxDiffRatio=0.01
  const mutatedRgba = decodePng(base).rgba;
  for (let i = 0; i < 100; i += 1) {
    mutatedRgba[i * 4] = 255;
    mutatedRgba[i * 4 + 1] = 255;
    mutatedRgba[i * 4 + 2] = 255;
  }
  const mutated = encodeRgbaPng(20, 20, mutatedRgba);
  const failRes = comparePngBuffers(mutated, base, { channelTolerance: 10, maxDiffRatio: 0.01 });
  assert.equal(failRes.passed, false);
  assert.equal(failRes.diffPixels, 100);
  assert.equal(failRes.diffRatio, 0.25);
  assert.ok(Buffer.isBuffer(failRes.diffPng) && failRes.diffPng.length > 50);
});

test('comparePngBuffers fails on dimension mismatch', () => {
  const a = makeSolidPng(10, 10, 0, 0, 0);
  const b = makeSolidPng(12, 10, 0, 0, 0);
  const res = comparePngBuffers(a, b);
  assert.equal(res.passed, false);
  assert.equal(res.dimensionMismatch, true);
});
