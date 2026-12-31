import { statSync } from 'node:fs';
import path from 'node:path';

// Keep space for npm's ancestor .bin directories and Tauri's command wrapper.
const windowsBudget = 8191 - 2048;

function localVx(directory) {
  if (!/^[a-z]:[\\/]/i.test(directory)) return false;
  try {
    return statSync(path.join(directory, 'vx.exe'), { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    // Optional inherited directories may not be accessible to a build account.
    return false;
  }
}

/** Keep the selected tools reachable even when cmd.exe would discard the inherited PATH. */
export function childEnvironment(environment, first, { retainVx = false } = {}) {
  const env = { ...environment };
  const windows = process.platform === 'win32';
  const names = Object.keys(env).filter(key => windows ? /^path$/i.test(key) : key === 'PATH');
  const inherited = names.flatMap(key => (env[key] || '').split(path.delimiter)).filter(Boolean);
  for (const key of names) delete env[key];
  if (!windows) {
    env.PATH = [...new Set([...first, ...inherited])].join(path.delimiter);
    return env;
  }

  const priority = [...first];
  if (env.SystemRoot) priority.push(path.join(env.SystemRoot, 'System32'), env.SystemRoot);
  if (retainVx) {
    const vx = inherited.find(localVx);
    if (vx) priority.push(vx);
  }
  const seen = new Set();
  const entries = [];
  let budget = windowsBudget + 1;
  for (const directory of [...priority, ...inherited]) {
    const key = path.normalize(directory).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const required = priority.includes(directory);
    const cost = directory.length + 1;
    if (required && cost > budget) throw new Error('Required build tools exceed the Windows PATH budget');
    if (required) budget -= cost;
    entries.push({ directory, required, cost });
  }

  // vx can prepend enough directories to drop an installed Node runtime
  // from the end of a Windows PATH. Reserve its space in place, preserving
  // lookup order. Never introduce a directory the caller did not supply.
  if (retainVx && env.ProgramFiles) {
    const root = path.normalize(env.ProgramFiles).toLowerCase();
    for (const entry of entries) {
      if (entry.required || entry.cost > budget) continue;
      const relative = path.relative(root, entry.directory).replace(/[\\/]$/, '');
      if (/^(?:nodejs|nvm\\v\d+\.\d+\.\d+)$/i.test(relative)) {
        entry.required = true;
        budget -= entry.cost;
      }
    }
  }
  env.Path = entries.filter(entry => {
    if (entry.required) return true;
    if (entry.cost > budget) return false;
    budget -= entry.cost;
    return true;
  }).map(entry => entry.directory).join(';');
  return env;
}
