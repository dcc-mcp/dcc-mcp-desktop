import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

let mode = "full";
if (process.env.GITHUB_EVENT_NAME === "pull_request") {
  const { BASE_SHA, HEAD_SHA } = process.env;
  const diff = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", BASE_SHA + "..." + HEAD_SHA, "--"],
    { encoding: "utf8" },
  );
  const files = diff.status === 0 ? diff.stdout.split("\0").filter(Boolean) : [];
  const isDoc = (path) => /^(?:README\.md|CONTRIBUTING\.md|CHANGELOG\.md|docs\/.+\.md|release-notes\/.+\.md)$/.test(path);
  const isWeb = (path) => /^src\/.+\.(?:ts|tsx|css|json)$/.test(path);
  if (files.length && files.every(isDoc)) mode = "docs";
  else if (files.length && files.every((path) => isDoc(path) || isWeb(path))) mode = "web";
}
console.log("Desktop validation mode: " + mode);
appendFileSync(process.env.GITHUB_OUTPUT, "mode=" + mode + "\n");
