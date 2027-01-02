import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const native = read('src-tauri/src/app_updater.rs');
const main = read('src-tauri/src/main.rs');

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing source boundary ${start}`);
  return source.slice(from, to);
}

test('portable build identity disables the updater plugin without changing installed registration', () => {
  const identifier = 'dev.dcc-mcp.desktop.preview-managed';
  assert.ok(read('scripts/windows/build-preview.ps1').includes(`"identifier":"${identifier}"`));
  assert.notEqual(JSON.parse(read('src-tauri/tauri.conf.json')).identifier, identifier);
  assert.ok(section(native, 'pub fn is_managed_preview(', 'fn require_installed_updater(')
    .includes(`identifier == "${identifier}"`));
  const registration = section(main, 'let builder = if app_updater::is_managed_preview(', 'let app = builder');
  assert.match(registration, /&context\.config\(\)\.identifier\) \{\s*builder\s*\} else \{\s*builder\.plugin\(tauri_plugin_updater::Builder::new\(\)\.build\(\)\)\s*\}/);
  assert.equal((main.match(/tauri_plugin_updater::Builder::new\(\)/g) ?? []).length, 1);
});

test('portable check, installation, preparation and handoff refuse before side effects', () => {
  const check = section(native, 'pub async fn check_desktop_app_update(', 'fn require_previewed_version(');
  assert.match(check, /if is_managed_preview\(&app\.config\(\)\.identifier\) \{\s*return managed_preview_update_check/);
  assert.ok(check.indexOf('return managed_preview_update_check') < check.indexOf('endpoint_url()'));
  assert.ok(check.indexOf('return managed_preview_update_check') < check.indexOf('build_channel_updater('));
  const install = section(native, 'pub async fn install_desktop_app_update(', 'pub fn prepare_for_desktop_update(');
  assert.match(install, /-> Result<DesktopUpdateInstallResult, String> \{\s*require_installed_updater\(&app\.config\(\)\.identifier\)\?;/);
  const prepare = section(native, 'pub fn prepare_for_desktop_update(', '#[cfg(test)]');
  assert.match(prepare, /-> Result<\(\), String> \{\s*require_installed_updater\(&app\.config\(\)\.identifier\)\?;/);
  const handoff = section(native, 'pub fn consume_post_update_handoff(', 'fn read_update_handoff(');
  assert.match(handoff, /if is_managed_preview\(&app\.config\(\)\.identifier\) \{\s*return Ok\(None\);\s*\}/);
  assert.ok(handoff.indexOf('return Ok(None)') < handoff.indexOf('update_handoff_path()'));
});
