import { expect, test, type Page } from '@playwright/test';
import {
  currentDocumentId,
  documentAction,
  documentRow,
  openDocuments,
  selectDocument,
  setAutosave,
} from './settings-helpers';

/**
 * Documents list (#459): an accessible listbox with two-line rows, an accent bar and
 * aria-current on the open document, badges instead of inline text, one date style,
 * auto-names from the first heading, and keyboard/pointer picking.
 */

test.use({ locale: 'en-US' });

const DAY = 24 * 60 * 60 * 1000;

async function saveText(page: Page, text: string): Promise<string> {
  await page.locator('#editor').fill(text);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  return currentDocumentId(page);
}

/** Two saved documents; the second ("Второй") is open. */
async function twoDocuments(page: Page): Promise<{ first: string; second: string }> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#draft-title').fill('Первый');
  const first = await saveText(page, 'первый текст');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
  await page.locator('#draft-title').fill('Второй');
  const second = await saveText(page, 'второй текст');
  expect(first).not.toBe(second);
  return { first, second };
}

async function setUpdatedAt(page: Page, id: string, updatedAt: number): Promise<void> {
  await page.evaluate(([docId, time]) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('documents', 'readwrite');
      const store = tx.objectStore('documents');
      const get = store.get(docId);
      get.onsuccess = () => { store.put({ ...get.result, updatedAt: time }); };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), [id, updatedAt] as const);
}

test('rows show a bold title, a muted preview and the edit time; the open document has an accent bar', async ({ page }) => {
  const { first, second } = await twoDocuments(page);
  await openDocuments(page);
  const list = page.getByRole('listbox', { name: 'Documents' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('option')).toHaveCount(2);

  const current = documentRow(page, second);
  await expect(current).toHaveAttribute('aria-current', 'true');
  await expect(current).toHaveAttribute('aria-selected', 'true');
  await expect(current.locator('.doc-row-title')).toHaveText('Второй');
  await expect(current.locator('.doc-row-preview')).toHaveText('второй текст');
  await expect(current.locator('.doc-row-time')).toHaveText('Just now');
  await expect(current).not.toContainText('current');
  await expect(current).toHaveAttribute('aria-label', 'Второй, второй текст, edited just now');
  const other = documentRow(page, first);
  await expect(other).not.toHaveAttribute('aria-current', /.*/);
  await expect(other).toHaveAttribute('aria-selected', 'false');

  // Line 1 is bold, line 2 is below it; the current row carries a coloured left border.
  const styles = await current.evaluate(row => {
    const title = row.querySelector('.doc-row-title')!;
    const meta = row.querySelector('.doc-row-meta')!;
    return {
      weight: Number(getComputedStyle(title).fontWeight),
      twoLines: meta.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 1,
      bar: getComputedStyle(row).borderLeftWidth,
      barColor: getComputedStyle(row).borderLeftColor,
      otherBar: getComputedStyle(row.parentElement!.querySelector('[role="option"]:not([aria-current])')!).borderLeftColor,
    };
  });
  expect(styles.weight).toBeGreaterThanOrEqual(600);
  expect(styles.twoLines).toBe(true);
  expect(styles.bar).toBe('4px');
  expect(styles.barColor).not.toBe(styles.otherBar);

  // One date style: relative within a week, then a short date (year only for other years).
  await setUpdatedAt(page, first, Date.now() - 3 * DAY - 60_000);
  await page.keyboard.press('Escape');
  await openDocuments(page);
  await expect(documentRow(page, first).locator('.doc-row-time')).toHaveText('3 days ago');
  await setUpdatedAt(page, first, new Date(2024, 10, 9, 12).getTime());
  await page.keyboard.press('Escape');
  await openDocuments(page);
  await expect(documentRow(page, first).locator('.doc-row-time')).toHaveText('Nov 9, 2024');
});

test('unsaved changes show an Unsaved badge, not inline text', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#draft-title').fill('Заметки');
  const id = await saveText(page, 'текст');
  await setAutosave(page, false);
  await page.locator('#editor').fill('текст и ещё');
  await openDocuments(page);
  const row = documentRow(page, id);
  await expect(row.locator('.doc-row-badge')).toHaveText(['Unsaved']);
  await expect(row).toHaveAttribute('aria-label', /^Заметки, Unsaved, текст и ещё, edited /);
});

test('a new private document shows a Private · Not saved badge', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await setAutosave(page, false);
  await page.locator('#editor').fill('секрет');
  await openDocuments(page);
  const privateRow = page.locator('#drafts [aria-current="true"]');
  await expect(privateRow.locator('.doc-row-badge')).toHaveText(['Private · Not saved']);
});

test('a document open in another host window gets a badge', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem('typebridge.host.layoutMode.v1', 'free'); });
  await page.goto('/');
  const first = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(first.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await first.locator('#editor').fill('альфа текст');
  await expect(first.locator('#save-indicator')).toHaveText('Saved');
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  const second = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(second.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await second.getByRole('button', { name: 'Documents', exact: true }).click();
  await second.locator('#new-draft').click();
  await expect(second.locator('#editor')).toHaveValue('');
  await second.locator('#editor').fill('бета текст');
  await expect(second.locator('#save-indicator')).toHaveText('Saved');

  await first.getByRole('button', { name: 'Documents', exact: true }).click();
  const beta = first.locator('#drafts [role="option"]', { hasText: 'бета текст' });
  await expect(beta.locator('.doc-row-badge')).toHaveText(['Open in another window']);
  await expect(beta).toHaveAttribute('aria-label', /, Open in another window, бета текст, /);
  const alpha = first.locator('#drafts [aria-current="true"]');
  await expect(alpha.locator('.doc-row-badge')).toHaveCount(0);
});

test('untitled documents are listed under their first heading or line; the title is unchanged', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(page.locator('#draft-title')).toHaveValue('Untitled document');
  await openDocuments(page);
  await page.locator('#document-format').selectOption('markdown');
  const markdown = await saveText(page, 'Intro line\n\n# ActivePress: rules\n\n## Later');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#draft-title')).toHaveValue('Untitled document 2');
  const plain = await saveText(page, '\n  Shopping list  \nmilk');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#draft-title')).toHaveValue('Untitled document 3');

  await openDocuments(page);
  await expect(documentRow(page, markdown).locator('.doc-row-title')).toHaveText('ActivePress: rules');
  await expect(documentRow(page, plain).locator('.doc-row-title')).toHaveText('Shopping list');
  // An empty untitled document keeps its placeholder name.
  await expect(page.locator('#drafts [aria-current="true"] .doc-row-title')).toHaveText('Untitled document 3');

  // Search matches the shown name as well as the stored title.
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await search.fill('activepress');
  await expect(page.locator('#drafts [role="option"]')).toHaveCount(1);
  await search.fill('Untitled document 2');
  await expect(page.locator('#drafts [role="option"] .doc-row-title')).toHaveText(['Shopping list']);

  // Opening it keeps the stored title in the title field.
  await documentRow(page, plain).click();
  await expect(page.locator('#editor')).toHaveValue('\n  Shopping list  \nmilk');
  await expect(page.locator('#draft-title')).toHaveValue('Untitled document 2');
});

test('arrow keys move the highlight without opening; Enter opens and returns to the text', async ({ page }) => {
  const { first, second } = await twoDocuments(page);
  await openDocuments(page);
  const list = page.locator('#drafts');
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await expect(search).toBeFocused();
  await search.press('ArrowDown');
  await expect(list).toBeFocused();
  // The open document is highlighted first (it is listed first: most recent).
  await expect(list).toHaveAttribute('aria-activedescendant', (await documentRow(page, second).getAttribute('id'))!);
  await list.press('ArrowDown');
  const firstRowId = (await documentRow(page, first).getAttribute('id'))!;
  await expect(list).toHaveAttribute('aria-activedescendant', firstRowId);
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  // Moving does not switch documents or close the menu.
  await expect(page.locator('#editor')).toHaveValue('второй текст');
  await expect(page.locator('#doc-menu')).toBeVisible();
  await list.press('Home');
  await expect(documentRow(page, second)).toHaveAttribute('data-active', 'true');
  await list.press('End');
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  await list.press('ArrowDown');
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  // The highlighted row shows a focus ring.
  expect(await documentRow(page, first).evaluate(row => getComputedStyle(row).outlineStyle)).not.toBe('none');

  await list.press('Enter');
  await expect(page.locator('#editor')).toHaveValue('первый текст');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#editor')).toBeFocused();
  expect(await currentDocumentId(page)).toBe(first);

  // Space opens too. The highlight starts on the open document (the second row).
  await openDocuments(page);
  await search.press('Enter');
  await expect(list).toBeFocused();
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  await list.press('ArrowUp');
  await list.press(' ');
  await expect(page.locator('#editor')).toHaveValue('второй текст');
  await expect(page.locator('#doc-menu')).toBeHidden();
});

test('a Markdown preview has no markers; plain text and search keep them', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#draft-title').fill('Правила');
  const text = '# ActivePress: **rules**\n\nSee [the docs](https://a.example/guide).';
  const id = await saveText(page, text);
  await openDocuments(page);
  const preview = documentRow(page, id).locator('.doc-row-preview');
  await expect(preview).toHaveText('# ActivePress: **rules** See [the docs](https://a.example/guide).');
  await page.locator('#document-format').selectOption('markdown');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.keyboard.press('Escape');
  await openDocuments(page);
  await expect(preview).toHaveText('ActivePress: rules See the docs.');
  await expect(documentRow(page, id)).toHaveAttribute('aria-label', /^Правила, ActivePress: rules See the docs\., edited /);
  // Search looks in the raw text, and the text itself is unchanged.
  await page.getByRole('searchbox', { name: 'Search documents' }).fill('](https://a.example');
  await expect(documentRow(page, id)).toBeVisible();
  await expect(page.locator('#editor')).toHaveValue(text);
});

test('typing letters in the list jumps to a row by its name', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const ids: Record<string, string> = {};
  for (const [i, name] of ['Арбуз', 'New York', 'Анна', 'Notes'].entries()) {
    if (i > 0) {
      await documentAction(page, '#new-draft');
      await expect(page.locator('#editor')).toHaveValue('');
    }
    await page.locator('#draft-title').fill(name);
    ids[name] = await saveText(page, `текст ${i}`);
  }
  // Most recent first: Notes, Анна, New York, Арбуз.
  await openDocuments(page);
  const list = page.locator('#drafts');
  const active = (name: string) => expect(documentRow(page, ids[name]!)).toHaveAttribute('data-active', 'true');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(list).toBeFocused();
  await active('Notes');

  // One letter moves on from the current row; the same letter again wraps around.
  await page.keyboard.press('n');
  await active('New York');
  await expect(list).toHaveAttribute('aria-activedescendant', (await documentRow(page, ids['New York']!).getAttribute('id'))!);
  await page.keyboard.press('n');
  await active('Notes');
  // Arrow keys end the word, so the next letters start a new one. Space is a letter in it.
  await page.keyboard.press('End');
  await active('Арбуз');
  await page.keyboard.type('new y');
  await active('New York');
  await expect(page.locator('#doc-menu')).toBeVisible();
  await expect(page.locator('#editor')).toHaveValue('текст 3');

  // Cyrillic letters (Playwright has no Cyrillic layout, so send the key events they make).
  const typeCyrillic = (letters: string) => list.evaluate((element, keys) => {
    for (const key of keys) element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }, [...letters]);
  await page.keyboard.press('Home');
  await typeCyrillic('ар');
  await active('Арбуз');
  await page.keyboard.press('Home');
  await typeCyrillic('а');
  await active('Анна');

  // With no word in progress, Space opens the highlighted row.
  await page.keyboard.press('ArrowDown');
  await active('New York');
  await page.keyboard.press(' ');
  await expect(page.locator('#editor')).toHaveValue('текст 1');
  await expect(page.locator('#doc-menu')).toBeHidden();
});

test('after a pause typeahead starts a new word, and Space opens again', async ({ page }) => {
  const { second } = await twoDocuments(page);
  await page.locator('#draft-title').fill('Beta plan');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
  await page.locator('#draft-title').fill('Alpha');
  await saveText(page, 'alpha text');
  await openDocuments(page);
  const list = page.locator('#drafts');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(list).toBeFocused();
  // Set the times instead of waiting: the pause is measured between key events.
  await list.evaluate(element => {
    const press = (key: string, at: number): void => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: at });
      element.dispatchEvent(event);
    };
    press('a', 10_000);
    press('b', 11_500);
  });
  await expect(documentRow(page, second)).toHaveAttribute('data-active', 'true');
  await expect(page.locator('#doc-menu')).toBeVisible();
  await list.evaluate(element => {
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: 13_000 });
    element.dispatchEvent(event);
  });
  await expect(page.locator('#editor')).toHaveValue('второй текст');
  await expect(page.locator('#doc-menu')).toBeHidden();
});

test('typeahead leaves modifier shortcuts and IME keys alone; Shift is part of a letter', async ({ page }) => {
  const { first, second } = await twoDocuments(page);
  await openDocuments(page);
  const list = page.locator('#drafts');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(list).toBeFocused();
  await expect(documentRow(page, second)).toHaveAttribute('data-active', 'true');
  // Each would move to "Первый" as a plain letter. True when the list took the key.
  const press = (init: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean }): Promise<boolean> => list.evaluate((element, options) =>
    !element.dispatchEvent(new KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true })), init);
  for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
    expect(await press({ key: 'п', ...init }), JSON.stringify(init)).toBe(false);
  }
  expect(await press({ key: 'Process' })).toBe(false);
  await expect(documentRow(page, second)).toHaveAttribute('data-active', 'true');
  // None of them is remembered as the start of a word.
  expect(await press({ key: 'П', shiftKey: true })).toBe(true);
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
});

test('a list refresh in the middle of a typed word keeps the word', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const ids: string[] = [];
  for (const [i, name] of ['Notes', 'New York', 'Beta'].entries()) {
    if (i > 0) {
      await documentAction(page, '#new-draft');
      await expect(page.locator('#editor')).toHaveValue('');
    }
    await page.locator('#draft-title').fill(name);
    ids.push(await saveText(page, `text ${i}`));
  }
  await openDocuments(page);
  const list = page.locator('#drafts');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(list).toBeFocused();
  // One step in the page: "n", a filtered refresh, "o" half a second later.
  const refreshedCount = await list.evaluate(element => {
    const press = (key: string, at: number): void => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: at });
      element.dispatchEvent(event);
    };
    press('n', 10_000);
    const search = document.querySelector<HTMLInputElement>('#doc-search')!;
    search.value = 'n';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    press('o', 10_500);
    return element.children.length;
  });
  expect(refreshedCount).toBe(2);
  // "n" alone is New York; "no" is Notes. A new word "o" would have found nothing and stayed.
  await expect(documentRow(page, ids[0]!)).toHaveAttribute('data-active', 'true');
  await expect(list).toBeFocused();
});

test('a typed search highlights the first match for ↓ and Enter', async ({ page }) => {
  const { first } = await twoDocuments(page);
  await openDocuments(page);
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await search.fill('первый');
  await search.press('Enter');
  await page.locator('#drafts').press('Enter');
  await expect(page.locator('#editor')).toHaveValue('первый текст');
  expect(await currentDocumentId(page)).toBe(first);
});

test('click opens a document and closes the menu; Escape closes and returns focus to ▾', async ({ page }) => {
  const { first, second } = await twoDocuments(page);
  await openDocuments(page);
  await documentRow(page, first).click();
  await expect(page.locator('#editor')).toHaveValue('первый текст');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#doc-menu-open')).toHaveAttribute('aria-expanded', 'false');
  expect(await currentDocumentId(page)).toBe(first);

  await openDocuments(page);
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await page.locator('#drafts').press('ArrowDown');
  await page.locator('#drafts').press('Escape');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#doc-menu-open')).toBeFocused();
  // Escape opened nothing.
  await expect(page.locator('#editor')).toHaveValue('первый текст');
  expect(await currentDocumentId(page)).not.toBe(second);
});

test('the list is disabled while a read-only viewer is still loading', async ({ page }) => {
  // IndexedDB never answers, so the viewer stays in its loading state.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: { open: () => ({}), deleteDatabase: () => ({}), databases: async () => [] },
    });
  });
  await page.goto(`/editor.html?mode=view&doc=${crypto.randomUUID()}`);
  const list = page.locator('#drafts');
  await expect(list).toHaveAttribute('aria-disabled', 'true');
  await expect(list).toHaveAttribute('tabindex', '-1');
  await page.locator('#doc-menu-open').click();
  await expect(page.locator('#doc-menu')).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await search.press('ArrowDown');
  await expect(search).toBeFocused();
  await list.press('Enter');
  await expect(page.locator('#doc-menu')).toBeVisible();
});

test('keyboard navigation keeps the highlighted row visible in a long, scrolling list', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  for (let i = 1; i <= 12; i++) {
    if (i > 1) {
      await documentAction(page, '#new-draft');
      await expect(page.locator('#editor')).toHaveValue('');
    }
    await page.locator('#draft-title').fill(`Документ ${i}`);
    await saveText(page, `текст ${i}`);
  }
  await openDocuments(page);
  const list = page.locator('#drafts');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(list).toBeFocused();
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const rowVisible = (): Promise<boolean> => list.evaluate(el => {
    const row = el.querySelector('[data-active="true"]')!;
    const box = el.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  });
  await list.press('End');
  await expect.poll(rowVisible).toBe(true);
  await list.press('Home');
  await expect.poll(rowVisible).toBe(true);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0);
  for (let i = 0; i < 11; i++) await list.press('ArrowDown');
  await expect.poll(rowVisible).toBe(true);
  for (let i = 0; i < 11; i++) await list.press('ArrowUp');
  await expect.poll(rowVisible).toBe(true);
});

test('a list refresh while moving through the rows keeps the highlight, so Enter opens that row', async ({ page }) => {
  const { first, second } = await twoDocuments(page);
  // Opening the menu reloads the list from storage; delay that refresh so it lands mid-navigation.
  await page.evaluate(() => { (window as Window & { __typebridgeDelayRefreshMs?: number }).__typebridgeDelayRefreshMs = 900; });
  await openDocuments(page);
  const list = page.locator('#drafts');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(documentRow(page, second)).toHaveAttribute('data-active', 'true');
  await list.press('ArrowDown');
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  // The delayed refresh re-renders the rows and re-assigns the current document.
  await page.waitForTimeout(1200);
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
  await list.press('Enter');
  await expect(page.locator('#editor')).toHaveValue('первый текст');
  expect(await currentDocumentId(page)).toBe(first);
  // Reopening the menu starts the highlight on the (new) open document again.
  await page.evaluate(() => { (window as Window & { __typebridgeDelayRefreshMs?: number }).__typebridgeDelayRefreshMs = 0; });
  await openDocuments(page);
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(documentRow(page, first)).toHaveAttribute('data-active', 'true');
});

test('an untitled Markdown document without a # heading is listed under its first line of text', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openDocuments(page);
  await page.locator('#document-format').selectOption('markdown');
  const id = await saveText(page, '```\ncode first\n```\nQueue recovery\n===\n\nBody');
  await openDocuments(page);
  await expect(documentRow(page, id).locator('.doc-row-title')).toHaveText('Queue recovery');
  await expect(page.locator('#draft-title')).toHaveValue('Untitled document');
});

test('a name from Markdown text has no markers, so typing its first letter finds the row', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openDocuments(page);
  await page.locator('#document-format').selectOption('markdown');
  const id = await saveText(page, '**Bold** start, mail <me@example.com>');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
  await page.locator('#draft-title').fill('Alpha');
  await saveText(page, 'alpha text');
  await openDocuments(page);
  const row = documentRow(page, id);
  await expect(row.locator('.doc-row-title')).toHaveText('Bold start, mail me@example.com');
  await expect(row.locator('.doc-row-preview')).toHaveText('Bold start, mail me@example.com');
  await page.getByRole('searchbox', { name: 'Search documents' }).press('ArrowDown');
  await expect(row).not.toHaveAttribute('data-active', 'true');
  await page.keyboard.press('b');
  await expect(row).toHaveAttribute('data-active', 'true');
});


test('a pointer pick survives an autosave list refresh without moving its target (#737)', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await field.fill('First'); await page.clock.runFor(400);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const first = await currentDocumentId(page);
  await documentAction(page, '#new-draft'); await expect(field).toHaveValue('');
  await field.fill('Second'); await page.clock.runFor(400);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const second = await currentDocumentId(page);
  await selectDocument(page, first); await expect(field).toHaveValue('First');
  // Keep edited-order stable before pressing the other document's row.
  await field.fill('Primed first'); await page.clock.runFor(400);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await field.fill('Updated first'); await openDocuments(page);
  const target = documentRow(page, second);
  await expect(target).toBeVisible(); const before = (await target.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.clock.runFor(400);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await expect(documentRow(page, first).locator('.doc-row-preview')).toHaveText('Updated first');
  const after = (await target.boundingBox())!;
  expect(after.x).toBe(before.x); expect(after.y).toBe(before.y);
  await page.mouse.up();
  await expect(field).toHaveValue('Second');
  // Picking schedules menu close for the next task; the test clock is paused.
  await page.clock.runFor(0);
  await expect(page.locator('#doc-menu')).toBeHidden();
});
