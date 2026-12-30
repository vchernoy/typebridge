import { expect, test, type Page } from '@playwright/test';
import { encodeSharePayload, type SharedDocument } from '../src/editor/share-link';

const link = async (doc: SharedDocument): Promise<string> => {
  const encoded = await encodeSharePayload(doc);
  if (!encoded.ok) throw new Error(encoded.reason);
  return '/embed.html#doc=' + encoded.payload;
};
const markdown = (text: string, view: SharedDocument['view'] = 'rendered'): SharedDocument =>
  ({ title: 'Interactive example', text, format: 'markdown', view, edit: false });

test('embedded Markdown renders calculations and responds to input', async ({ page }) => {
  await page.goto(await link(markdown('```calc\ninput x = 3 in 1..10\ny = x * 2\n```\n\n:edit[Amount]{input=x} Result: :value[y]')));
  await expect(page.locator('#embed-title')).toHaveText('Interactive example');
  const output = page.locator('#embed-content output');
  await expect(output).toHaveText('6');
  await page.getByRole('spinbutton', { name: 'Amount' }).fill('5');
  await expect(output).toHaveText('10');
  await expect(page.locator('#read-share, #edit-copy, #editor')).toHaveCount(0);
});

test('embedded documents are sanitized and malformed links fail safely', async ({ page }) => {
  await page.goto(await link({
    title: '<img src=x>',
    text: '<img src=x onerror="window.pwned=1">',
    format: 'plain', view: 'source', edit: false,
  }));
  await expect(page.locator('#embed-title')).toHaveText('<img src=x>');
  await expect(page.locator('#embed-content')).toHaveText('<img src=x onerror="window.pwned=1">');
  await expect(page.locator('#embed-content img, #embed-title img')).toHaveCount(0);
  await page.goto('/embed.html#doc=1.@@@');
  await expect(page.locator('#embed-content')).toHaveText('This shared document cannot be opened.');
  await page.goto('/embed.html#doc=9.abc');
  await expect(page.locator('#embed-content')).toContainText('newer version of TypeBridge');
});

test('local anchors scroll inside the embed without losing the shared document', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 400 });
  const url = await link(markdown('See the note[^1] and [a heading](#nowhere).\n\n' + 'Filler paragraph.\n\n'.repeat(40) + '[^1]: The footnote.'));
  await page.goto(url);
  const hash = new URL(page.url()).hash;
  await page.getByRole('link', { name: 'a heading' }).click();
  await page.locator('#embed-content a[data-footnote-ref]').click();
  await expect(page.getByText('The footnote.')).toBeInViewport();
  expect(new URL(page.url()).hash).toBe(hash);
  await expect(page.locator('#embed-content')).not.toContainText('cannot be opened');
});

test('Markdown shared as source stays source in the embed', async ({ page }) => {
  await page.goto(await link(markdown('**Bold** and [a link](#x)', 'source')));
  await expect(page.locator('#embed-content')).toHaveText('**Bold** and [a link](#x)');
  await expect(page.locator('#embed-content a, #embed-content strong')).toHaveCount(0);
});

test('external links open outside the frame', async ({ page }) => {
  await page.goto(await link(markdown('[Docs](https://example.com/docs)')));
  const anchor = page.getByRole('link', { name: 'Docs' });
  // The window listener runs after the embed's own handler, so the test checks it without navigating.
  await page.evaluate(() => window.addEventListener('click', event => event.preventDefault()));
  await anchor.click();
  await expect(anchor).toHaveAttribute('target', '_blank');
  await expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
});

test('Share offers embed code that opens the same payload on the embed page', async ({ page }) => {
  await setText(page, 'Embed fixture', '**Embedded**');
  await page.locator('#share-open').click();
  const sheet = page.getByRole('dialog', { name: 'Share link', exact: true });
  const shareLink = sheet.getByRole('textbox', { name: 'Link' });
  await expect(shareLink).not.toHaveValue('');
  await sheet.locator('#share-embed-toggle').click();
  await expect(sheet.getByRole('button', { name: 'Copy embed code' })).toBeEnabled();
  const code = await sheet.getByRole('textbox', { name: 'Embed code' }).inputValue();
  const src = /src="([^"]+)"/.exec(code)?.[1]?.replaceAll('&amp;', '&');
  expect(src).toBeDefined();
  const shared = new URL(await shareLink.inputValue());
  const embed = new URL(src!);
  expect(embed.pathname).toBe('/embed.html');
  expect(embed.hash).toBe(shared.hash);
  expect(code).toContain('referrerpolicy="no-referrer"');
  await page.goto(src!);
  await expect(page.locator('#embed-content')).toContainText('Embedded');
});

async function setText(page: Page, title: string, text: string): Promise<void> {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await page.locator('#draft-title').fill(title);
  await field.evaluate((el, value) => {
    const area = el as HTMLTextAreaElement;
    area.value = value;
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}

test('a leading Markdown heading replaces the iframe heading (#468)', async ({ page }) => {
  await page.goto(await link(markdown('# Published')));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Published']);
  await expect(page.locator('#embed-title')).toBeHidden();
});

// A supported ActiveMD text input can still be labelled "Password"; the app-owned attribution
// must stay above it, in view, whatever heading the author supplies (#677, follow-up from #675).
test('embedded attribution stays above an author text input labelled Password', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 450 });
  await page.goto(await link({
    ...markdown('# Sign in to Example Bank\n\n```calc\ninput pw = ""\n```\n\n:edit[Password]{input=pw}'),
    title: 'Sign in to Example Bank', heading: false,
  }));
  const attribution = page.getByRole('complementary', { name: 'About this embedded document' });
  const field = page.getByRole('textbox', { name: 'Password' });
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(page.locator('#embed-content input[type=password], #embed-content form')).toHaveCount(0);
  await expect(attribution).toBeVisible();
  await expect(attribution).toBeInViewport();
  await expect(attribution).toContainText('Embedded document · TypeBridge');
  await expect(attribution).toContainText('Content is provided by the document’s author.');
  await expect(attribution).toContainText('Do not enter passwords or payment details');
  const [notice, input] = await Promise.all([attribution.boundingBox(), field.boundingBox()]);
  expect(notice!.y + notice!.height).toBeLessThanOrEqual(input!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Unsupported formats and broken links keep it too.
  for (const url of [await link({ ...markdown('x'), format: 'future-format' }), '/embed.html#doc=9.abc']) {
    await page.goto(url);
    await expect(attribution).toBeVisible();
  }
});

// Only the first-visit welcome's own example leaves the attribution out; any other same-origin
// page that frames embed.html, such as the editor, keeps it (#755, follow-up from #747).
test('a same-origin parent other than the welcome example keeps the embedded attribution', async ({ page }) => {
  const src = await link(markdown('Framed by another TypeBridge page.'));
  await page.route('**/frame-parent.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Parent</title>
    <iframe id="plain" src="${src}" title="Plain"></iframe>
    <iframe id="lookalike" class="welcome-example" src="${src}" title="Look-alike"></iframe>
    <dialog id="welcome-dialog" open><iframe id="welcome" class="welcome-example" src="${src}" title="Welcome"></iframe></dialog>` }));
  await page.goto('/frame-parent.html');
  for (const id of ['plain', 'lookalike', 'welcome']) {
    await expect(page.frameLocator('#' + id).locator('#embed-content')).toContainText('Framed by another TypeBridge page.');
  }
  await expect(page.frameLocator('#plain').getByRole('complementary', { name: 'About this embedded document' })).toBeVisible();
  await expect(page.frameLocator('#lookalike').getByRole('complementary', { name: 'About this embedded document' })).toBeVisible();
  await expect(page.frameLocator('#welcome').locator('#embed-provenance')).toBeHidden();
});

// The title and the sentence are separate for assistive technology, not "…TypeBridge Content…" (#755).
test('the embedded attribution title and its sentence are separate in the accessibility tree', async ({ page }) => {
  await page.goto(await link(markdown('Text.')));
  const attribution = page.getByRole('complementary', { name: 'About this embedded document' });
  await expect(attribution).toMatchAriaSnapshot(`
    - complementary "About this embedded document":
      - strong: Embedded document · TypeBridge
      - paragraph: Content is provided by the document’s author. Do not enter passwords or payment details in shared documents.
  `);
});
