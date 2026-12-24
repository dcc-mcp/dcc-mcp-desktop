import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";
import React, { act } from "react";
import { create } from "react-test-renderer";
import { build } from "esbuild";

const require = createRequire(import.meta.url);

async function loadAgentUiExports(exportsList) {
  const output = await build({
    stdin: {
      contents: `export { ${exportsList.join(", ")} } from "@auroraview/agent-ui";`,
      resolveDir: process.cwd(),
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [{
      name: "react-file-url",
      setup(builder) {
        builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
          path: pathToFileURL(require.resolve(args.path)).href,
          external: true,
        }));
      },
    }],
    logLevel: "silent",
  });
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString("base64")}`);
}

function textContent(node) {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  return (node.children ?? []).map(textContent).join("");
}

test("validated activity fences become real cards while malformed content remains visible", async () => {
  const { parseAgentActivityFences, readAgentActivities, mergeAgentActivities } =
    await loadAgentUiExports(["parseAgentActivityFences", "readAgentActivities", "mergeAgentActivities"]);
  const content = [
    "Before",
    "```auroraview-tool",
    JSON.stringify({ schema: "auroraview.activity/v1", kind: "tool", id: "tool-1",
      status: "running", name: "Read scene", input: "scene.blend", output: "Objects: 4" }),
    "```",
    "```auroraview-command",
    JSON.stringify({ schema: "auroraview.activity/v1", kind: "command", id: "command-1",
      status: "queued", command: "npm test", cwd: "G:/repo", output: "ok" }),
    "```",
    "```auroraview-diff",
    JSON.stringify({ schema: "auroraview.activity/v1", kind: "diff", id: "diff-1",
      status: "completed", path: "src/example.ts", patch: "@@ -1 +1 @@\n-old\n+new" }),
    "```",
    "```auroraview-diff",
    "{not-json}",
    "```",
    "After",
  ].join("\n");

  const parsed = parseAgentActivityFences(content);
  assert.equal(parsed.activities.length, 3);
  assert.deepEqual(parsed.activities.map(({ kind }) => kind), ["tool", "command", "diff"]);
  assert.equal(parsed.activities[1].status, "pending");
  assert.match(parsed.content, /Before/);
  assert.match(parsed.content, /After/);
  assert.match(parsed.content, /auroraview-diff\n\{not-json\}/);
  assert.doesNotMatch(parsed.content, /scene\.blend/);

  const fallback = parseAgentActivityFences([
    "```auroraview-tool",
    JSON.stringify({ schema: "other/v1", kind: "tool", status: "completed", name: "unsafe" }),
    "```",
  ].join("\n"));
  assert.equal(fallback.activities.length, 0);
  assert.match(fallback.content, /other\/v1/);

  const normalized = readAgentActivities([
    { kind: "tool", id: "same", status: "success", name: "Host tool" },
    { kind: "command", status: "running", command: "npm test", exitCode: 1 },
    { kind: "diff", status: "completed", patch: "@@ -1 +1 @@\n-a\n+b", extra: "ignored" },
    { kind: "command", status: "invented", command: "ignored" },
    { kind: "command", status: "__proto__", command: "ignored" },
    { kind: "command", status: "constructor", command: "ignored" },
  ]);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].status, "completed");
  assert.equal("extra" in normalized[2], false);
  assert.deepEqual(mergeAgentActivities(normalized, parsed.activities).map(({ id }) => id),
    ["same", undefined, undefined, "tool-1", "command-1", "diff-1"]);
});

test("tool, command and diff cards remain compact until expanded and render safe copyable diffs", async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { AgentActivityList } = await loadAgentUiExports(["AgentActivityList"]);
  const copied = [];
  const activities = [
    { kind: "tool", id: "tool", status: "completed", name: "Read scene",
      input: "scene.blend", output: "<script>alert('no')</script>" },
    { kind: "command", id: "command", status: "failed", command: "npm test",
      cwd: "G:/repo", exitCode: 1, error: "Tests failed" },
    { kind: "diff", id: "diff", status: "completed", path: "src/example.ts",
      patch: "@@ -1,2 +1,3 @@\n unchanged\n-old\n+new\n+<img src=x onerror=alert(1)>" },
  ];
  let renderer;
  try {
    await act(async () => {
      renderer = create(React.createElement(AgentActivityList, {
        activities,
        formatTime: (date) => date.toISOString(),
        copyText: async (value) => { copied.push(value); },
      }));
    });
    assert.doesNotMatch(textContent(renderer.root), /<script>alert/);
    assert.equal(renderer.root.findAll((node) => typeof node.props.className === "string"
      && node.props.className.startsWith("av-agent-activities"))[0].props["aria-label"],
      "Agent activity");
    const summaries = renderer.root.findAll((node) => node.type === "button"
      && node.props.className === "av-agent-activity-summary");
    assert.equal(summaries.length, 3);
    assert.ok(summaries.every((button) => button.props["aria-expanded"] === false));

    await act(async () => summaries[0].props.onClick());
    assert.match(textContent(renderer.root), /Read scene/);
    assert.match(textContent(renderer.root), /<script>alert\('no'\)<\/script>/);
    assert.equal(renderer.root.findAllByType("script").length, 0);

    await act(async () => summaries[2].props.onClick());
    const diffText = textContent(renderer.root);
    assert.match(diffText, /src\/example\.ts/);
    assert.match(diffText, /<img src=x onerror=alert\(1\)>/);
    assert.equal(renderer.root.findAllByType("img").length, 0);
    assert.equal(renderer.root.findAll((node) => node.props.className === "av-agent-diff-number").length, 10);

    const copy = renderer.root.findAll((node) => node.type === "button"
      && node.props.className === "av-agent-activity-action" && textContent(node) === "Copy diff")[0];
    await act(async () => copy.props.onClick());
    assert.deepEqual(copied, [activities[2].patch]);
    assert.match(textContent(renderer.root), /Copied/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test("large diffs load incrementally and stop rendering at the safety limit", async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { AgentDiffPreview } = await loadAgentUiExports(["AgentDiffPreview"]);
  const patch = ["@@ -1,0 +1,2050 @@", ...Array.from({ length: 2050 }, (_, index) => `+line ${index + 1}`)].join("\n");
  let renderer;
  try {
    await act(async () => {
      renderer = create(React.createElement(AgentDiffPreview, {
        activity: { kind: "diff", status: "completed", patch },
        copyText: async () => {},
      }));
    });
    const summary = renderer.root.find((node) => node.type === "button"
      && node.props.className === "av-agent-activity-summary");
    await act(async () => summary.props.onClick());
    assert.equal(renderer.root.findAll((node) => node.props.className === "av-agent-diff-line").length, 240);

    for (let index = 0; index < 8; index += 1) {
      const load = renderer.root.findAll((node) => node.type === "button"
        && node.props.className === "av-agent-activity-action" && textContent(node) === "Load more lines")[0];
      assert.ok(load);
      await act(async () => load.props.onClick());
    }
    assert.match(textContent(renderer.root), /visual preview is truncated/i);
    assert.equal(renderer.root.findAll((node) => node.props.className === "av-agent-diff-line").length, 2000);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
