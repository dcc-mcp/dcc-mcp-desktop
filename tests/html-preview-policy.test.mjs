import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('packaged report frames accept local object URLs without granting script or file access', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const directives = new Map(config.app.security.csp.split(';').map(value => {
    const [name, ...sources] = value.trim().split(/\s+/);
    return [name, sources];
  }));
  const frames = directives.get('frame-src');
  assert.ok(frames.includes('blob:'));
  assert.ok(frames.includes("'self'"));
  for (const unsafe of ['data:', 'file:', '*']) assert.ok(!frames.includes(unsafe));
  const scripts = directives.get('script-src') ?? directives.get('default-src');
  for (const unsafe of ['blob:', 'data:', 'file:', "'unsafe-inline'", "'unsafe-eval'", '*']) {
    assert.ok(!scripts.includes(unsafe));
  }
});
