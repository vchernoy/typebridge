import { expect, test } from '@playwright/test';

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('reopens the editor and restores a saved Russian draft after offline refresh', async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
    await page.goto('/editor.html');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      if (!registration.active) throw new Error('Offline worker did not activate');
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
      }
    });
    const field = page.getByRole('textbox', { name: 'Your text' });
    await field.fill('Привет! Это мой длинный пост.\nВторая строка.');
    await expect(page.locator('#status')).toContainText('Saved locally');
    await context.setOffline(true);
    await page.reload();
    try {
      await expect(field).toHaveValue('Привет! Это мой длинный пост.\nВторая строка.');
    } catch (error) {
      const diagnostics = await page.evaluate(async () => ({
        controller: !!navigator.serviceWorker.controller,
        activeDraft: sessionStorage.getItem('typebridge.activeDraft.v1'),
        draftCount: document.querySelectorAll('#drafts [role="option"]').length,
        resources: performance.getEntriesByType('resource').map(entry => entry.name),
        cacheNames: await caches.keys(),
        entries: await Promise.all((await caches.keys()).map(async name => ({ name, requests: (await (await caches.open(name)).keys()).map(request => request.url) }))),
      }));
      throw new Error(`Offline restoration failed: ${JSON.stringify({ diagnostics, errors })}`, { cause: error });
    }
    await field.fill('Редактирую без интернета');
    await expect(page.locator('#status')).toContainText('Saved locally');
    await page.reload();
    await expect(field).toHaveValue('Редактирую без интернета');
    await context.setOffline(false);
  });
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('offline reload initializes precached account UI without a lazy shared-runtime fetch', async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const scripts = new Set<string>();
    page.on('request', request => {
      if (request.resourceType() === 'script') scripts.add(request.url());
    });
    await page.goto('/editor.html');
    await expect(page.locator('#settings-account')).toBeAttached();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
      }
    });
    // Check CacheStorage directly so the browser HTTP cache cannot hide a missing static import.
    // Request routing breaks native offline navigation in Firefox; leave navigation unmodified.
    const missingScripts = await page.evaluate(async urls => {
      const missing: string[] = [];
      for (const url of urls) if (!await caches.match(url)) missing.push(url);
      return missing;
    }, [...scripts]);
    expect(scripts.size).toBeGreaterThan(0);
    expect(missingScripts).toEqual([]);
    await context.setOffline(true);
    try {
      await page.reload();
      // Account settings is a dynamic UI import with static dependencies shared with lazy features.
      await expect(page.locator('#settings-account')).toBeAttached();
      expect(errors).toEqual([]);
    } finally { await context.setOffline(false); }
  });
});
