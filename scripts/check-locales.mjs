import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localesDir = path.join(rootDir, 'src', 'locales');
const baseFile = 'zh-CN.json';

function flattenKeys(obj, prefix = '', out = new Map()) {
  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      flattenKeys(val, fullKey, out);
    } else {
      const vars = Array.from(String(val).matchAll(/\{\{(\w+)\}\}/g))
        .map((m) => m[1])
        .sort()
        .join(',');
      out.set(fullKey, vars);
    }
  }
  return out;
}

const files = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json')).sort();
if (!files.includes(baseFile)) {
  console.error(`Missing base locale file: ${baseFile}`);
  process.exit(1);
}

const baseCatalog = JSON.parse(fs.readFileSync(path.join(localesDir, baseFile), 'utf8'));
const baseMap = flattenKeys(baseCatalog);
let hasError = false;

for (const file of files) {
  if (file === baseFile) continue;
  const targetCatalog = JSON.parse(fs.readFileSync(path.join(localesDir, file), 'utf8'));
  const targetMap = flattenKeys(targetCatalog);

  for (const [k, vars] of baseMap.entries()) {
    if (!targetMap.has(k)) {
      console.error(`[${file}] Missing translation key: ${k}`);
      hasError = true;
    } else if (targetMap.get(k) !== vars) {
      console.error(
        `[${file}] Placeholder mismatch on "${k}": expected {{${vars}}}, got {{${targetMap.get(k)}}}`,
      );
      hasError = true;
    }
  }

  for (const k of targetMap.keys()) {
    if (!baseMap.has(k)) {
      console.error(`[${file}] Extra unknown key: ${k}`);
      hasError = true;
    }
  }
}

if (hasError) {
  process.exit(1);
}

console.log(
  `Verified ${files.length} locale catalogs (${files.join(', ')}) — ${baseMap.size} keys with 100% schema & interpolation parity.`,
);
