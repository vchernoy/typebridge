import { expect, test } from '@playwright/test';

const files = ['favicon-16x16.png', 'favicon-32x32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og-image.png'];
test('landing and editor metadata describe interactive documents', async ({ page }) => {
  const title = 'TypeBridge — Write and share interactive documents';
  for (const url of ['/', '/editor.html']) {
    await page.goto(url);
    await expect(page).toHaveTitle(title);
    for (const selector of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) {
      await expect(page.locator(selector)).toHaveAttribute('content', title);
    }
    for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
      await expect(page.locator(selector)).toHaveAttribute('content', /interactive Markdown.*live calculations.*optional Russian transliteration/);
    }
  }
});

test('branding metadata points to the PNG assets and the canonical site', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('link[rel="icon"][sizes="16x16"]')).toHaveAttribute('href', '/favicon-16x16.png');
  await expect(page.locator('link[rel="icon"][sizes="32x32"]')).toHaveAttribute('href', '/favicon-32x32.png');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://typebridge.net/');
  for (const selector of ['meta[property="og:image"]', 'meta[name="twitter:image"]']) {
    await expect(page.locator(selector)).toHaveAttribute('content', 'https://typebridge.net/og-image.png');
  }
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  for (const file of files) {
    const response = await page.request.get('/' + file);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/png');
    expect([...((await response.body()).subarray(0, 8))]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  }
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('approved branding images are precached for offline use', async ({ page, context }) => {
    await page.goto('/editor.html');
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      if (!registration.active) throw new Error('Worker did not activate');
      if (!navigator.serviceWorker.controller) await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    });
    const cached = await page.evaluate(async names => {
      const matches = await Promise.all(names.map(name => caches.match('/' + name)));
      return matches.map(response => !!response);
    }, files);
    expect(cached).toEqual(files.map(() => true));
    await context.setOffline(true);
    for (const file of files) {
      expect(await page.evaluate(async url => (await fetch(url)).ok, '/' + file)).toBe(true);
    }
    await context.setOffline(false);
  });
});

// Shared links get a generic preview card in social posts and chats. Crawlers read the served HTML
// without running scripts and never see the #fragment, so the card is static and names no document.
test('reading and short-link pages serve a generic link preview card', async ({ page }) => {
  for (const path of ['/read.html', '/s/']) {
    const html = await (await page.request.get(path)).text();
    const meta = (key: string) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];
    expect(meta('og:title')).toBe('Shared document · TypeBridge');
    expect(meta('twitter:title')).toBe('Shared document · TypeBridge');
    expect(meta('og:description')).toMatch(/open the link to read it\.$/i);
    expect(meta('og:description')).toBe(meta('twitter:description'));
    expect(meta('og:image')).toBe('https://typebridge.net/og-image.png');
    expect(meta('twitter:card')).toBe('summary_large_image');
    // Not one canonical page: every link stays its own post, and pages stay out of search results.
    expect(meta('og:url')).toBeUndefined();
    expect(meta('robots')).toBe('noindex');
  }
});
