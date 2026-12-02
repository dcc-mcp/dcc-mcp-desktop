import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const scriptDir = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(scriptDir, "../..");

async function readJson(path) {
  return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
}

export async function treeSize(root) {
  let bytes = 0;
  let files = 0;
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        try {
          const entryStat = await lstat(path);
          bytes += entryStat.size;
          files += 1;
        } catch {
          // Package managers may remove cache files while the audit runs.
        }
      }
    }
  }
  return { bytes, files };
}

async function packageAt(directory, name) {
  const packageDir = join(directory, "node_modules", ...name.split("/"));
  try {
    const manifest = await readJson(join(packageDir, "package.json"));
    const stats = await treeSize(await realpath(packageDir));
    return { available: true, directory: packageDir, manifest, ...stats };
  } catch {
    return { available: false, directory: packageDir };
  }
}

function normalizeLicense(value) {
  if (typeof value !== "string") return "unknown";
  return value.toLowerCase() === "apache-2.0" ? "Apache-2.0" : value;
}

function pathCandidates() {
  return [...new Set((process.env.PATH ?? process.env.Path ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((entry) => resolve(entry)))];
}

async function findDsh() {
  const candidates = process.env.DSH_PACKAGE_DIR
    ? [process.env.DSH_PACKAGE_DIR]
    : [...pathCandidates().map((entry) => join(entry, "node_modules", "@deepseek-ai", "dsh"))];
  for (const packageDir of candidates) {
    try {
      const manifest = await readJson(join(packageDir, "package.json"));
      return { available: true, directory: packageDir, manifest, ...(await treeSize(packageDir)) };
    } catch {
      // Continue through PATH candidates.
    }
  }
  return { available: false, directory: null };
}

async function findAuroraCore() {
  const candidate = process.env.AURORAVIEW_CORE_DIR ?? resolve(repoRoot, "try-auroraview/auroraview-agent-ui");
  try {
    const manifest = await readJson(join(candidate, "package.json"));
    return { available: true, directory: candidate, manifest, ...(await treeSize(candidate)) };
  } catch {
    return { available: false, directory: candidate };
  }
}

export async function auditEnvironment() {
  const packageNames = ["@assistant-ui/react", "@pierre/diffs", "react-resizable-panels", "@lobehub/ui"];
  const desktopPackages = {};
  for (const name of packageNames) desktopPackages[name] = await packageAt(repoRoot, name);

  const vendorDir = join(repoRoot, "vendor", "auroraview-agent-ui");
  const vendorManifest = await readJson(join(vendorDir, "package.json"));
  const vendorSize = await treeSize(vendorDir);
  const core = await findAuroraCore();
  const dsh = await findDsh();
  const dshWebFrontend = dsh.available
    ? await packageAt(dsh.directory, "@deepseek-ai/dsh-web-frontend")
    : { available: false };
  const snapshot = await readJson(join(scriptDir, "source-audit.json"));

  const registryDeps = ["ai", "@base-ui/react", "@tabler/icons-react", "clsx", "tailwind-merge"];
  const registryDependencyAvailability = {};
  for (const name of registryDeps) registryDependencyAvailability[name] = (await packageAt(repoRoot, name)).available;

  return {
    checkedAt: new Date().toISOString(),
    desktop: Object.fromEntries(Object.entries(desktopPackages).map(([name, value]) => [name, {
      available: value.available,
      version: value.manifest?.version ?? null,
      license: normalizeLicense(value.manifest?.license),
      bytes: value.bytes ?? 0,
      files: value.files ?? 0,
      declaredByRootPackageJson: name === "@assistant-ui/react",
      declaredByAuroraVendor: name === "react-resizable-panels",
    }])),
    auroraVendor: {
      available: true,
      version: vendorManifest.version,
      license: normalizeLicense(vendorManifest.license),
      bytes: vendorSize.bytes,
      files: vendorSize.files,
    },
    auroraCoreCheckout: core.available ? {
      available: true,
      directory: core.directory,
      version: core.manifest.version,
      license: normalizeLicense(core.manifest.license),
      bytes: core.bytes,
      files: core.files,
      notModifiedByHarness: true,
    } : { available: false, directory: core.directory },
    agentElements: {
      registryOnly: true,
      registryDependencyAvailability,
      fullAgentChatRunnableWithoutInstall: Object.values(registryDependencyAvailability).every(Boolean),
      adaptedSlice: "Command card and compact composer behavior reproduced in this folder; no upstream package is represented as mounted.",
    },
    deepseek: dsh.available ? {
      available: true,
      version: dsh.manifest.version,
      license: normalizeLicense(dsh.manifest.license),
      bytes: dsh.bytes,
      files: dsh.files,
      webFrontend: {
        available: dshWebFrontend.available,
        version: dshWebFrontend.manifest?.version ?? null,
        license: normalizeLicense(dshWebFrontend.manifest?.license),
        bytes: dshWebFrontend.bytes ?? 0,
      },
      standaloneNativeMount: false,
      blocker: snapshot.projects.deepseekHarness.reason,
    } : { available: false, standaloneNativeMount: false, blocker: "DeepSeek Harness package was not found in the active Node installation." },
    packagesOrLockfilesModifiedByHarness: false,
  };
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const audit = await auditEnvironment();
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  } else {
    console.log("Agent UI dependency audit");
    console.log(`Checked ${audit.checkedAt}`);
    for (const [name, value] of Object.entries(audit.desktop)) {
      console.log(`${name.padEnd(28)} ${String(value.version).padEnd(10)} ${value.license.padEnd(11)} ${formatBytes(value.bytes).padStart(9)}`);
    }
    if (audit.auroraCoreCheckout.available) {
      console.log(`AuroraView active core      ${String(audit.auroraCoreCheckout.version).padEnd(10)} ${audit.auroraCoreCheckout.license.padEnd(11)} ${formatBytes(audit.auroraCoreCheckout.bytes).padStart(9)}`);
    }
    console.log(`Agent Elements registry     ${audit.agentElements.fullAgentChatRunnableWithoutInstall ? "runnable" : "blocked without install"}`);
    console.log(`DeepSeek Harness            ${audit.deepseek.available ? audit.deepseek.version : "missing"} · standalone native mount: no`);
    if (audit.deepseek.available) console.log(`DeepSeek installed tree     ${formatBytes(audit.deepseek.bytes)}; Web frontend package ${formatBytes(audit.deepseek.webFrontend.bytes)}`);
  }
}
