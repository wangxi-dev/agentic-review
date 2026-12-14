import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const imageFixtures = Object.fromEntries(['sample.png', 'changed.png', 'sample.jpg', 'sample.webp'].map(name => [name,
  `data:image/${name.endsWith('.jpg') ? 'jpeg' : name.split('.').pop()};base64,${readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString('base64')}`,
]));
const bridge = readFileSync(new URL('./mock-bridge.js', import.meta.url), 'utf8')
  .replace('const imageFixtures = {};', `const imageFixtures = ${JSON.stringify(imageFixtures)};`);

test.beforeEach(async ({ page }) => {
  await page.route('**/src/bridge.ts', route => route.fulfill({ contentType: 'application/javascript', body: bridge }));
});

test('global content search works in git diff, git commit, and full folder modes and jumps to matching line', async ({ page }) => {
  await page.goto('/?startup=1');
  await expect(page.locator('#file-path')).toHaveText('src/main.ts');

  // 1. Git diff mode: search changed files by content
  await page.getByRole('button', { name: 'Content', exact: true }).click();
  await page.getByLabel('Filter files').fill('console.log');
  await expect(page.locator('.search-match[data-path="src/main.ts"][data-line="4"]')).toBeVisible();
  await expect(page.locator('.search-match[data-path="src/service.ts"]')).toHaveCount(0);

  // Clicking a match opens the file in source view at that line
  await page.locator('.search-match[data-path="src/main.ts"][data-line="4"]').click();
  await expect(page.locator('#content .code-table.source')).toBeVisible();
  await expect(page.locator('#content .code-line[data-new="4"]')).toHaveClass(/search-highlight-line/);

  // 2. Git commit mode: search commit's changed files by historical content
  await page.getByRole('button', { name: 'Git commit', exact: true }).click();
  await page.getByLabel('Filter files').fill('historical');
  await expect(page.locator('.search-match[data-path="src/main.ts"][data-line="1"]')).toBeVisible();

  // 3. Full folder mode: search all repository files including unchanged src/service.ts
  await page.getByRole('button', { name: 'Full folder', exact: true }).click();
  await page.getByLabel('Filter files').fill('targetToken');
  await expect(page.locator('.search-match[data-path="src/service.ts"][data-line="3"]')).toBeVisible();
  await page.locator('.search-match[data-path="src/service.ts"][data-line="3"]').click();
  await expect(page.locator('#file-path')).toHaveText('src/service.ts');
  await expect(page.locator('#content .code-line[data-new="3"]')).toBeVisible();

  // 4. Switching back to File name search works
  await page.getByRole('button', { name: 'File name', exact: true }).click();
  await page.getByLabel('Filter files').fill('*.json');
  await expect(page.locator('[data-path="config/data.json"]')).toBeVisible();
});

test('full source view supports block folding, Fold/Unfold all, and Ctrl+F in-file search with auto-unfold', async ({ page }) => {
  await page.goto('/?startup=1&file=src%2Fservice.ts');
  await expect(page.locator('#file-path')).toHaveText('src/service.ts');
  await expect(page.locator('#content .code-table.source.foldable')).toBeVisible();

  // Collapse the class block (lines 1-6)
  const classToggle = page.locator('.code-line[data-new="1"] .fold-toggle');
  await expect(classToggle).toHaveAttribute('aria-expanded', 'true');
  await classToggle.click();
  await expect(classToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.code-line[data-new="3"]')).toBeHidden();
  await expect(page.locator('.code-line[data-new="1"] .fold-placeholder')).toBeVisible();

  // Ctrl+F searches inside the file and auto-unfolds the collapsed block to reveal the match
  await page.keyboard.press('Control+f');
  await expect(page.locator('#file-find-bar')).toBeVisible();
  await page.locator('#file-find-input').fill('targetToken');
  await expect(page.locator('#file-find-count')).toHaveText('1 / 2');
  await expect(page.locator('.code-line[data-new="3"]')).toBeVisible();
  await expect(page.locator('mark.find-match-current')).toHaveCount(1);

  // Enter moves to next match
  await page.locator('#file-find-input').press('Enter');
  await expect(page.locator('#file-find-count')).toHaveText('2 / 2');

  // Case sensitivity toggle works
  await page.locator('#file-find-input').fill('TARGETTOKEN');
  await expect(page.locator('#file-find-count')).toHaveText('1 / 2');
  await page.locator('#file-find-case').click();
  await expect(page.locator('#file-find-count')).toHaveText('No results');

  // Escape closes find bar and cleans up marks
  await page.locator('#file-find-input').press('Escape');
  await expect(page.locator('#file-find-bar')).toBeHidden();
  await expect(page.locator('mark.find-match')).toHaveCount(0);

  // Fold all and Unfold all buttons work
  await page.getByRole('button', { name: 'Fold all', exact: true }).click();
  await expect(page.locator('.code-line[data-new="2"]')).toBeHidden();
  await page.getByRole('button', { name: 'Unfold all', exact: true }).click();
  await expect(page.locator('.code-line[data-new="2"]')).toBeVisible();
});
