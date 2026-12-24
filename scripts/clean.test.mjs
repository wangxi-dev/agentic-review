import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanBuildArtifacts } from './clean.mjs';

async function touch(root, relPath, content = 'x') {
  const full = join(root, relPath);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, content);
}

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), 'ar-clean-'));
  await touch(root, 'dist/index.html');
  await touch(root, 'dist-web/index.html');
  await touch(root, 'test-results/trace.zip');
  await touch(root, 'playwright-report/index.html');
  await touch(root, 'src-tauri/gen/schemas/desktop.json');
  await touch(root, 'src-tauri/target/.rustc_info.json');
  await touch(root, 'src-tauri/target/debug/deps/foo.rlib');
  await touch(root, 'src-tauri/target/main-msvc/deps/bar.rlib');
  await touch(root, 'src-tauri/target/release/deps/baz.rlib');
  await touch(root, 'src-tauri/target/release/build/qux/out');
  await touch(root, 'src-tauri/target/release/.fingerprint/fp');
  await touch(root, 'src-tauri/target/release/agentic_review.pdb');
  await touch(root, 'src-tauri/target/release/agentic-review.exe', 'binary');
  await touch(root, 'artifacts/backup.exe', 'keep');
  await touch(root, 'src/main.ts', 'source');
  return root;
}

test('default clean removes intermediate build artifacts and preserves release exe and backups', async () => {
  const root = await createFixture();
  try {
    const result = await cleanBuildArtifacts(root);
    assert.equal(result.dryRun, false);
    assert.deepEqual(result.preserved, ['src-tauri/target/release/agentic-review.exe']);
    assert.ok(existsSync(join(root, 'src-tauri/target/release/agentic-review.exe')));
    assert.ok(existsSync(join(root, 'artifacts/backup.exe')));
    assert.ok(existsSync(join(root, 'src/main.ts')));

    for (const removed of [
      'dist',
      'dist-web',
      'test-results',
      'playwright-report',
      'src-tauri/gen',
      'src-tauri/target/.rustc_info.json',
      'src-tauri/target/debug',
      'src-tauri/target/main-msvc',
      'src-tauri/target/release/deps',
      'src-tauri/target/release/build',
      'src-tauri/target/release/.fingerprint',
      'src-tauri/target/release/agentic_review.pdb',
    ]) {
      assert.equal(existsSync(join(root, removed)), false, `expected ${removed} to be removed`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('--dry-run reports targets without deleting files', async () => {
  const root = await createFixture();
  try {
    const result = await cleanBuildArtifacts(root, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.ok(result.removed.includes('dist'));
    assert.ok(result.removed.includes('src-tauri/target/debug'));
    assert.ok(existsSync(join(root, 'dist/index.html')));
    assert.ok(existsSync(join(root, 'src-tauri/target/debug/deps/foo.rlib')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('--all removes src-tauri/target completely including release binary', async () => {
  const root = await createFixture();
  try {
    const result = await cleanBuildArtifacts(root, { all: true });
    assert.deepEqual(result.preserved, []);
    assert.equal(existsSync(join(root, 'src-tauri/target')), false);
    assert.ok(existsSync(join(root, 'artifacts/backup.exe')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('removes src-tauri/target entirely when no release binary exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ar-clean-no-bin-'));
  try {
    await touch(root, 'src-tauri/target/debug/deps/foo.rlib');
    const result = await cleanBuildArtifacts(root);
    assert.deepEqual(result.removed, ['src-tauri/target']);
    assert.equal(existsSync(join(root, 'src-tauri/target')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
