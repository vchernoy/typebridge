import { expect, test, type Page } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';
import { closeSettings, openSettings } from './settings-helpers';

// Settings → Appearance → Style (ActiveMD 0.13.0 styles.css): the app and rendered documents.
const source = '```calc\ninput x = 2 in 0..10\n```\n\n:slider[Amount]{input=x step=1}\n\n:::question{type=single}\nPick\n\n::choice[A]{correct}\n::choice[B]\n:::\n\n::quiz-submit[Check]';

async function writeMarkdown(page: Page): Promise<void> {
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await field.fill(source);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-view-preview').click();
  await startQuiz(page);
}

/** The quiz hides its questions, radios included, until Start (ActiveMD 0.21.0). */
async function startQuiz(page: Page): Promise<void> {
  await page.locator('.active-doc').getByRole('button', { name: 'Start' }).click();
}

const html = (page: Page) => page.locator('html');
const radio = (page: Page) => page.locator('.active-doc input[type="radio"]').first();
const styleSelect = (page: Page) => page.getByRole('combobox', { name: 'Style', exact: true });

test('Style restyles the app and rendered documents, persists, reaches shared pages, and resets', async ({ page }) => {
  await page.goto('/editor.html');
  await writeMarkdown(page);
  await expect(radio(page)).toBeVisible();
  const settingsButton = page.locator('#settings-open');
  const plainBorder = await settingsButton.evaluate(el => getComputedStyle(el).borderTopWidth);
  await expect(radio(page)).not.toHaveCSS('appearance', 'none');
  await expect(html(page)).not.toHaveAttribute('data-active-style');

  await openSettings(page);
  await expect(styleSelect(page).locator('option')).toHaveText(['Plain', 'Hand-drawn', 'Bold (neo-brutalism)', 'Notebook', 'Chalkboard', 'Paper', 'Technical', 'High Contrast']);
  await expect(styleSelect(page)).toHaveValue('plain');
  await styleSelect(page).selectOption('brutal');
  await expect(html(page)).toHaveAttribute('data-active-style', 'brutal');
  // The document and the app around it change together.
  await expect(radio(page)).toHaveCSS('appearance', 'none');
  await expect(settingsButton).toHaveCSS('border-top-width', '3px');
  expect(plainBorder).not.toBe('3px');
  await expect(page.locator('#tab-indent')).toHaveCSS('appearance', 'none');
  // The Edit/Preview switch still shows which view is selected (#408 review).
  const pressedFill = await page.locator('#document-view-preview').evaluate(el => getComputedStyle(el).backgroundColor);
  const unpressedFill = await page.locator('#document-view-edit').evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(page.locator('#document-view-preview')).toHaveAttribute('aria-pressed', 'true');
  expect(pressedFill).not.toBe(unpressedFill);
  // The typing-mode switch keeps its own drawing.
  await expect(page.locator('#enabled')).toHaveCSS('border-radius', '999px');
  await radio(page).check();
  await expect(radio(page)).toBeChecked();

  // Notebook brings its own light paper even in the dark scheme.
  await page.getByRole('combobox', { name: 'Color scheme', exact: true }).selectOption('dark');
  await styleSelect(page).selectOption('notebook');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'light');

  await page.reload();
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(html(page)).toHaveAttribute('data-active-style', 'notebook');
  // Whether the started attempt was saved before the reload depends on whether this new
  // document's inputs were stored yet (#327); this test is about styles, so accept either.
  const start = page.locator('.active-doc').getByRole('button', { name: 'Start' });
  await expect(start.or(radio(page)).filter({ visible: true }).first()).toBeVisible();
  if (await start.isVisible()) await start.click();
  await expect(radio(page)).toHaveCSS('appearance', 'none');

  // The reader's own choice also applies on a shared reading page, app included.
  const encoded = await encodeSharePayload({ title: 'Styles', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  const reader = await page.context().newPage();
  await reader.goto('/read.html#doc=' + encoded.payload);
  await reader.locator('#read-text').getByRole('button', { name: 'Start' }).click();
  await expect(reader.locator('#read-text').getByRole('button', { name: 'Check' })).toBeEnabled();
  await expect(reader.locator('html')).toHaveAttribute('data-active-style', 'notebook');
  await expect(reader.locator('#read-text input[type="radio"]').first()).toHaveCSS('appearance', 'none');
  await reader.close();

  await openSettings(page);
  await page.locator('#reset-settings').click();
  await page.getByRole('dialog', { name: 'Reset settings to defaults?', exact: true }).getByRole('button', { name: 'Reset settings', exact: true }).click();
  await expect(html(page)).not.toHaveAttribute('data-active-style');
  await expect(styleSelect(page)).toHaveValue('plain');
  expect(await page.evaluate(() => localStorage.getItem('typebridge.style.v1'))).toBeNull();
});

test('a saved style applies before the application bundle loads', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('typebridge.style.v1', 'chalkboard'));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/assets/*.js', async route => { await gate; await route.continue(); });
  try {
    await page.goto('/editor.html', { waitUntil: 'commit' });
    await expect(html(page)).toHaveAttribute('data-active-style', 'chalkboard');
  } finally { release(); }
  await page.waitForLoadState('load');
  await expect(page.locator('#editor')).toBeEnabled();
});

test('the previous Hand-drawn checkbox carries over as the Hand-drawn style', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('typebridge.sketch.v1', 'on');
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(html(page)).toHaveAttribute('data-active-style', 'sketch');
  await openSettings(page);
  await expect(styleSelect(page)).toHaveValue('sketch');
  // Choosing Plain is final: the old key does not bring the sketch style back.
  await styleSelect(page).selectOption('plain');
  await page.reload();
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(html(page)).not.toHaveAttribute('data-active-style');
});

test('an unknown stored style stays plain', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('typebridge.style.v1', 'url(evil)'));
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(html(page)).not.toHaveAttribute('data-active-style');
});

test('host Settings changes the style in every window', async ({ page }) => {
  await page.goto('/');
  const frame = page.frameLocator('.host-window iframe.host-editor').first();
  await expect(frame.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  const panel = page.locator('#settings-panel');
  if (await panel.isHidden()) await page.locator('#settings-open').click();
  await expect(panel).toBeVisible();
  await styleSelect(page).selectOption('sketch');
  await expect(html(page)).toHaveAttribute('data-active-style', 'sketch');
  await expect(frame.locator('html')).toHaveAttribute('data-active-style', 'sketch');
});

test('plain corners follow browser support and reset when changing styles', async ({ page }) => {
  await page.goto('/editor.html');
  const smooth = await page.evaluate(() => CSS.supports('corner-shape', 'superellipse(1.5)'));
  const copy = page.locator('#copy');
  if (smooth) await expect(copy).toHaveCSS('corner-top-left-shape', 'superellipse(1.5)');
  await expect(copy).toHaveCSS('border-top-left-radius', smooth ? '11px' : '8px');
  await expect(page.locator('#editor')).toHaveCSS('border-top-left-radius', smooth ? '13.5px' : '10px');
  await expect(page.locator('section[aria-label="Editor"]')).toHaveCSS('border-top-left-radius', smooth ? '22px' : '16px');
  await expect(page.locator('#enabled')).toHaveCSS('border-top-left-radius', '999px');
  await page.evaluate(() => { document.documentElement.dataset.activeStyle = 'notebook'; });
  await expect(copy).toHaveCSS('border-top-left-radius', '4px');
  if (smooth) await expect(copy).not.toHaveCSS('corner-top-left-shape', 'superellipse(1.5)');
});

test('document navigation, secondary actions and fields use the selected profile', async ({ page }) => {
  await page.goto('/editor.html');
  await openSettings(page);
  for (const style of ['plain', 'sketch', 'brutal', 'notebook', 'chalkboard', 'paper', 'technical', 'contrast']) {
    await styleSelect(page).selectOption(style);
    const radius = (selector: string) => page.locator(selector).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius);
    expect(await radius('#share-open')).toBe(await radius('#settings-open'));
    expect(await radius('#draft-title')).toBe(await radius('#doc-search'));
    expect(await radius('#document-view-edit')).toBe('0px');
    await expect(page.locator('#enabled')).toHaveCSS('border-radius', '999px');
    if (style === 'brutal') {
      await expect(page.locator('#clear')).toHaveCSS('color', 'rgb(112, 47, 0)');
      await expect(page.locator('#doc-menu')).toHaveCSS('border-top-width', '3px');
    }
    if (style === 'plain' && await page.evaluate(() => CSS.supports('corner-shape', 'superellipse(1.5)'))) {
      expect(await radius('#share-open')).toBe('11px');
      expect(await radius('#doc-menu')).toBe('16px');
    }
  }
});

test('new profiles and compact density persist together across reload', async ({ page }) => {
  await page.goto('/editor.html');
  await openSettings(page);
  await page.locator('#density').selectOption('compact');
  await page.locator('#appearance').selectOption('dark');
  for (const id of ['paper', 'technical', 'contrast']) {
    await styleSelect(page).selectOption(id);
    await expect(html(page)).toHaveAttribute('data-active-style', id);
    await expect(page.locator('#settings-open')).toHaveCSS('border-top-width', id === 'contrast' ? '3px' : '2px');
  }
  await page.reload();
  await expect(html(page)).toHaveAttribute('data-density', 'compact');
  await expect(html(page)).toHaveAttribute('data-active-style', 'contrast');
  await expect(html(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');
});

// The 0.45.0 upgrade removes the old controls shim, but its new theme spacing is unreleased.
test('standalone toggles and compact groups keep theme spacing after the runtime upgrade (#779)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('```calc\ninput enabled = 1 in 0..1\n```\n\n:checkbox[Include fee]{input=enabled}\n\n:::controls[Options]\n:checkbox[Include tax]{input=enabled}\n:::\n\n:value[enabled]');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-view-preview').click();
  const root = page.locator('#rendered-document');
  const toggle = root.locator('.active-toggle').first();
  const box = toggle.locator('input[type="checkbox"]');
  for (const style of ['plain', 'sketch', 'brutal', 'notebook', 'chalkboard', 'paper', 'technical', 'contrast']) {
    await openSettings(page);
    await styleSelect(page).selectOption(style);
    await closeSettings(page);
    expect(await toggle.evaluate(el => parseFloat(getComputedStyle(el).columnGap))).toBeGreaterThan(0);
    await expect(box).toBeChecked();
    await box.focus();
    await page.keyboard.press('Space');
    await expect(root.locator('output[data-active-value="enabled"]')).toHaveText('0');
    await page.keyboard.press('Space');
    await expect(root.locator('output[data-active-value="enabled"]')).toHaveText('1');
  }
  const comfortable = await root.locator('.active-controls').evaluate(el => parseFloat(getComputedStyle(el).paddingBlockStart));
  await openSettings(page);
  await page.locator('#density').selectOption('compact');
  await closeSettings(page);
  expect(await root.locator('.active-controls').evaluate(el => parseFloat(getComputedStyle(el).paddingBlockStart))).toBeLessThan(comfortable);
});
