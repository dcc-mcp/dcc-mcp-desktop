import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const platform = process.argv[2] ?? process.platform;
const target = process.argv[3];
const cargoTargetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(root, 'src-tauri', 'target');
const bundleDir = path.join(cargoTargetDir, ...(target ? [target] : []), 'release', 'bundle');
const patterns = {
  win32: [/\.msi$/i, /\.exe$/i],
  darwin: [/\.dmg$/i, /\.app\.tar\.gz$/i],
  linux: [/\.AppImage$/i, /\.deb$/i],
};
// The installer each platform downloads when the application updates itself.
const updaterArtifacts = {
  win32: /-setup\.exe$/i,
  darwin: /\.app\.tar\.gz$/i,
  linux: /\.AppImage$/i,
};
if (!patterns[platform]) {
  throw new Error(`unsupported bundle platform: ${platform}`);
}

const files = (await readdir(bundleDir, { recursive: true })).filter((entry) =>
  patterns[platform].some((pattern) => pattern.test(entry)),
);
if (files.length < patterns[platform].length) {
  throw new Error(`expected ${patterns[platform].length} bundle formats for ${platform}, found ${files.length}`);
}
for (const file of files) {
  const details = await stat(path.join(bundleDir, file));
  if (details.size === 0) {
    throw new Error(`empty bundle: ${file}`);
  }
  console.log(`verified ${file} (${details.size} bytes)`);
}

const updaterArtifact = files.find((file) => updaterArtifacts[platform].test(file));
if (!updaterArtifact) {
  throw new Error(`no updater artifact found for ${platform}`);
}
const signature = await stat(path.join(bundleDir, `${updaterArtifact}.sig`)).catch(() => undefined);
if (!signature || signature.size === 0) {
  throw new Error(`missing or empty updater signature for ${updaterArtifact}`);
}
console.log(`verified updater signature for ${updaterArtifact}`);
