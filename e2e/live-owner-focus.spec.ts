import { build } from 'vite';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { addFixtureScript } from './csp-fixture';

// The Live Share owner controls disable the pressed button while its action runs, and browsers differ in when and
// how a disabled button loses the focus (#806). Live Share is off in this build, so the real controls are bundled
// here and get an account that only answers; live-share.acceptance.ts covers them with the real Worker.
let script: string | undefined;
const controlsScript = async (): Promise<string> => {
  if (script) return script;
  const built = await build({ configFile: false, build: { write: false,
    lib: { entry: resolve('src/ui/live-owner-controls.ts'), name: 'LiveOwnerControls', formats: ['iife'] },
    rolldownOptions: { output: { codeSplitting: false } },
  } });
  const chunk = (Array.isArray(built) ? built : [built]).flatMap(item => 'output' in item ? item.output : []).find(item => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('No owner controls fixture');
  return script = chunk.code;
};

type Server = { held: boolean; fails: boolean; release: () => void };
const server = (page: Page, change: Partial<Omit<Server, 'release'>>) => page.evaluate(
  changes => { Object.assign((window as unknown as { server: Server }).server, changes); }, change);
const release = (page: Page) => page.evaluate(() => { (window as unknown as { server: Server }).server.release(); });
const controls = (page: Page) => page.getByRole('region', { name: 'Owner Live Share' });
const button = (page: Page, name: string) => controls(page).getByRole('button', { name, exact: true });
const press = async (page: Page, name: string): Promise<void> => {
  await button(page, name).focus();
  await page.keyboard.press('Enter');
};

/** The controls of a shared copy with an Edit link, opened from a button of the page. */
async function openControls(page: Page): Promise<void> {
  await page.goto('/read.html');
  await addFixtureScript(page, await controlsScript());
  await page.evaluate(() => {
    const { mountLiveOwnerControls } = (window as unknown as { LiveOwnerControls: typeof import('../src/ui/live-owner-controls') }).LiveOwnerControls;
    const id = 'a'.repeat(32), identity = { id, generation: '1'.repeat(32), revision: 2, commitId: '2'.repeat(32), epoch: 1 };
    const head = { ...identity, originalId: 'original', role: 'edit' as const, grantPresent: true, expiresAt: 1 };
    let answer = (): void => undefined;
    const server = { held: false, fails: false, release: () => answer() };
    const reply = async (value: object): Promise<object> => {
      if (server.held) await new Promise<void>(resolve => { answer = resolve; });
      if (server.fails) throw new Error('fixture');
      return value;
    };
    const unlocked = { keyId: 'key' };
    const account = { unlocked, use: () => unlocked, onChange: () => () => undefined, client: {
      liveOwnerHead: () => reply(head),
      liveOwnerRevoke: () => reply({ ...head, role: null, grantPresent: false, expiresAt: null }),
      liveOwnerCopies: () => reply({ originalId: 'original', copies: [], next: null }),
    } };
    const opener = document.createElement('button');
    opener.textContent = 'Manage Live Share';
    const container = document.createElement('div');
    document.body.append(opener, container);
    mountLiveOwnerControls({
      document, container, account: account as unknown as Parameters<typeof mountLiveOwnerControls>[0]['account'],
      originalId: 'original', expectedKeyId: 'key', returnFocus: opener, initialIdentity: identity,
      initialCopies: { copies: [{ ...head, updatedAt: 0, continuedFrom: null, continuedTo: null }], next: id },
      origin: location.origin, enabled: () => true, signal: new AbortController().signal, recover: async () => true,
    });
    Object.assign(window, { server });
  });
}

test('an action that is done, cancelled or failed gives the focus back to its button (#806)', async ({ page }) => {
  await openControls(page);
  const revoke = button(page, 'Revoke access for everyone');
  const question = page.getByRole('dialog', { name: 'Revoke all access?' });
  await press(page, 'Revoke access for everyone');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(revoke).toBeFocused();

  // Held long enough for every browser to take the focus from the disabled button.
  await server(page, { held: true });
  await page.keyboard.press('Enter');
  await expect(revoke).toBeDisabled();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await server(page, { held: false });
  await release(page);
  await question.getByRole('button', { name: 'Revoke access', exact: true }).click();
  await expect(controls(page).getByRole('status')).toContainText('Link revoked for everyone.');
  await expect(revoke).toBeFocused();

  await server(page, { fails: true });
  await press(page, 'Check shared state');
  await expect(controls(page).getByRole('status')).toContainText('Could not confirm this owner action.');
  await expect(button(page, 'Check shared state')).toBeFocused();
});

test('an action that leaves its button unusable gives the focus to the nearest one that can be used (#806)', async ({ page }) => {
  await openControls(page);
  await press(page, 'Next page');
  await expect(controls(page)).toContainText('No working copies on this page.');
  await expect(button(page, 'Next page')).toBeDisabled();
  await expect(button(page, 'Refresh / first page')).toBeFocused();
});

test('the focus stays where the person moved it while the action ran (#806)', async ({ page }) => {
  await openControls(page);
  await server(page, { held: true });
  await press(page, 'Next page');
  await expect(button(page, 'Next page')).toBeDisabled();
  await button(page, 'Close owner controls').focus();
  await release(page);
  await expect(button(page, 'Refresh / first page')).toBeEnabled();
  await expect(button(page, 'Close owner controls')).toBeFocused();

  // Closed during an action: its late end changes nothing.
  await press(page, 'Refresh / first page');
  await expect(button(page, 'Refresh / first page')).toBeDisabled();
  await press(page, 'Close owner controls');
  const opener = page.getByRole('button', { name: 'Manage Live Share' });
  await expect(opener).toBeFocused();
  await release(page);
  await page.evaluate(() => new Promise(done => setTimeout(done)));
  await expect(opener).toBeFocused();
  await expect(controls(page)).toHaveCount(0);
});
