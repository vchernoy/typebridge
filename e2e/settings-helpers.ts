import { expect, type FrameLocator, type Locator, type Page } from '@playwright/test';

/**
 * Fill an embedded host-window editor.
 * Firefox: Playwright's first `fill` into a fresh iframe can no-op, and a real click
 * can time out when another host window's iframe intercepts pointer events. Setting
 * the value in-page and dispatching `input` matches what the editor listens for.
 */
export async function fillHostEditor(frame: FrameLocator, text: string, selector = '#editor'): Promise<void> {
  const field = frame.locator(selector);
  await field.evaluate((el, value) => {
    const input = el as HTMLTextAreaElement | HTMLInputElement;
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
  await expect(field).toHaveValue(text);
}

/** Settings live in a side panel (#123); these drive it the way a user would. */
export async function openSettings(page: Page): Promise<void> {
  const panel = page.locator('#settings-panel');
  if (await panel.isHidden()) await page.locator('#settings-open').click();
  await expect(panel).toBeVisible();
}

export async function closeSettings(page: Page): Promise<void> {
  const panel = page.locator('#settings-panel');
  if (await panel.isVisible()) await page.locator('#settings-close').click();
  await expect(panel).toBeHidden();
}

/** Open Settings, set a checkbox, and close the panel again. */
export async function setSetting(page: Page, selector: string, on: boolean): Promise<void> {
  await openSettings(page);
  const box = page.locator(selector);
  if (on) await box.check(); else await box.uncheck();
  await closeSettings(page);
}

type AutosaveRoot = Page | FrameLocator;

/** Keep/Delete dialog after going private on a saved document (#257 follow-up / #260). */
export function privateSavedCopyDialog(root: AutosaveRoot) {
  return root.getByRole('dialog', { name: 'Delete the saved copy?' });
}

/**
 * Dismiss Keep/Delete once visible. Call after starting go-private on a saved document;
 * the last pre-private save (and any persist delay) must finish before the dialog appears.
 */
export async function confirmPrivateSavedCopy(
  root: AutosaveRoot,
  choice: 'keep' | 'delete' = 'keep',
): Promise<void> {
  const dialog = privateSavedCopyDialog(root);
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole('button', {
    name: choice === 'delete' ? 'Delete saved copy' : 'Keep saved copy',
  }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Per-document Autosave checkbox in the editor chrome (#257).
 * Unchecked marks the shown document private and offers Keep/Delete of the saved copy.
 */
export async function setAutosave(
  page: Page,
  on: boolean,
  offChoice: 'keep' | 'delete' = 'keep',
): Promise<void> {
  const box = page.locator('#autosave');
  await expect(box).toBeEnabled();
  if (on) await box.check();
  else {
    await box.uncheck();
    const dialog = privateSavedCopyDialog(page);
    // Saved docs get Keep/Delete after the last pre-private save; never-saved clean docs skip it.
    await expect.poll(async () => {
      if (await dialog.isVisible()) return 'dialog';
      if (await box.isEnabled()) return 'done';
      return 'wait';
    }, { timeout: 15_000 }).not.toBe('wait');
    if (await dialog.isVisible()) await confirmPrivateSavedCopy(page, offChoice);
  }
  await expect(box).toBeChecked({ checked: on });
  // Going private may briefly keep the control disabled while an in-flight save finishes.
  await expect(box).toBeEnabled({ timeout: 15_000 });
}

/**
 * Global private session in Settings (`typebridge.autosave.v1`, inverted: on = save nothing).
 * Used by standalone and host pages (#257).
 */
export async function setPrivateSession(page: Page, on: boolean): Promise<void> {
  await openSettings(page);
  const box = page.locator('#private-session');
  if (on) await box.check();
  else await box.uncheck();
  await expect.poll(async () => page.evaluate(() => {
    return localStorage.getItem('typebridge.autosave.v1') === 'off';
  })).toBe(on);
  await closeSettings(page);
}

/**
 * #175 / #257: host Settings private session. `on` true means Autosave/saving is enabled
 * (private session off), matching the historical setHostAutosave(true) meaning.
 */
export async function setHostAutosave(page: Page, on: boolean): Promise<void> {
  await openSettings(page);
  const box = page.locator('#private-session');
  // private-session checked = save nothing = historical Autosave off.
  if (on) await box.uncheck();
  else await box.check();
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem('typebridge.autosave.v1');
    return raw !== 'off';
  })).toBe(on);
  // Confirm every live editor iframe mirrored the shared preference onto its per-doc checkbox
  // (new/non-private docs follow the session).
  await expect.poll(async () => page.evaluate(want => {
    const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe.host-editor')];
    if (frames.length === 0) return false;
    return frames.every(frame => {
      try {
        return frame.contentDocument?.querySelector<HTMLInputElement>('#autosave')?.checked === want;
      } catch {
        return false;
      }
    });
  }, on)).toBe(true);
  await closeSettings(page);
}

/** Find and Go to line open on demand (#123, step 2). */
export async function openFind(page: Page): Promise<void> {
  const bar = page.locator('#find-bar');
  if (await bar.isHidden()) await page.locator('#find-open').click();
  await expect(bar).toBeVisible();
}

export async function openGoto(page: Page): Promise<void> {
  const bar = page.locator('#goto-bar');
  if (await bar.isHidden()) await moreAction(page, '#goto-open');
  await expect(bar).toBeVisible();
}

/** The document list and its actions live in the ▾ document menu (#123, step 3). */
export async function openDocuments(page: Page): Promise<void> {
  const panel = page.locator('#doc-menu');
  if (await panel.isHidden()) await page.locator('#doc-menu-open').click();
  await expect(panel).toBeVisible();
}

export async function closeDocuments(page: Page): Promise<void> {
  const panel = page.locator('#doc-menu');
  // ▾ toggles the menu. If the app closes it between the visibility check and the click
  // (e.g. a document switch finishing), the click reopens it (#155): check and retry.
  await expect(async () => {
    if (await panel.isVisible()) await page.locator('#doc-menu-open').click();
    await expect(panel).toBeHidden({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

/** A page or an embedded editor frame: anything the Documents list can be found in. */
type ListScope = { locator(selector: string): Locator };

/** The Documents list (#459): a listbox whose rows carry the document id in `data-value`. */
export function documentRow(scope: ListScope, id: string): Locator {
  return scope.locator(`#drafts [role="option"][data-value="${id}"]`);
}

/** Id of the document the list marks selected (the open one); '' when none. Works while the menu is closed. */
export async function currentDocumentId(scope: ListScope): Promise<string> {
  return scope.locator('#drafts').evaluate(list =>
    list.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-value') ?? '');
}

/** Click a document's row in the open Documents menu: opens it and closes the menu, like a pointer pick. */
export async function pickDocumentRow(scope: ListScope, id: string): Promise<void> {
  await documentRow(scope, id).click();
}

/** Open the menu, pick a document (by value or { label }), and close the menu. */
export async function selectDocument(page: Page, value: string | { label: string }): Promise<void> {
  await openDocuments(page);
  if (typeof value === 'string') {
    await pickDocumentRow(page, value);
  } else {
    // Match the name shown on the row's first line (#459).
    const want = value.label;
    const id = await page.locator('#drafts [role="option"]').evaluateAll((rows, name) => {
      const match = rows.find(row => row.querySelector('.doc-row-title')?.textContent === name);
      return match?.getAttribute('data-value') ?? '';
    }, want);
    if (!id) throw new Error(`Document row not found for ${want}`);
    await pickDocumentRow(page, id);
  }
  await closeDocuments(page);
}

/** Open the menu and click one of its actions; the action closes the menu. Export formats
 * (#export-txt, #export-md, #export-json, #export-html) sit in Documents → Export… (#459). */
export async function documentAction(page: Page, selector: string): Promise<void> {
  if (/^#export-(txt|md|json|html)$/.test(selector)) return exportAction(page, selector);
  await openDocuments(page);
  await page.locator(selector).click();
}

/** Open Documents → Export… and choose a format by its item id (#459); the item closes Documents. */
export async function exportAction(page: Page, selector: string): Promise<void> {
  await openDocuments(page);
  const menu = page.locator('#export-menu');
  if (await menu.isHidden()) await page.locator('#export-open').click();
  await expect(menu).toBeVisible();
  await page.locator(selector).click();
}

/** Open the toolbar ⋯ Editing tools menu and choose an item (#351, #459); the item closes it. */
export async function moreAction(page: Page, selector: string): Promise<void> {
  const menu = page.locator('#more-menu');
  if (await menu.isHidden()) await page.locator('#more-open').click();
  await expect(menu).toBeVisible();
  await page.locator(selector).click();
}

/** Arm before an action that opens an in-page confirmation, as with native dialog handlers. */
export async function answerNextConfirmation(page: Page, accept: boolean, delay = 0): Promise<void> {
  const dialog = page.locator('.confirm-dialog');
  await expect(dialog).toBeVisible();
  if (delay) await page.waitForTimeout(delay);
  await dialog.getByRole('button').nth(accept ? 1 : 0).click();
  await expect(dialog).toHaveCount(0);
}
