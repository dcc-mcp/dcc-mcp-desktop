import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const cliExecutable = process.env.DCCMCP_EXECUTABLE ?? 'dccmcp';

const dccTypes = process.env.DCC_MCP_TEST_DCC_TYPES?.split(',').map((value) => value.trim()).filter(Boolean) ?? ['blender', 'maya', 'houdini', 'unreal', 'zbrush'];
const raw = execFileSync(cliExecutable, ['--no-update-maintenance', '--output', 'json', 'dcc-types'], { encoding: 'utf8', timeout: 30_000 });
const catalog = JSON.parse(raw.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{')));
const available = new Set((catalog.dcc_types ?? []).map((item) => item.dcc_type));
for (const dcc of dccTypes) assert.ok(available.has(dcc), `${dcc} is missing from the release catalog`);

console.log(JSON.stringify({ checked: dccTypes, catalog_total: catalog.total, mode: 'read-only catalog and lifecycle contract' }, null, 2));
