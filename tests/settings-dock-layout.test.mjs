import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const host = read('windows/main/RailSecondaryViews.tsx');
const workbench = read('windows/main/MainWorkbench.tsx');
const settings = read('windows/main/settings/CodexSettingsWorkspace.tsx');
const css = read('styles/dock.css');
const narrow = css.match(/@container buddy-settings \(width < 720px\) \{([\s\S]*?)^\}/m)?.[1];

// Static layout contract. Real scroll range, focus and clipping need a host-window check.
test('settings use the available pane width, with the two-column default intact', () => {
  assert.match(host, /className="dcc-settings-pane [^"]*min-w-0[^"]*">\s*<CodexSettingsWorkspace\b/);
  assert.match(css, /\.dcc-settings-pane\s*\{\s*container: buddy-settings \/ inline-size;/);
  assert.match(settings, /<aside className="dcc-settings-rail [^"]*w-\[232px\] shrink-0/);
  assert.ok(narrow);
  assert.match(narrow, /\.dcc-settings-pane > :only-child\s*\{\s*flex-direction: column;/);
  assert.match(narrow, /\.dcc-settings-pane \.dcc-settings-rail\s*\{\s*width: 100%;/);
  assert.match(narrow, /\.dcc-settings-pane > :only-child > main\s*\{\s*min-height: 0;/);
});

test('narrow settings bound the navigation and keep its actions reachable', () => {
  assert.match(narrow, /max-height: min\(42%, 256px\);\s*overflow-y: auto;/);
  assert.match(narrow, /\.dcc-settings-rail > nav\s*\{\s*min-height: 68px;/);
  assert.match(narrow, /repeat\(auto-fit, minmax\(min\(100%, 168px\), 1fr\)\)/);
  assert.match(narrow, /\.dcc-settings-rail button\s*\{\s*min-height: 44px;/);
  assert.match(settings, /<nav\s+className="dcc-scroll-thin [^"]*overflow-y-auto/);
  assert.match(settings, /className="dcc-settings-group /);
  assert.match(settings, /className="dcc-settings-tools /);
  assert.doesNotMatch(narrow, /display:\s*none|visibility:\s*hidden|pointer-events:\s*none/);
});

test('wide and narrow layouts share the same search, tabs, checklist and return action', () => {
  for (const token of ['settings-search-input', 'settings-tab-${item.id}', 'settings-tab-checklist']) {
    assert.equal(settings.split(token).length - 1, 1, token);
  }
  assert.match(settings, /onClick=\{\(\) => setActiveTab\(item.id\)\}/);
  assert.match(settings, /onClick=\{onReturnToChat \?\? \(\(\) => setRailView\('home'\)\)\}/);
});

test('the mobile settings return action switches both the tab and the rail', () => {
  assert.match(workbench, /mobileTab === 'settings' \? \(\s*<RailSecondaryView onReturnToChat=\{returnToChat\}/);
  assert.match(workbench, /const returnToChat = useCallback\(\(\) => \{[^}]*setMobileTab\('chat'\);[^}]*setRailView\('home'\);/);
  assert.match(host, /<CodexSettingsWorkspace onReturnToChat=\{onReturnToChat\}/);
});
