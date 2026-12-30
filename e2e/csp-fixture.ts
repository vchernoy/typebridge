import type { Page } from '@playwright/test';

let nextFixtureId = 0;

/**
 * Load a bundled test fixture script from a routed same-origin URL so it satisfies
 * the pages' strict `script-src 'self'` CSP without relaxing the policy (#677, #767).
 */
export async function addFixtureScript(page: Page, content: string, type?: 'module'): Promise<void> {
  const path = `/__e2e-fixture__/${++nextFixtureId}.js`;
  await page.route(`**${path}`, route =>
    route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: content }),
  );
  await page.addScriptTag({ url: path, ...(type ? { type } : {}) });
}
