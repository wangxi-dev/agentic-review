import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const path = 'packages/review/workspace/components/file-viewer/adapters/windows/main.ts';
const bridge = readFileSync(new URL('./mock-bridge.js', import.meta.url), 'utf8').replaceAll("'src/main.ts'", JSON.stringify(path));
test.beforeEach(async ({ page }) => {
  await page.route('**/src/bridge.ts', route => route.fulfill({ contentType: 'application/javascript', body: bridge }));
  await page.goto('/?startup=1');
  await expect(page.locator('#file-path')).toHaveText(path);
});

const width = (node: Locator) => node.evaluate(el => Math.round(el.getBoundingClientRect().width));
type Panel = 'Files' | 'Comments';
const splitter = (page: Page, panel: Panel = 'Files') => page.getByRole('separator', { name: `Resize ${panel} panel` });
const toggle = (page: Page, action: 'Show' | 'Hide', panel: Panel) => page.getByRole('button', { name: `${action} ${panel} panel`, exact: true });
async function drag(page: Page, dx: number, panel: Panel = 'Files') {
  const box = (await splitter(page, panel).boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test('drag Files wider to read long file names or narrower for more code space without losing a draft', async ({ page }) => {
  const files = page.locator('#files-panel'), viewer = page.getByRole('main'), comments = page.getByRole('complementary', { name: 'Comments' });
  const label = files.locator(`[data-path="${path}"] .file-name`);
  const initial = await width(files), codeWidth = await width(viewer), commentsWidth = await width(comments);
  expect(await label.innerText()).toBe('main.ts');
  await page.getByRole('button', { name: 'new line 3', exact: true }).click();
  await page.getByLabel('Comment text').fill('Keep this draft');

  await drag(page, 180);
  expect(await width(files)).toBe(initial + 180);
  expect(await width(viewer)).toBeLessThan(codeWidth);
  expect(await width(comments)).toBe(commentsWidth);
  expect(await label.innerText()).toBe('main.ts');
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);

  await drag(page, -280);
  expect(await width(files)).toBe(initial - 100);
  expect(await width(viewer)).toBeGreaterThan(codeWidth);
  expect(await label.innerText()).toBe('main.ts');
  await expect(page.locator('#anchor-label')).toHaveText('New line 3');
  await expect(page.getByLabel('Comment text')).toHaveValue('Keep this draft');
  expect(await page.evaluate(() => (window as any).testCalls.some((c: any) => c.command === 'save_comments'))).toBe(false);

  await page.reload();
  await expect.poll(() => width(files)).toBe(initial - 100);
  await splitter(page).dblclick();
  await expect.poll(() => width(files)).toBe(initial);
});

test('dragging across an HTML preview stops at the size limits and releases the divider', async ({ page }) => {
  await page.locator('[data-path="examples/page.html"]').click();
  await expect(page.locator('iframe.html-preview')).toBeVisible();
  const files = page.locator('#files-panel'), handle = splitter(page);
  await drag(page, 850);
  expect(await width(files)).toBe(Number(await handle.getAttribute('aria-valuemax')));
  expect(await width(page.getByRole('main'))).toBeGreaterThanOrEqual(300);
  await drag(page, -740);
  expect(await width(files)).toBe(Number(await handle.getAttribute('aria-valuemin')));
  await expect(handle).not.toHaveClass(/dragging/);
  await expect(page.frameLocator('iframe.html-preview').getByText('HTML preview', { exact: true })).toBeVisible();
});

test('Comments divider moves in the direction dragged, independently of Files, and remembers its width', async ({ page }) => {
  const comments = page.locator('#comments-panel'), files = page.locator('#files-panel'), viewer = page.getByRole('main');
  const initial = await width(comments), left = await width(files), code = await width(viewer);
  await drag(page, -120, 'Comments');
  expect(await width(comments)).toBe(initial + 120);
  expect(await width(viewer)).toBe(code - 120);
  expect(await width(files)).toBe(left);
  await drag(page, 80, 'Comments');
  expect(await width(comments)).toBe(initial + 40);
  await page.reload();
  await expect.poll(() => width(comments)).toBe(initial + 40);
  const handle = splitter(page, 'Comments');
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  expect(await width(comments)).toBe(initial + 24);
  await page.keyboard.press('End');
  expect(await width(viewer)).toBeGreaterThanOrEqual(300);
  expect(await width(comments)).toBe(Number(await handle.getAttribute('aria-valuemax')));
  await handle.dblclick();
  expect(await width(comments)).toBe(initial);
});

test('hide both panels for a full-width viewer, then restore widths, filter, selection, and draft', async ({ page }) => {
  const files = page.locator('#files-panel'), comments = page.locator('#comments-panel'), viewer = page.getByRole('main');
  await page.getByLabel('Filter files').fill('main.ts');
  await page.getByRole('button', { name: 'new line 3', exact: true }).click();
  await page.getByLabel('Comment text').fill('Keep this draft');
  await drag(page, 70);
  await drag(page, -80, 'Comments');
  const left = await width(files), right = await width(comments);

  await toggle(page, 'Hide', 'Files').click();
  await expect(files).toBeHidden();
  await expect(splitter(page)).toHaveCount(0);
  expect(await width(comments)).toBe(right);
  await toggle(page, 'Hide', 'Comments').click();
  await expect(comments).toBeHidden();
  await expect(page.getByRole('separator')).toHaveCount(0);
  const restore = toggle(page, 'Show', 'Comments');
  await expect(restore).toHaveAttribute('aria-expanded', 'false');
  await expect(restore).toBeFocused();
  expect(await width(viewer)).toBe(await width(page.locator('.workspace')));

  await page.keyboard.press('Enter'); // Reopen from the same small button.
  await expect(toggle(page, 'Hide', 'Comments')).toHaveAttribute('aria-expanded', 'true');
  await expect(files).toBeHidden();
  expect(await width(comments)).toBe(right);
  await expect(page.getByLabel('Comment text')).toHaveValue('Keep this draft');
  await expect(page.locator('#anchor-label')).toHaveText('New line 3');
  await toggle(page, 'Show', 'Files').click();
  expect(await width(files)).toBe(left);
  await expect(page.getByLabel('Filter files')).toHaveValue('main.ts');
  await expect(page.locator('#file-path')).toHaveText(path);
  expect(await page.evaluate(() => (window as any).testCalls.some((c: any) => c.command === 'save_comments'))).toBe(false);
});

test('collapsed state survives reload and restoring panels in a smaller window preserves space for code', async ({ page }) => {
  const files = page.locator('#files-panel'), comments = page.locator('#comments-panel'), viewer = page.getByRole('main');
  await drag(page, 120);
  await drag(page, -120, 'Comments');
  const left = await width(files), right = await width(comments);
  for (const panel of ['Files', 'Comments'] as const) await toggle(page, 'Hide', panel).click();
  await page.reload();
  for (const panel of ['Files', 'Comments'] as const) await expect(toggle(page, 'Show', panel)).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 640 });
  for (const panel of ['Files', 'Comments'] as const) await toggle(page, 'Show', panel).click();
  expect(await width(viewer)).toBeGreaterThanOrEqual(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 940 });
  await expect.poll(() => width(files)).toBe(left);
  await expect.poll(() => width(comments)).toBe(right);
});

test('keyboard resizing respects layout bounds and restores the preferred width after a window resize', async ({ page }) => {
  const handle = splitter(page), files = page.locator('#files-panel');
  const initial = await width(files);
  await handle.focus();
  await page.keyboard.press('Home');
  const minimum = Number(await handle.getAttribute('aria-valuemin'));
  expect(await width(files)).toBe(minimum);
  await page.keyboard.press('ArrowLeft');
  expect(await width(files)).toBe(minimum);
  await page.keyboard.press('ArrowRight');
  expect(await width(files)).toBeGreaterThan(minimum);
  await page.keyboard.press('End');
  const maximum = Number(await handle.getAttribute('aria-valuemax'));
  expect(await width(files)).toBe(maximum);
  await expect(handle).toHaveAttribute('aria-valuenow', String(maximum));

  await page.setViewportSize({ width: 1000, height: 640 });
  await expect.poll(() => width(files)).toBeLessThan(maximum);
  expect(await width(page.getByRole('main'))).toBeGreaterThanOrEqual(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 940 });
  await expect.poll(() => width(files)).toBe(maximum);
  await page.keyboard.press('Enter');
  expect(await width(files)).toBe(initial);
  await page.reload();
  await expect.poll(() => width(files)).toBe(initial);
});
