import { expect, test } from '@playwright/test';
import { openDocuments, openFind, openSettings } from './settings-helpers';

const KEY = 'typebridge.transliteration.shortcut.v1';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
});

for (const saved of [null, 'default', 'invalid']) {
  test(`the macOS default is Command+E (#105), preserves content and leaves other keys alone; stored=${saved}`, async ({ page }) => {
    await page.addInitScript(({ key, value }) => {
      if (value !== null) localStorage.setItem(key, value);
    }, { key: KEY, value: saved });
    await page.goto('/editor.html');
    const field = page.locator('#editor');
    await expect(field).toBeEnabled();
    await field.fill('Привет 🙂');
    await expect(page.locator('#status')).toContainText('Saved locally');
    await expect(page.locator('#shortcut-label')).toHaveText('(⌘E)');
    await expect(page.locator('#enabled')).toHaveAttribute('title', '⌘E');
    await expect(page.locator('#translit-shortcut option[value="default"]')).toHaveText('Default (⌘E)');
    const intercepted = await field.evaluate(el => {
      return [{ code: 'Space', key: ' ', metaKey: true, shiftKey: true }, { code: 'KeyE', key: 'e', ctrlKey: true }].map(init => {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      });
    });
    // Control+E is macOS's own "end of line".
    expect(intercepted).toEqual([false, false]);
    await expect(page.locator('#enabled')).toBeChecked();
    await field.press('Meta+e');
    await expect(page.locator('#enabled')).not.toBeChecked();
    await expect(field).toHaveValue('Привет 🙂');
    await expect(page.locator('#mode-announcement')).toHaveText('Transliteration off');
    await page.reload();
    await expect(field).toHaveValue('Привет 🙂');
    await expect(page.locator('#shortcut-label')).toHaveText('(⌘E)');
    // Restored text and labels can precede title readiness; press does not wait for enabled.
    const title = page.locator('#draft-title');
    await expect(title).toBeEnabled();
    await title.press('Meta+e');
    await expect(page.locator('#enabled')).toBeChecked();
  });
}

for (const saved of ['f7', 'f8', 'f9', 'off']) {
  test(`saved macOS ${saved} choice survives reload and reset selects new default`, async ({ page }) => {
    await page.addInitScript(key => {
      if (!sessionStorage.getItem('shortcut-seeded')) {
        localStorage.setItem(key.key, key.saved);
        sessionStorage.setItem('shortcut-seeded', 'yes');
      }
    }, { key: KEY, saved });
    await page.goto('/editor.html');
    await expect(page.locator('#editor')).toBeEnabled();
    await expect(page.locator('#translit-shortcut')).toHaveValue(saved);
    await page.locator('#editor').press('Meta+e');
    await expect(page.locator('#enabled')).toBeChecked();
    if (saved !== 'off') {
      await expect(page.locator('#shortcut-label')).toHaveText(`(⇧⌘${saved.toUpperCase()})`);
      await page.locator('#editor').press(`Meta+Shift+${saved.toUpperCase()}`);
      await expect(page.locator('#enabled')).not.toBeChecked();
    } else {
      await page.locator('#editor').press('Meta+Shift+F7');
      await expect(page.locator('#enabled')).toBeChecked();
    }
    await page.reload();
    await expect(page.locator('#editor')).toBeEnabled();
    await expect(page.locator('#translit-shortcut')).toHaveValue(saved);
    await openSettings(page);
    await page.locator('#shortcut-reset').click();
    await expect(page.locator('#shortcut-label')).toHaveText('(⌘E)');
    expect(await page.evaluate(key => localStorage.getItem(key), KEY)).toBe('default');
    await page.reload();
    await expect(page.locator('#editor')).toBeEnabled();
    await expect(page.locator('#translit-shortcut')).toHaveValue('default');
    await expect(page.locator('#shortcut-label')).toHaveText('(⌘E)');
  });
}

test('macOS default leaves composition, extra modifiers and unrelated fields alone', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
    const blocked = await page.locator('#editor').evaluate((el, init) => {
      const event = new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', metaKey: true, bubbles: true, cancelable: true, ...init });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }, options);
    expect(blocked).toBe(false);
  }
  const blocked = await page.locator('#rules-text').evaluate(el => {
    const event = new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', metaKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(blocked).toBe(false);
  await expect(page.locator('#enabled')).toBeChecked();
});

test('macOS new default works when shortcut preferences cannot be read or written', async ({ page }) => {
  await page.addInitScript(key => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (name) { if (name === key) throw new DOMException('Blocked', 'SecurityError'); return get.call(this, name); };
    Storage.prototype.setItem = function (name, value) { if (name === key) throw new DOMException('Blocked', 'SecurityError'); return set.call(this, name, value); };
  }, KEY);
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').press('Meta+e');
  await expect(page.locator('#enabled')).not.toBeChecked();
  await openSettings(page);
  await page.locator('#translit-shortcut').selectOption('f8');
  await page.locator('#shortcut-reset').click();
  await expect(page.locator('#shortcut-status')).toHaveText('Shortcut could not be saved');
  await page.locator('#editor').press('Meta+e');
  await expect(page.locator('#enabled')).toBeChecked();
});

test('macOS: ⌘E switches in every text field, also with a Russian layout, and Escape does not (#105)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const enabled = page.locator('#enabled');
  let on = true;
  const switchIn = async (selector: string): Promise<void> => {
    await page.locator(selector).press('Meta+e');
    on = !on;
    await expect(enabled).toBeChecked({ checked: on });
  };
  await openFind(page);
  for (const id of ['#editor', '#find-text', '#replace-text', '#draft-title']) await switchIn(id);
  await openDocuments(page);
  await switchIn('#doc-search');
  await page.locator('#shared-library > summary').click();
  await switchIn('#shared-search');
  await page.locator('#shared-search').press('Escape');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(enabled).toBeChecked({ checked: on });
  const prevented = await page.locator('#editor').evaluate(el => {
    const event = new KeyboardEvent('keydown', { code: 'KeyE', key: 'у', metaKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  });
  // Taken from the browser, whose own ⌘E would copy the selection to its Find.
  expect(prevented).toBe(true);
  await expect(enabled).toBeChecked({ checked: !on });
});

test('macOS: a held ⌘E switches once and none of its repeats reach the browser (#105)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const prevented = await page.locator('#editor').evaluate(el => [false, true, true].map(repeat => {
    const event = new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', metaKey: true, repeat, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }));
  expect(prevented).toEqual([true, true, true]);
  await expect(page.locator('#enabled')).not.toBeChecked();
});
