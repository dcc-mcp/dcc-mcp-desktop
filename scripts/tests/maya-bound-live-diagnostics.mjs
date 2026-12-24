#!/usr/bin/env node
/**
 * Contract check for the gateway capability required by a Maya-bound live call.
 *
 * CueMesh confirms a bound DCC target with `dcc_diagnostics__get_instance_info`
 * before every voice turn, then falls back to the instance's scene read when the
 * gateway reports a missing action or source file. A legacy gateway that returns
 * HTTP 404 `unknown-slug` for that diagnostics slug exits the inspection early.
 * The Desktop scoped gateway must therefore publish the diagnostics capability
 * backed by the verified scene read, while keeping exact app / instance ID / PID
 * binding and rejecting stale, ambiguous or mismatched receipts.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const gateway = await readFile('src-tauri/src/embedded_assistant/gateway.rs', 'utf8');
const receipt = await readFile('src-tauri/src/embedded_assistant/gateway/receipt.rs', 'utf8');
const client = await readFile('src/api/liveCallClient.ts', 'utf8');

assert.match(gateway, /const INSPECT_INSTANCE:\s*&str\s*=\s*"dcc_diagnostics__get_instance_info";/);
assert.match(gateway, /tool == INSPECT_INSTANCE/);
assert.match(gateway, /if requested\.strip_prefix\(&scope\.slug_prefix\(\)\) == Some\(INSPECT_INSTANCE\)/);
assert.match(gateway, /scope\.call_scene_info\(\)\.await\?/);
assert.match(gateway, /verify_registration\(&self\.registration, &current\)\?/);
assert.match(gateway, /row\["instance_id"\] == id/);
assert.match(gateway, /registered_pid\(row\) != Some\(instance\.pid\)/);
assert.match(gateway, /matches\.next\(\)\.is_some\(\)/);
assert.match(receipt, /meta\["instance_id"\] != json!\(instance\.instance_id\)/);
assert.match(receipt, /allowed = \[Some\(profile\.scene_info\), profile\.scene_objects\]/);
assert.match(client, /const route = dccTarget \? 'dcc-sessions' : 'sessions';/);
assert.match(client, /actual\?\.app !== dccTarget\.app \|\| actual\.instanceId !== dccTarget\.instanceId/);
assert.match(client, /actual\.pid !== dccTarget\.pid/);
assert.match(client, /response\.status === 404 && error\.code === 'http_404'/);

console.log('Maya-bound live call diagnostics compatibility contract verified');
