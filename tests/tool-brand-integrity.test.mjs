import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the two runtime prerequisites retain distinct verified upstream marks', () => {
  const base = new URL('../public/branding/tools/', import.meta.url);
  const sources = JSON.parse(readFileSync(new URL('sources.json', base), 'utf8'));
  assert.deepEqual(sources.map(entry => entry.product), ['Node.js', 'npm']);
  for (const entry of sources) {
    const location = new URL(entry.source);
    assert.equal(location.origin, 'https://github.com');
    assert.match(location.pathname, /^\/(?:nodejs\/nodejs\.org|npm\/logos)\/blob\/[0-9a-f]{40}\//);
    const bytes = readFileSync(new URL(entry.file, base));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
    assert.doesNotMatch(bytes.toString('utf8'), /<(?:script|foreignObject|iframe|image)|href=|onload=/i);
  }
});
