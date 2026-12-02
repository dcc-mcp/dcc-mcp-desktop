import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const nodeEnv = fileURLToPath(new URL('./node-env.mjs', import.meta.url));

for (let attempt = 1; attempt <= 3; attempt += 1) {
  const result = spawnSync(process.execPath, [nodeEnv, 'npm', 'ci', '--install-links', '--ignore-scripts'], {
    stdio: 'inherit',
  });
  if (result.status === 0) {
    process.exit(0);
  }
  if (attempt === 3) {
    process.exit(result.status ?? 1);
  }
  rmSync(path.join(process.cwd(), 'node_modules'), { recursive: true, force: true });
}
