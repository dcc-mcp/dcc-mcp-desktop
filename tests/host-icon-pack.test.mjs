import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { surfaceAliases, workspaceToolIcons } from '../scripts/workspace-tool-icons.mjs';
import { packHostIcons } from '../scripts/pack-host-icons.mjs';
import studio from '@auroraview/icons/manifest.json' with { type: 'json' };
import { createAgentHostIconResolver } from '@auroraview/icons/host';

test('production controls import shared Studio glyphs directly', () => {
  const aliases = new Set([...surfaceAliases.values()].flat());
  const repeated = workspaceToolIcons(process.cwd())
    .flatMap(item => [...item.aliases])
    .filter(name => aliases.has(name));
  assert.deepEqual(repeated, [], 'Use the matching @auroraview/icons/ui export for these Lucide aliases');
});

test('the private handoff carries Desktop marks and checksums without connection metadata', async t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'buddy-icon-test-'));
  t.after(() => {
    assert.equal(path.dirname(parent), path.resolve(tmpdir()));
    assert(path.basename(parent).startsWith('buddy-icon-test-'));
    rmSync(parent, { recursive: true, force: true });
  });
  const out = path.join(parent, 'pack');
  await packHostIcons(out);
  const read = name => readFileSync(path.join(out, name));
  const pack = JSON.parse(read('manifest.json'));
  assert.equal(JSON.parse(read('package.json')).private, true);
  assert.equal(pack.schema, 'auroraview.host-icons/v1');
  const source = JSON.parse(readFileSync('config/dcc-catalog.json'));
  const dcc = pack.icons.filter(item => item.kind === 'dcc');
  assert.deepEqual(dcc.map(x => x.id), source.products.map(x => x.id));
  assert.deepEqual(dcc.filter(x => x.fallback).map(x => x.id), source.products.filter(x => !x.logo).map(x => x.id));
  assert.equal(dcc.find(x => x.id === 'speedtree').sha256, studio.dcc.find(x => x.id === 'speedtree').sha256);
  assert.equal(pack.sources.studioArtwork, studio.artwork.revision);
  for (const mark of studio.brand.filter(({ id }) => /^(?:dcc-buddy|cuemesh)-/.test(id))) {
    const exported = pack.icons.find(icon => icon.kind === 'brand' && icon.id === mark.id);
    assert.equal(exported?.sha256, mark.sha256, mark.id);
  }
  assert.ok(pack.icons.some(icon => icon.kind === 'brand' && icon.id === 'cuemesh-mark-transparent'));
  assert.match(read('dcc/modo.svg').toString(), />Mo<\/text>/);
  assert.equal(pack.icons.find(x => x.id === 'dcc-buddy-lockup-light').aspectRatio, 421 / 96);
  assert.ok(pack.icons.find(x => x.id === 'dcc-buddy-desktop-mark').aliases.includes('dcc-mcp-desktop-mark'));
  assert.equal(dcc.find(x => x.id === 'maya').pad, true);
  const agent = pack.icons.filter(item => item.kind === 'agent');
  assert.ok(agent.find(item => item.id === 'claude-code').aliases.includes('claude'));
  assert.match(read('agent/codex.svg').toString(), /<title>Codex<\/title>/);
  assert.equal(read('agent/node.svg').compare(readFileSync('public/branding/tools/nodejs.svg')), 0);
  assert.match(read('NOTICE.md').toString(), /Official DCC Brand/);
  assert.match(read('lobe-icons-LICENSE').toString(), /MIT License/);
  assert.ok(read('lucide-LICENSE').length > 100);
  assert.ok(pack.icons.some(item => item.kind === 'provider' && item.id === 'openai'));
  assert.ok(pack.icons.some(item => item.kind === 'ui' && item.aliases.includes('FileText')));
  const tools = pack.icons.filter(item => item.kind === 'ui');
  for (const { id, sha256 } of studio.ui) assert.equal(tools.find(item => item.id === id)?.sha256, sha256, id);
  const resolve = createAgentHostIconResolver(pack, asset => asset.file);
  assert.equal(resolve('ui', 'PanelLeft').src, resolve('ui', 'dock-left').src);
  assert.equal(resolve('ui', 'DocumentIcon').src, resolve('ui', 'FileText').src);
  for (const [legacy, current] of [
    ['SplitSquareHorizontal', 'split-grid'], ['square-split-horizontal', 'split-grid'],
    ['Monitor', 'remote-display'], ['Crop', 'snip-region'], ['Hand', 'handover-control'],
    ['Radio', 'live-stream'], ['Rotate3D', 'orbit-3d'], ['Pause', 'pause-stream'], ['Play', 'play-stream'],
    ['Download', 'downloads'], ['GitBranch', 'timeline-branch'], ['MessageCircle', 'chat'],
    ['FileDiff', 'diff-code'], ['ListChecks', 'plan-steps'], ['ClipboardCheck', 'approval-check'],
    ['LockKeyhole', 'profile-lock'], ['CircleHelp', 'question-spark'], ['HelpCircle', 'question-spark'],
    ['Paintbrush', 'brush'], ['Eraser', 'eraser'],
    ['CircleQuestionMark', 'question-spark'], ['Gauge', 'quota-ring'], ['FileSpreadsheet', 'file-spreadsheet'],
  ]) assert.equal(resolve('ui', legacy).src, resolve('ui', current).src);
  assert.equal(new Set(pack.icons.map(item => item.file)).size, new Set(pack.icons.map(item => item.sha256)).size);
  assert.equal(resolve('agent', 'dsh').src, resolve('provider', 'deepseek').src);
  const names = new Set(tools.flatMap(item => [item.id, ...item.aliases]));
  for (const name of ['dock-left', 'dock-right', 'more', 'document', 'split-grid', 'fit-view', 'chat', 'remote-display', 'save', 'pin']) {
    assert(names.has(name), 'Missing surface action ' + name);
  }
  for (const asset of pack.icons) {
    assert.match(asset.file, /^(dcc|agent|brand|ui|provider)\/[a-z0-9-]+\.(svg|png|jpg)$/);
    assert.equal(createHash('sha256').update(read(asset.file)).digest('hex'), asset.sha256);
    assert.equal('detection' in asset || 'protocol' in asset || 'endpointUrl' in asset, false);
  }
  await assert.rejects(packHostIcons(out), { code: 'EEXIST' });
});
