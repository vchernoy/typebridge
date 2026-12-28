import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { documentAction } from './settings-helpers';

const source = (heading: string) => `# ${heading}\n\n\`\`\`calc\ninput x = 2\ny = x * 3\n\`\`\`\n\n:input[x] :value[y]`;
type Gate = { hold: boolean; pending(): number; release(failure?: boolean): void };
type TestWindow = Window & { previewGate: Gate };
const errorsByContext = new WeakMap<BrowserContext, string[]>();
test.beforeEach(({ context }) => {
  const errors: string[] = []; errorsByContext.set(context, errors);
  const observe = (page: Page) => page.on('pageerror', error => errors.push(error.message));
  for (const page of context.pages()) observe(page);
  context.on('page', observe);
});
test.afterEach(({ context }) => { expect(errorsByContext.get(context)).toEqual([]); });

async function paired(writer: Page, context: BrowserContext): Promise<Page> {
  await writer.goto('/editor.html');
  await writer.locator('#editor').fill(source('Original'));
  await writer.locator('#doc-menu-open').click();
  await writer.locator('#document-format').selectOption('markdown');
  await writer.keyboard.press('Escape');
  await expect(writer.locator('#save-indicator')).toHaveText('Saved');
  const preview = await context.newPage();
  await preview.addInitScript(() => {
    const held: ((failure: boolean) => void)[] = [];
    const gate = (window as unknown as TestWindow).previewGate = {
      hold: false,
      pending: () => held.length,
      release: (failure = false) => {
        const run = held.shift();
        if (!run) throw new Error('No held render result');
        run(failure);
      },
    };
    const descriptor = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage');
    if (!descriptor?.set) throw new Error('Worker message setter unavailable');
    Object.defineProperty(Worker.prototype, 'onmessage', {
      ...descriptor,
      set(this: Worker, listener: ((this: Worker, event: MessageEvent) => void) | null) {
        descriptor.set!.call(this, listener && ((event: MessageEvent) => {
          const run = (failure = false) => listener.call(this, failure
            ? new MessageEvent('message', { data: { id: event.data.id, kind: 'render-error' } }) : event);
          if (gate.hold && event.data?.kind === 'ok' && typeof event.data.payload?.html === 'string') held.push(run);
          else run();
        }));
      },
    });
  });
  await preview.goto('/editor.html');
  await expect(preview.locator('#editor')).toHaveValue(source('Original'));
  await preview.locator('#document-view-preview').click();
  await expect(preview.locator('#rendered-document h1')).toHaveText('Original');
  await expect(preview.locator('#rendered-document output')).toHaveText('6');
  // Freeze only the test clock while results are held; product deadlines remain unchanged.
  await preview.clock.install({ time: new Date() });
  await preview.clock.pauseAt(new Date(Date.now() + 1000));
  await preview.evaluate(() => { (window as unknown as TestWindow).previewGate.hold = true; });
  return preview;
}

async function refresh(writer: Page, preview: Page, heading: string, held = 1): Promise<void> {
  await writer.locator('#editor').fill(source(heading));
  // Playwright's installed clock also controls the writer's existing save debounce.
  await preview.clock.runFor(400);
  await expect(writer.locator('#save-indicator')).toHaveText('Saved');
  await expect(preview.locator('#editor')).toHaveValue(source(heading));
  await preview.clock.runFor(150);
  await expect.poll(() => preview.evaluate(() => (window as unknown as TestWindow).previewGate.pending())).toBe(held);
}

test('same-document Preview keeps its retired image until replacement and shares no stale inputs', async ({ page, context }) => {
  const preview = await paired(page, context);
  const root = preview.locator('#rendered-document');
  await refresh(page, preview, 'Replacement');
  await expect(root.locator('h1')).toHaveText('Original');
  await expect(root).toHaveAttribute('aria-busy', 'true');
  await expect(root).not.toContainText('Rendering…');
  expect(await root.evaluate(el => (el.firstElementChild as HTMLElement).inert)).toBe(true);
  await expect(root.locator('input')).toBeDisabled();
  // Even synthetic events cannot revive the retired runtime or persist its changed input.
  await root.locator('input').evaluate(el => {
    const field = el as HTMLInputElement;
    field.value = '999'; field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(root.locator('output')).toHaveText('6');
  await preview.locator('#share-open').click();
  await expect(preview.getByRole('dialog', { name: 'Share link', exact: true }).locator('#share-inputs')).toHaveCount(0);
  await preview.keyboard.press('Escape');
  await preview.evaluate(() => (window as unknown as TestWindow).previewGate.release());
  await expect(root.locator('h1')).toHaveText('Replacement');
  await expect(root.locator('input')).toHaveValue('2');
  await expect(root.locator('input')).toBeEnabled();
  await expect(root).not.toHaveAttribute('aria-busy', 'true');
  expect(await root.evaluate(el => (el.firstElementChild as HTMLElement).inert)).toBe(false);
  await expect(preview.locator('[data-preview-staging]')).toHaveCount(0);
});

test('superseded results and document changes cannot restore an old Preview', async ({ page, context }) => {
  const preview = await paired(page, context);
  const root = preview.locator('#rendered-document');
  await refresh(page, preview, 'Superseded');
  await refresh(page, preview, 'Newest', 2);
  await preview.evaluate(() => (window as unknown as TestWindow).previewGate.release());
  await expect(root.locator('h1')).toHaveText('Original');
  await expect(root).toHaveAttribute('aria-busy', 'true');
  await preview.evaluate(() => (window as unknown as TestWindow).previewGate.release());
  await expect(root.locator('h1')).toHaveText('Newest');
  await refresh(page, preview, 'Abandoned');
  await documentAction(preview, '#new-draft');
  await expect(preview.locator('#editor')).toHaveValue('');
  await expect(root).toBeEmpty();
  await preview.evaluate(() => (window as unknown as TestWindow).previewGate.release());
  await expect(root).toBeEmpty();
  await expect(preview.locator('[data-preview-staging]')).toHaveCount(0);
});

test('a failed replacement clears retained content and busy state while Edit remains available', async ({ page, context }) => {
  const preview = await paired(page, context);
  const root = preview.locator('#rendered-document');
  await refresh(page, preview, 'Failed replacement');
  await expect(root).toHaveAttribute('aria-busy', 'true');
  await preview.evaluate(() => (window as unknown as TestWindow).previewGate.release(true));
  await expect(root).toHaveText('Could not render this document. Switch to Edit to read the source.');
  await expect(root).not.toHaveAttribute('aria-busy', 'true');
  await expect(preview.locator('[data-preview-staging]')).toHaveCount(0);
  await preview.locator('#document-view-edit').click();
  await expect(preview.locator('#editor')).toBeVisible();
  await expect(preview.locator('#editor')).toHaveValue(source('Failed replacement'));
});
