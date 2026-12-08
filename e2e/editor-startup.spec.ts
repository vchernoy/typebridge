import { expect, test } from '@playwright/test';

for (const embedded of [false, true]) {
  test(`source stays disabled until startup restores the document (embedded=${embedded})`, async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    // Hold the editor entry module, leaving parsed HTML visible before any boot code.
    await page.route('**/assets/editor-*.js', async route => { await held; await route.continue(); });
    try {
      await page.goto(embedded ? '/' : '/editor.html', { waitUntil: 'commit' });
      const root = embedded ? page.frameLocator('.host-window[data-window-id="main"] iframe') : page;
      const editor = root.locator('#editor');
      await expect(editor).toBeVisible();
      await expect(editor).toBeDisabled();
      release();
      await expect(editor).toBeEnabled();
      await editor.fill('Ready after document restoration');
      await expect(root.locator('#save-indicator')).toHaveText('Saved');
      await expect(editor).toHaveValue('Ready after document restoration');
    } finally {
      release();
    }
  });
}
