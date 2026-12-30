import { expect, test, type Locator } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';
import { fitFractionFences } from '../src/view/math-fences';

const formula = String.raw`$$\left(1+\frac{r}{100}\right)^n$$`;
const source = formula + '\n\n$$\\sqrt{\\frac{1}{1+x}}$$';

// Isolate the native engine from the app cascade while investigating #308.
// Keep the application regressions below independent of these fixture mutations.
test('bundled math font native delimiter sizing without the app cascade', async ({ page }, testInfo) => {
  const encoded = await encodeSharePayload({ title: 'Native math isolation', text: source, format: 'markdown', view: 'rendered', edit: true });
  if (!encoded.ok) throw new Error('Cannot encode fixture');
  await page.goto('/read.html#doc=' + encoded.payload);
  const math = page.locator('#read-text math').first();
  await expect(math).toBeVisible();
  await math.evaluate(async element => {
    await document.fonts.load(`${getComputedStyle(element).fontSize} "Fira Math"`, '(r100)');
  });
  const markup = await math.evaluate(element => {
    const copy = element.cloneNode(true) as Element;
    // This fixture has no authored sizes: remove renderer-generated minima so
    // the isolated document actually exercises the production correction.
    for (const fence of copy.querySelectorAll('mo[minsize]')) fence.removeAttribute('minsize');
    return copy.outerHTML;
  });
  const fontURL = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).find(name => /\/FiraMath-Regular-[\w-]+\.woff2/.test(name)));
  expect(fontURL).toBeTruthy();
  // A new, empty document removes both application and upstream styles. Load the
  // very same shipped font, rather than substituting another font or renderer.
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  await page.evaluate(async ({ markup, fontURL }) => {
    const face = new FontFace('Isolated math', `url("${fontURL}")`);
    document.fonts.add(await face.load());
    for (const mode of ['native', 'block', 'explicit-stretchy', 'authored']) {
      const host = document.createElement('div');
      host.innerHTML = markup;
      document.body.append(host);
      host.dataset.mode = mode;
      const element = host.querySelector('math')!;
      element.style.fontFamily = '"Isolated math"';
      element.style.fontSize = '16px';
      if (mode === 'block') element.style.display = 'block';
      if (mode === 'explicit-stretchy') for (const node of element.querySelectorAll('mo[fence]')) node.setAttribute('stretchy', 'true');
      if (mode === 'authored') for (const node of element.querySelectorAll('mo[fence]')) {
        node.setAttribute('minsize', '50px');
        node.setAttribute('maxsize', '50px');
      }
    }
  }, { markup, fontURL: fontURL! });
  // Exercise the same layout correction as the renderer, without its CSS.
  await page.evaluate(fitFractionFences, undefined);
  await expect(page.locator('[data-mode="authored"] mo').first()).toHaveAttribute('minsize', '50px');
  await expect(page.locator('[data-mode="authored"] mo').first()).toHaveAttribute('maxsize', '50px');
  const results = await page.evaluate(() => Array.from(document.body.children).map(host => {
      const parenthesis = Array.from(host.querySelectorAll('mo')).find(node => node.textContent === '(')!;
      const fraction = host.querySelector('mfrac')!;
      const parenthesisHeight = parenthesis.getBoundingClientRect().height;
      const fractionHeight = fraction.getBoundingClientRect().height;
      return { mode: (host as HTMLElement).dataset.mode, parenthesisHeight, fractionHeight, stretched: fractionHeight > 0 && parenthesisHeight >= fractionHeight };
    }));
  await testInfo.attach('native-math-geometry.json', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  expect(results).toEqual(results.map(result => ({ ...result, stretched: true })));
});

async function assertStretch(root: Locator): Promise<void> {
  const math = root.locator('math').first();
  await expect(math).toBeVisible();
  // Explicitly request the face before observing its load cycle. fonts.ready alone
  // may refer to the previous layout's cycle when a lazy stylesheet was just added.
  const loaded = await math.evaluate(async element => {
    const faces = await document.fonts.load(`${getComputedStyle(element).fontSize} "Fira Math"`, '(r100)');
    await document.fonts.ready;
    return faces.length > 0 && faces.every(face => face.status === 'loaded');
  });
  expect(loaded).toBe(true);
  // MathML font substitution can invalidate layout after the font-load promise.
  // Preserve the actual stretching requirement, waiting for that layout to settle.
  await expect.poll(async () => math.evaluate(element => {
    const parenthesis = Array.from(element.querySelectorAll('mo')).find(node => node.textContent === '(')!;
    const fraction = element.querySelector('mfrac')!;
    const dimensions = () => ({ parenthesis: parenthesis.getBoundingClientRect().height, fraction: fraction.getBoundingClientRect().height });
    const actual = dimensions();
    if (actual.fraction > 0 && actual.parenthesis >= actual.fraction) return { stretched: true };
    // Keep failure diagnostics read-only: inspecting styles must not trigger a
    // corrective mutation/reflow that could hide a production rendering defect.
    const metrics = (node: Element) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return { tag: node.tagName, text: node.textContent, height: rect.height, top: rect.top, bottom: rect.bottom,
        family: style.fontFamily, size: style.fontSize, lineHeight: style.lineHeight, display: style.display };
    };
    return { stretched: false, actual, metrics: [element, parenthesis, fraction, ...fraction.children].map(metrics), markup: element.outerHTML };

  })).toEqual({ stretched: true });
}

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  for (const surface of ['reader', 'editor'] as const) {
    test(`bundled math font stretches delimiters, loads once and works offline in ${surface}`, async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const fonts: string[] = [];
      context.on('request', request => { if (request.resourceType() === 'font') fonts.push(request.url()); });
      // Install the app's worker before the first renderer use so its font is cached on demand.
      await page.goto('/editor.html');
      await expect(page.locator('#editor')).toBeEnabled();
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      if (surface === 'reader') {
        const encoded = await encodeSharePayload({ title: 'Stretchy math', text: source, format: 'markdown', view: 'rendered', edit: true });
        if (!encoded.ok) throw new Error('Cannot encode fixture');
        await page.goto('/read.html#doc=' + encoded.payload);
      } else {
        await page.reload();
        await expect(page.locator('#editor')).toBeEnabled();
        await page.locator('#editor').fill(source);
        await page.locator('#doc-menu-open').click();
        await page.locator('#document-format').selectOption('markdown');
        await page.locator('#doc-menu-open').click();
        await page.locator('#document-view-preview').click();
      }
      const root = page.locator(surface === 'reader' ? '#read-text' : '#rendered-document');
      await assertStretch(root);
      // Live math replaces native markup. Exercise the same mutation path with a
      // taller nested fraction, then restore it and require the fence to shrink.
      const original = await root.locator('math').first().evaluate(element => {
        const fraction = element.querySelector('mfrac')!;
        const previous = fraction.innerHTML;
        const row = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mrow');
        row.append(fraction.firstElementChild!.cloneNode(true), fraction.cloneNode(true));
        fraction.replaceChild(row, fraction.firstElementChild!);
        return previous;
      });
      await assertStretch(root);
      // assertStretch does not prove the app's correction ran: WebKit and Chromium stretch the fence to
      // the taller fraction by themselves, while the correction waits for an animation frame. Reading the
      // minimum before that frame records the short one, which the restored fraction then equals (#600).
      await expect.poll(() => root.locator('math').first().evaluate(element =>
        parseFloat(element.querySelector('mo')!.getAttribute('minsize')!) - element.querySelector('mfrac')!.getBoundingClientRect().height,
      )).toBeGreaterThanOrEqual(0);
      const tallMinimum = await root.locator('math').first().locator('mo').first().getAttribute('minsize');
      await root.locator('math').first().evaluate((element, original) => { element.querySelector('mfrac')!.innerHTML = original; }, original);
      await assertStretch(root);
      await expect.poll(() => root.locator('math').first().locator('mo').first().getAttribute('minsize')).not.toBe(tallMinimum);
      expect(fonts).toHaveLength(1);
      const font = new URL(fonts[0]);
      expect(font.origin).toBe(new URL(page.url()).origin);
      expect(font.pathname).toMatch(/^\/assets\/FiraMath-Regular-[\w-]+\.woff2$/);
      // Chromium on this font-free Linux setup reproduces the original defect with a text font.
      // Keep this negative control separate from the production family and restore it immediately.
      if (test.info().project.name === 'chromium') {
        const math = root.locator('math').first();
        const control = await math.evaluate(element => {
          const old = element.getAttribute('style');
          (element as HTMLElement).style.fontFamily = 'serif';
          const parenthesis = Array.from(element.querySelectorAll('mo')).find(node => node.textContent === '(')!;
          const result = parenthesis.getBoundingClientRect().height < element.querySelector('mfrac')!.getBoundingClientRect().height;
          if (old === null) element.removeAttribute('style'); else element.setAttribute('style', old);
          return result;
        });
        expect(control).toBe(true);
        await assertStretch(root);
      }
      if (surface === 'reader') {
        const encoded = await encodeSharePayload({ title: 'Second render', text: source + '\n\nSecond render', format: 'markdown', view: 'rendered', edit: true });
        if (!encoded.ok) throw new Error('Cannot encode fixture');
        await page.evaluate(hash => { location.hash = hash; }, 'doc=' + encoded.payload);
        await expect(root).toContainText('Second render');
        await assertStretch(root);
      } else {
        await page.locator('#document-view-edit').click();
        await page.locator('#document-view-preview').click();
        await assertStretch(root);
        await expect(page.locator('#save-indicator')).toHaveText('Saved');
      }
      expect(fonts).toHaveLength(1);
      // Wait for the service worker's on-demand response to be durable before cutting connectivity.
      await expect.poll(() => page.evaluate(async url => {
        for (const key of await caches.keys()) {
          if (!key.startsWith('typebridge-')) continue;
          const cache = await caches.open(key);
          for (const request of await cache.keys()) if (request.url === url && await cache.match(request)) return true;
        }
        return false;
      }, fonts[0])).toBe(true);
      await context.setOffline(true);
      await page.reload();
      await assertStretch(root);
    });
  }
});

test('fraction updates measure only the changed formula once per frame', async ({ page }, testInfo) => {
  const encoded = await encodeSharePayload({ title: 'Batched fences', text: formula + '\n\n' + formula, format: 'markdown', view: 'rendered', edit: true });
  if (!encoded.ok) throw new Error('Cannot encode fixture');
  await page.goto('/read.html#doc=' + encoded.payload);
  await assertStretch(page.locator('#read-text'));
  const result = await page.locator('#read-text').evaluate(async root => {
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await nextFrame(); await nextFrame();
    const maths = Array.from(root.querySelectorAll('math'));
    const counts = [0, 0];
    const writes: string[] = [];
    const originals = maths.map(math => math.querySelector('mfrac')!.getBoundingClientRect);
    maths.forEach((math, index) => {
      const fraction = math.querySelector('mfrac')!;
      fraction.getBoundingClientRect = function () { counts[index]++; return originals[index].call(this); };
    });
    const observer = new MutationObserver(records => writes.push(...records.map(record => record.attributeName!)));
    observer.observe(root, { attributes: true, attributeFilter: ['minsize'], subtree: true });
    const numerator = maths[0].querySelector('mfrac')!.firstElementChild!;
    const original = numerator.textContent!;
    numerator.textContent = '2'; await Promise.resolve();
    numerator.textContent = '3'; await Promise.resolve();
    numerator.textContent = original;
    await nextFrame(); await nextFrame();
    observer.disconnect();
    maths.forEach((math, index) => { math.querySelector('mfrac')!.getBoundingClientRect = originals[index]; });
    const geometry = maths.map(math => ({
      fence: Array.from(math.querySelectorAll('mo')).find(node => node.textContent === '(')!.getBoundingClientRect().height,
      fraction: math.querySelector('mfrac')!.getBoundingClientRect().height,
    }));
    return { counts, writes, geometry };
  });
  await testInfo.attach('batched-fence-measurements.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result.counts).toEqual([1, 0]);
  expect(result.writes).toEqual([]);
  for (const geometry of result.geometry) {
    expect(geometry.fraction).toBeGreaterThan(0);
    expect(geometry.fence).toBeGreaterThanOrEqual(geometry.fraction);
  }
});
