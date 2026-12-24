import { existsSync } from 'node:fs';
import { readdir, rm, statfs } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INTERMEDIATE_DIRS = [
  'dist',
  'dist-web',
  'test-results',
  'playwright-report',
  join('src-tauri', 'gen'),
];

const CARGO_TARGET_DIR = join('src-tauri', 'target');
const PRESERVED_RELEASE_BINARIES = new Set(['agentic-review.exe', 'agentic-review']);

const RM_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };

async function listEntryNames(dir) {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir);
  return entries.sort();
}

export async function planCleanTargets(rootDir, { all = false } = {}) {
  const root = resolve(rootDir);
  const remove = [];
  const preserve = [];

  for (const rel of INTERMEDIATE_DIRS) {
    const abs = join(root, rel);
    if (existsSync(abs)) remove.push(abs);
  }

  const targetDir = join(root, CARGO_TARGET_DIR);
  if (existsSync(targetDir)) {
    if (all) {
      remove.push(targetDir);
    } else {
      const targetEntries = await listEntryNames(targetDir);
      const releaseDir = join(targetDir, 'release');
      const releaseEntries = await listEntryNames(releaseDir);
      const preservedRelease = releaseEntries.filter((name) => PRESERVED_RELEASE_BINARIES.has(name));

      if (preservedRelease.length === 0) {
        remove.push(targetDir);
      } else {
        for (const name of targetEntries) {
          if (name !== 'release') remove.push(join(targetDir, name));
        }
        for (const name of releaseEntries) {
          const abs = join(releaseDir, name);
          if (PRESERVED_RELEASE_BINARIES.has(name)) {
            preserve.push(abs);
          } else {
            remove.push(abs);
          }
        }
      }
    }
  }

  return { remove, preserve };
}

export async function cleanBuildArtifacts(rootDir, { all = false, dryRun = false } = {}) {
  const root = resolve(rootDir);
  const { remove, preserve } = await planCleanTargets(root, { all });
  const toRelative = (p) => relative(root, p).replaceAll('\\', '/');

  if (dryRun || remove.length === 0) {
    return {
      removed: remove.map(toRelative),
      preserved: preserve.map(toRelative),
      freedBytes: 0,
      dryRun,
    };
  }

  let beforeFree = null;
  try {
    const fsStats = await statfs(root);
    beforeFree = fsStats.bavail * fsStats.bsize;
  } catch {
    beforeFree = null;
  }

  for (const abs of remove) {
    await rm(abs, RM_OPTIONS);
  }

  let freedBytes = 0;
  if (beforeFree !== null) {
    try {
      const fsStats = await statfs(root);
      const afterFree = fsStats.bavail * fsStats.bsize;
      freedBytes = Math.max(0, afterFree - beforeFree);
    } catch {
      freedBytes = 0;
    }
  }

  return {
    removed: remove.map(toRelative),
    preserved: preserve.map(toRelative),
    freedBytes,
    dryRun: false,
  };
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function parseArgs(argv) {
  let all = false;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--all') {
      all = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else {
      throw new Error(`Unknown argument: ${arg}\nUsage: node scripts/clean.mjs [--all] [--dry-run]`);
    }
  }
  return { all, dryRun };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const start = performance.now();
  const result = await cleanBuildArtifacts(rootDir, options);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);

  if (result.removed.length === 0) {
    console.log('No build artifacts to clean.');
  } else {
    const verb = result.dryRun ? 'Would remove' : 'Removed';
    console.log(`${verb} ${result.removed.length} artifact path(s):`);
    for (const p of result.removed) console.log(`  - ${p}`);
  }

  if (result.preserved.length > 0) {
    console.log('Preserved release executable(s) (pass --all to remove):');
    for (const p of result.preserved) console.log(`  - ${p}`);
  }

  if (!result.dryRun && result.removed.length > 0) {
    const freedNote = result.freedBytes > 0 ? `, freed ~${formatBytes(result.freedBytes)}` : '';
    console.log(`Clean completed in ${seconds}s${freedNote}.`);
  }
}
