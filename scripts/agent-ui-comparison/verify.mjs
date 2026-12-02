import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { auditEnvironment, repoRoot, scriptDir } from "./audit.mjs";
import { applyEvent, cancelReplay, createReplayState, projectEvents, summarizeState, validateFixture } from "./model.mjs";

const buildDir = resolve(scriptDir, ".build");
const buildRelative = relative(scriptDir, buildDir);
assert.ok(buildRelative && !buildRelative.startsWith("..") && !isAbsolute(buildRelative), "Build directory escaped the harness folder");

const fixture = validateFixture(JSON.parse(await readFile(join(scriptDir, "events.json"), "utf8")));
const finalState = projectEvents(fixture);
const approvalIndex = fixture.events.findIndex((event) => event.type === "approval.required");
const pausedState = projectEvents(fixture, fixture.events.slice(0, approvalIndex + 1));

assert.equal(finalState.phase, "completed");
assert.equal(finalState.messages.length, 2);
assert.equal(finalState.approval.status, "approved");
assert.equal(finalState.dcc.dcc, "Blender");
assert.equal(summarizeState(finalState).commands, 1);
assert.equal(summarizeState(finalState).diffs, 1);
assert.equal(pausedState.phase, "waiting-approval");
assert.equal(pausedState.pending.activities.find((item) => item.kind === "command").status, "completed");

const cancelledState = cancelReplay({ ...pausedState, phase: "running" });
assert.equal(cancelledState.phase, "cancelled");
assert.equal(cancelledState.approval.status, "cancelled");
assert.equal(cancelledState.messages.length, 2);
assert.ok(cancelledState.messages.flatMap((message) => message.activities ?? []).every((activity) => activity.status !== "running"));

const applied = fixture.events.reduce(applyEvent, createReplayState(fixture));
assert.deepEqual(summarizeState(applied), summarizeState(finalState));

const digest = createHash("sha256").update(JSON.stringify(fixture.events)).digest("hex");
for (const file of ["main.tsx", "AuroraView.tsx", "ElementsView.tsx", "DeepSeekProbe.tsx"]) {
  const source = await readFile(join(scriptDir, file), "utf8");
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|eval\(|new Function\(/u, `${file} contains an unsafe dynamic HTML path`);
}
const elementsSource = await readFile(join(scriptDir, "ElementsView.tsx"), "utf8");
assert.match(elementsSource, /@pierre\/diffs\/react/u);
assert.match(elementsSource, /useExternalStoreRuntime/u);
assert.match(await readFile(join(scriptDir, "AuroraView.tsx"), "utf8"), /@auroraview\/agent-ui/u);

const audit = await auditEnvironment();
assert.equal(audit.desktop["@assistant-ui/react"].version, "0.15.38");
assert.equal(audit.desktop["@pierre/diffs"].version, "1.7.1");
assert.equal(audit.desktop["@pierre/diffs"].license, "Apache-2.0");
assert.equal(audit.desktop["react-resizable-panels"].version, "4.27.0");
assert.equal(audit.agentElements.fullAgentChatRunnableWithoutInstall, false);
assert.equal(audit.deepseek.standaloneNativeMount, false);

await rm(buildDir, { recursive: true, force: true });
const { build } = await import("vite");
await build({ configFile: join(scriptDir, "vite.config.mjs"), logLevel: "silent" });

const assetsDir = join(buildDir, "assets");
const files = await readdir(assetsDir);
const assetStats = new Map();
for (const name of files.filter((item) => /\.(?:js|css)$/u.test(item)).sort()) {
  const path = join(assetsDir, name);
  const bytes = await readFile(path);
  const info = await stat(path);
  assetStats.set(`assets/${name}`, { file: name, bytes: info.size, gzipBytes: gzipSync(bytes).byteLength });
}
assert.ok([...assetStats.values()].some((item) => item.file.endsWith(".css")));
assert.ok(assetStats.size >= 4, "Expected lazy per-mode JavaScript chunks and shared assets");

const manifest = JSON.parse(await readFile(join(buildDir, ".vite", "manifest.json"), "utf8"));
const byName = (name, entryOnly = true) => Object.values(manifest).find((item) => item.name === name && (!entryOnly || item.isDynamicEntry || item.isEntry));
const summaryFiles = new Map();
const addManifestFile = (label, item) => {
  if (!item?.file) return;
  const stats = assetStats.get(item.file);
  if (stats) summaryFiles.set(label, stats);
  for (const css of item.css ?? []) {
    const cssStats = assetStats.get(css);
    if (cssStats) summaryFiles.set(`${label} CSS`, cssStats);
  }
};
addManifestFile("entry", byName("index", false));
addManifestFile("AuroraView", byName("AuroraView"));
addManifestFile("Agent Elements + Pierre", byName("ElementsView"));
addManifestFile("DeepSeek probe", byName("DeepSeekProbe"));
addManifestFile("shared UI", byName("DccCard", false));

const bundle = [...assetStats.values()];
const totalBytes = bundle.reduce((sum, item) => sum + item.bytes, 0);
const totalGzipBytes = bundle.reduce((sum, item) => sum + item.gzipBytes, 0);

function kb(value) {
  return `${(value / 1024).toFixed(1)} KiB`;
}

console.log("Agent UI comparison verification");
console.log(`fixture: ${fixture.fixture.id} · ${fixture.events.length} events · sha256 ${digest.slice(0, 16)}…`);
console.log("event reducer: streaming, command, diff, approval, cancellation, DCC card — PASS");
assert.equal(audit.auroraCoreCheckout.license, "MIT");
console.log(`licenses: AuroraView ${audit.auroraCoreCheckout.license}; assistant-ui ${audit.desktop["@assistant-ui/react"].license}; Agent Elements MIT (adapted slice); Pierre ${audit.desktop["@pierre/diffs"].license}`);
console.log("DeepSeek Harness: BLOCKED — upstream UI and shared-event replay have not been verified");
console.log("production build, primary chunks:");
for (const [label, item] of summaryFiles) console.log(`  ${label.padEnd(26)} ${item.file.padEnd(30)} ${kb(item.bytes).padStart(10)} · gzip ${kb(item.gzipBytes)}`);
console.log(`  all outputs                ${String(bundle.length).padStart(2)} files · ${kb(totalBytes)} total · ${kb(totalGzipBytes)} gzip (Pierre/Shiki lazy syntax assets included)`);
console.log(`verified from ${repoRoot}`);

await rm(buildDir, { recursive: true, force: true });
