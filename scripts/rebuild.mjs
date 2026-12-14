import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Tauri's beforeBuildCommand compiles the frontend. Keep the Cargo cache warm.
const start = performance.now();
try {
  execSync('npx tauri build --no-bundle', { stdio: 'inherit' });
  const preview = join(homedir(), '.pi', 'agent', 'bin', 'agentic-review-preview.exe');
  if (process.platform === 'win32' && existsSync(preview)) {
    copyFileSync('src-tauri/target/release/agentic-review.exe', preview);
    console.log(`Updated ${preview}`);
  }
} finally {
  const seconds = (performance.now() - start) / 1000;
  console.log(`Desktop rebuild elapsed: ${seconds.toFixed(1)}s`);
  if (seconds > 180) console.warn('Rebuild exceeded the three-minute target.');
}
