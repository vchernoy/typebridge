import { sealLiveDocument } from '../account/keys';
import { liveTestLocation } from '../account/live-share-test-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_API, TEST_ORIGIN, testToken } from '../../server/src/test-account-server';
import { LiveShareStore } from '../../server/src/live-share-store';
import { Account } from '../account/account';
import type { SignInProvider } from '../account/sign-in';
import { newLiveId, consumeLiveLink } from '../account/live-share-link';
import { createRecipientLiveStore } from '../account/live-share-transport';
import { createOwnedLiveShare } from '../account/live-share-owner';
import { listOwnedLiveCopies } from '../account/live-share-discovery';
import { readConfirmedOriginal } from '../account/live-share-document';
import { saveDocument, openStoredDocument } from '../account/session';
import type { ConfirmChoiceOptions } from './confirm-dialog';
import { createLiveOwnerPickerAction, mountLiveOwnerControls } from './live-owner-controls';
import { setupAccountDocuments } from './account-documents';
import { accountDocuments } from '../account/documents';

const NOW = 1_700_000_000_000;
const initial = { title: 'Original', text: 'original text <script>not HTML</script>', format: 'markdown' } as const;
const edited = { title: 'Shared edit', text: 'guest changed this', format: 'markdown' } as const;
const signal = () => new AbortController().signal;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

class ElementNode extends EventTarget {
  children: ElementNode[] = [];
  parent?: ElementNode;
  attributes = new Map<string, string>();
  disabled = false; hidden = false; checked = false;
  id = ''; className = ''; type = ''; value = ''; scrollTop = 0;
  private text = '';
  constructor(readonly tagName: string) { super(); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(text: string) { this.text = text; this.replaceChildren(); }
  get isConnected(): boolean { return this.tagName === 'body' || this.parent?.isConnected === true; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  append(...nodes: ElementNode[]) { for (const node of nodes) { node.remove(); this.children.push(node); node.parent = this; } }
  replaceChildren(...nodes: ElementNode[]) { for (const child of this.children) child.parent = undefined; this.children = []; this.append(...nodes); }
  after(node: ElementNode) { const parent = this.parent; if (!parent) return; node.remove(); parent.children.splice(parent.children.indexOf(this) + 1, 0, node); node.parent = parent; }
  remove() { if (this.parent) { const p = this.parent; this.parent = undefined; p.children = p.children.filter(child => child !== this); } }
  all(): ElementNode[] { return [this, ...this.children.flatMap(child => child.all())]; }
  querySelector(selector: string): ElementNode | undefined { return this.all().find(node => selector.startsWith('#') ? node.id === selector.slice(1) : node.tagName === selector); }
  focus() {}
  showModal() {}
  close() { this.dispatchEvent(new Event('close')); }
  click() { if (!this.disabled && this.isConnected) this.dispatchEvent(new Event('click')); }
}

function fakeDocument() {
  const body = new ElementNode('body');
  const document = { body, querySelector: (selector: string) => body.querySelector(selector), createElement: (tag: string) => new ElementNode(tag), createTextNode: (text: string) => { const node = new ElementNode('#text'); node.textContent = text; return node; } };
  vi.stubGlobal('document', document);
  const container = new ElementNode('div'); body.append(container);
  return { document: document as unknown as Document, body, container, button: (label: string) => {
    const button = container.all().find(node => node.tagName === 'button' && node.textContent === label);
    if (!button) throw new Error('Missing control: ' + label);
    return button;
  }, status: () => container.all().find(node => node.attributes.get('role') === 'status')?.textContent ?? '' };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function fixture() {
  const server = accountTestServer({ now: () => Date.now() });
  server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId, TEST_LIVE_INCARNATION);
  let token: string | null = null;
  let tokenWait: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
  let holdReply: { matches: (req: Request) => boolean; entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
  let loseCreate = false, loseSaveBack = false, loseRevoke = false;
  const requests: Request[] = [];
  const signIn: SignInProvider = {
    signIn: async () => { token = await testToken('user_a', NOW, { seconds: 20_000 }); return true; },
    signOut: async () => { token = null; },
    signedIn: () => token !== null, token: async () => {
      const wait = tokenWait;
      if (wait) { tokenWait = undefined; wait.entered.resolve(); await wait.release.promise; }
      return token;
    },
  };
  const account = new Account(signIn, TEST_API, async (url, init) => {
    const req = new Request(url, init); requests.push(req.clone());
    const response = await server.fetch(url, init);
    const reply = holdReply;
    if (reply?.matches(req)) { holdReply = undefined; reply.entered.resolve(); await reply.release.promise; }
    if (loseCreate && req.method === 'POST' && /\/live\/[a-f0-9]{32}$/.test(new URL(req.url).pathname)) {
      loseCreate = false; expect(response.status).toBe(201); return new Response('{}', { status: 201 });
    }
    if (loseRevoke && req.method === 'POST' && req.url.endsWith('/revoke')) {
      loseRevoke = false; expect(response.status).toBe(200); return new Response('{}', { status: 200 });
    }
    if (loseSaveBack && req.method === 'PUT' && req.url.includes('/account/docs/')) {
      loseSaveBack = false; expect(response.status).toBe(200); return new Response('{}', { status: 200 });
    }
    return response;
  });
  await account.signInAndLoad();
  const setup = await account.startSetUp(); await account.finishSetUp(setup);
  const originalId = newLiveId();
  await saveDocument(account.client, account.unlocked!, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
  const dom = fakeDocument(), life = new AbortController(), clipboard: string[] = [], recovered: { title: string; text: string; format: string }[] = [];
  const confirm = vi.fn(async (_options: ConfirmChoiceOptions) => { void _options; return true; });
  const openOwner = vi.fn(async () => true);
  const mount = (extra: Partial<Parameters<typeof mountLiveOwnerControls>[0]> = {}) => mountLiveOwnerControls({
    document: dom.document, container: dom.container as unknown as Element, account, originalId, expectedKeyId: account.unlocked!.keyId, origin: TEST_ORIGIN,
    enabled: () => true, signal: life.signal, confirm, clipboard: async href => { clipboard.push(href); },
    recover: async content => { recovered.push(content); return true; }, openOwner, ...extra,
  });
  const mutationCount = () => requests.filter(r => r.method !== 'GET').length;
  const original = () => openStoredDocument(account.client, account.unlocked!, originalId);
  const guest = async (href: string) => {
    const { location, history } = liveTestLocation(href, undefined);
    const route = consumeLiveLink(location, history);
    if (route.kind !== 'live') throw new Error('Expected valid live link');
    return createRecipientLiveStore(TEST_ORIGIN, route.capability, server.fetch);
  };
  const click = async (label: string, expected: string) => {
    dom.button(label).click();
    await vi.waitFor(() => expect(dom.status()).toContain(expected));
  };
  const armToken = () => { const wait = { entered: deferred<void>(), release: deferred<void>() }; tokenWait = wait; return wait; };
  const armReply = (matches: (req: Request) => boolean) => { const wait = { entered: deferred<void>(), release: deferred<void>(), matches }; holdReply = wait; return wait; };
  return { account, recoveryCode: setup.recoveryCode, server, originalId, original, dom, mount, life, clipboard, recovered, requests, mutationCount, armToken, armReply,
    guest, click, confirm, openOwner, unknownCreate: () => { loseCreate = true; }, unknownSaveBack: () => { loseSaveBack = true; }, unknownRevoke: () => { loseRevoke = true; } };
}

describe('disabled owner UI controls with actual Account and Worker/D1/R2', () => {
  it('guides a new or selected Edit copy to the independent owner window without granting extra access', async () => {
    const f = await fixture();
    const mounted = f.mount()!;
    const windows = () => f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Open the shared working copy')!;
    const editButton = () => f.dom.button('Open owner Edit window');
    expect(windows().hidden).toBe(true);
    expect(editButton().disabled).toBe(true);
    f.dom.container.querySelector('select')!.value = 'edit';
    expect(editButton().className).toBe(''); // proposed permission is not a created link
    await f.click('Create link', 'To edit with guests, open the owner Edit window below.');
    expect(windows().hidden).toBe(false);
    expect(windows().textContent).toContain('Next: edit the shared working copy');
    expect(windows().textContent).toContain('not the private original editor');
    expect(windows().textContent).toContain('explicit Save Back');
    expect(windows().textContent).toContain('may ask you to sign in again and requires its own unlock');
    expect(editButton().className).toBe('live-owner-primary');
    expect(windows().parent!.children.indexOf(windows())).toBeLessThan(windows().parent!.children.indexOf(f.dom.button('Check shared state')));
    expect(f.openOwner).not.toHaveBeenCalled(); // never open automatically
    expect(f.clipboard).toHaveLength(0); // never expose a link automatically
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });

    // On reopening discovery, the selected copy's listed role, not the
    // default link-permission dropdown (View), determines the recommendation.
    mounted.detach();
    const copies = await listOwnedLiveCopies(f.account, f.originalId);
    f.mount({ initialCopies: copies });
    expect(f.dom.container.querySelector('select')!.value).toBe('view');
    expect(editButton().className).toBe('live-owner-primary');
    const selector = f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Working copy')!;
    const reselect = () => {
      selector.value = ''; selector.dispatchEvent(new Event('change'));
      expect(windows().hidden).toBe(true);
      selector.value = copies.copies[0]!.id; selector.dispatchEvent(new Event('change'));
      expect(windows().hidden).toBe(false);
    };
    reselect();
    expect(windows().textContent).toContain('Next: edit the shared working copy');
    expect(f.dom.status()).toContain('To edit with guests');
    expect(f.dom.button('Copy link').disabled).toBe(true); // discovery doesn't recreate the capability
    await f.click('Open owner Edit window', 'Owner Edit window opened');
    expect(f.openOwner).toHaveBeenCalledWith(expect.objectContaining({ id: copies.copies[0]!.id }), 'edit', expect.any(AbortSignal));

    await f.click('Reissue / change permission', 'View link created');
    expect(editButton().className).toBe('');
    expect(windows().textContent).not.toContain('Next: edit the shared working copy');
    expect(windows().textContent).toContain('Guests with a View link can follow edits, but cannot edit.');
    reselect(); // the listing still says Edit; the acknowledged reissue says View
    expect(editButton().className).toBe('');
    expect(windows().textContent).toContain('Guests with a View link can follow edits, but cannot edit.');
    expect(f.dom.status()).not.toContain('To edit with guests');
    expect(f.dom.button('Copy link').disabled).toBe(true);
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Reissue / change permission', 'Edit link created');
    expect(editButton().className).toBe('live-owner-primary');
    await f.click('Revoke access for everyone', 'Link revoked for everyone');
    expect(editButton().className).toBe('');
    expect(windows().textContent).toContain('An active link is required');
    reselect();
    expect(editButton().className).toBe('');
    expect(windows().textContent).toContain('An active link is required');
    expect(f.dom.status()).not.toContain('To edit with guests');
    expect(f.dom.button('Copy link').disabled).toBe(true);
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });

    await f.click('Reissue / change permission', 'Edit link created');
    expect(editButton().className).toBe('live-owner-primary');
    await f.account.client.delete(f.originalId, 1, f.account.unlocked!.keyId);
    await f.click('Check shared state', 'Original deleted: links permanently revoked.');
    expect(editButton().className).toBe('');
    expect(editButton().disabled).toBe(true);
    expect(f.dom.button('Open owner View window').disabled).toBe(true);
    expect(windows().textContent).toContain('this working copy is archived. Recover a separate local copy instead.');
    reselect(); // stale list still says the original is present and the grant is Edit
    expect(editButton().className).toBe('');
    expect(editButton().disabled).toBe(true);
    expect(f.dom.button('Open owner View window').disabled).toBe(true);
    expect(windows().textContent).toContain('this working copy is archived');
    expect(f.dom.status()).not.toContain('To edit with guests');
    await f.click('Refresh / first page', 'Select a working copy');
    expect(editButton().disabled).toBe(true); // newly fetched listing knows it was archived
    expect(windows().textContent).toContain('this working copy is archived');
    f.life.abort();
  });

  it.each(['revoke', 'reissue'] as const)('does not restore Edit guidance from a stale listing after uncertain %s', async action => {
    const f = await fixture(), mounted = f.mount()!;
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created');
    mounted.detach();
    const copies = await listOwnedLiveCopies(f.account, f.originalId);
    f.mount({ initialCopies: copies });
    const editButton = f.dom.button('Open owner Edit window');
    expect(editButton.className).toBe('live-owner-primary');
    f.unknownRevoke();
    await f.click(action === 'revoke' ? 'Revoke access for everyone' : 'Reissue / change permission',
      action === 'revoke' ? 'could not be confirmed' : 'Could not confirm revocation');
    expect(editButton.className).toBe('');
    const selector = f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Working copy')!;
    selector.value = ''; selector.dispatchEvent(new Event('change'));
    selector.value = copies.copies[0]!.id; selector.dispatchEvent(new Event('change'));
    const windows = f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Open the shared working copy')!;
    expect(editButton.className).toBe('');
    expect(windows.textContent).toContain('An active link is required');
    expect(f.dom.status()).not.toContain('To edit with guests');
    expect(f.dom.button('Copy link').disabled).toBe(true);
    await f.click('Check shared state', 'No active link');
    expect(editButton.className).toBe('');
    f.life.abort();
  });

  it('creates a View link, copies only via explicit clipboard, rotates to Edit, shares edits, uses ordinary history comparison and explicit Save Back, revokes all', async () => {
    const f = await fixture();
    expect(f.mount()).toBeDefined();
    expect(f.clipboard).toHaveLength(0);
    await f.click('Create link', 'View link created');
    expect(f.clipboard).toHaveLength(0);
    await f.click('Copy View link', 'Link copied');
    const first = f.clipboard[0]!;
    expect(f.dom.body.textContent).not.toContain(first);
    const viewer = await f.guest(first);
    const shown = await viewer.read(signal());
    expect(shown).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view', content: initial } });
    if (shown.kind !== 'snapshot') throw new Error('Fixture View failed');
    expect(await viewer.commit(shown.snapshot.identity, edited, signal())).toEqual({ kind: 'denied' });

    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Reissue / change permission', 'Edit link created');
    expect(await viewer.read(signal())).toEqual({ kind: 'denied' });
    await f.click('Copy Edit link', 'Link copied');
    const second = f.clipboard[1]!;
    const firstSecrets = new URL(first).hash.split('.').slice(-2), secondSecrets = new URL(second).hash.split('.').slice(-2);
    expect(firstSecrets[0]).not.toBe(secondSecrets[0]); expect(firstSecrets[1]).not.toBe(secondSecrets[1]);
    for (const secret of [...firstSecrets, ...secondSecrets]) {
      expect(f.dom.body.textContent).not.toContain(secret);
      expect(f.dom.body.all().some(node => node.value.includes(secret) || [...node.attributes.values()].some(value => value.includes(secret)))).toBe(false);
      expect(f.requests.map(r => r.url).join(' ')).not.toContain(secret);
    }
    const guest = await f.guest(second), current = await guest.read(signal());
    expect(current).toMatchObject({ kind: 'snapshot', snapshot: { role: 'edit', content: initial } });
    if (current.kind !== 'snapshot') throw new Error('Fixture Edit failed');
    const saved = await guest.commit(current.snapshot.identity, edited, signal());
    expect(saved).toMatchObject({ kind: 'saved', identity: { revision: 3 } });
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });

    // Actual common ordinary History dialog (synthetic DOM); older encrypted
    // revision is read exactly and exposed as a text-only diff, not HTML.
    f.dom.button('Shared history…').click();
    await vi.waitFor(() => expect(f.dom.body.querySelector('#history-open')?.disabled).toBe(false));
    const dialog = f.dom.body.querySelector('#history-dialog')!;
    expect(dialog.textContent).toContain('Shared revision 2');
    expect(dialog.querySelector('#history-delete')).toBeUndefined();
    expect(dialog.all().some(node => node.tagName === 'script')).toBe(false);
    expect(dialog.all().some(node => node.tagName === 'del' || node.tagName === 'ins')).toBe(true);
    dialog.querySelector('#history-open')!.click();
    await vi.waitFor(() => expect(f.recovered).toHaveLength(1));
    expect(f.recovered[0]).toMatchObject({ text: initial.text, format: initial.format });
    expect(await f.original()).toMatchObject({ revision: 1 });

    await f.click('Save Back to original…', 'Original saved as revision 2');
    expect(await f.original()).toMatchObject({ revision: 2, title: edited.title, content: { text: edited.text } });
    const confirmation = f.confirm.mock.calls.find(([options]) => options.confirmLabel === 'Save Back')?.[0];
    expect((confirmation?.message as unknown as ElementNode).textContent).toContain('revision 1');
    expect((confirmation?.message as unknown as ElementNode).textContent).toContain('revision 3');
    await f.click('Open owner View window', 'Owner View window opened');
    expect(f.openOwner).toHaveBeenCalledWith(expect.objectContaining({ revision: 3 }), 'view', expect.any(AbortSignal));

    await f.click('Revoke access for everyone', 'Link revoked for everyone');
    expect(await guest.read(signal())).toEqual({ kind: 'denied' });
    expect(f.dom.button('Copy link').disabled).toBe(true);
    expect(await f.original()).toMatchObject({ revision: 2 });
    f.life.abort();
    expect(f.dom.container.children).toHaveLength(0);
  });

  it('existing account document picker opt-in passes exact selected account key/id; close/reopen discovers identity, not capability', async () => {
    const f = await fixture();
    const ownApiRecords = new Map<string, string>();
    const api = accountDocuments(f.account, {
      getItem: key => ownApiRecords.get(key) ?? null,
      setItem: (key, value) => { ownApiRecords.set(key, value); },
    });
    const picker = createLiveOwnerPickerAction({ document: f.dom.document, container: f.dom.container as unknown as Element,
      account: f.account, signal: f.life.signal, origin: TEST_ORIGIN, enabled: () => true, confirm: f.confirm,
      clipboard: async href => { f.clipboard.push(href); }, recover: async () => false });
    const firstSlot = new ElementNode('section'), secondSlot = new ElementNode('div');
    const opener = new ElementNode('button'); f.dom.container.append(firstSlot, secondSlot, opener);
    const setup = { api: () => api, current: () => undefined, createDocument: async () => undefined,
      openAccountSettings: vi.fn(), announce: vi.fn(), returnFocus: () => opener as unknown as HTMLElement };
    // Default existing account picker does not install new controls.
    setupAccountDocuments(setup, { document: firstSlot as unknown as Element, shared: secondSlot as unknown as Element });
    f.dom.button('Open from account…').click();
    await vi.waitFor(() => expect(f.dom.body.querySelector('#account-open-dialog')).toBeDefined());
    expect(f.dom.body.querySelector('#account-open-dialog')!.all().some(node => node.textContent === 'Live Share…')).toBe(false);
    f.dom.body.querySelector('#account-open-cancel')!.click();
    await vi.waitFor(() => expect(f.dom.button('Open from account…').disabled).toBe(false));
    firstSlot.replaceChildren(); f.dom.button('Open from account…').remove();

    setupAccountDocuments({ ...setup, liveShare: picker }, { document: firstSlot as unknown as Element, shared: secondSlot as unknown as Element });
    const choose = async () => {
      f.dom.button('Open from account…').click();
      await vi.waitFor(() => expect(f.dom.body.querySelector('#account-open-dialog')).toBeDefined());
      const manage = f.dom.body.querySelector('#account-open-dialog')!.all().find(node => node.tagName === 'button' && node.textContent === 'Live Share…');
      expect(manage).toBeDefined(); manage!.click();
      await vi.waitFor(() => expect(f.dom.button('Create link')).toBeDefined());
    };
    await choose();
    await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const first = f.clipboard[0]!;
    f.dom.button('Close owner controls').click();
    await choose();
    expect(f.dom.button('Create link').disabled).toBe(true);
    expect(f.dom.button('Copy link').disabled).toBe(true);
    await f.click('Check shared state', 'Shared revision 1');
    expect(f.dom.status()).toContain('Reissue to get a new copyable link');
    expect(f.clipboard).toEqual([first]);
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(1);
    f.account.lock();
    expect(f.dom.container.all().some(node => node.textContent === 'Create link')).toBe(false);
    f.life.abort();
  });

  it.each(['revoke', 'reissue'] as const)('owner %s confirmation is not starved by guest content writes; preserves latest working copy', async action => {
    const f = await fixture(); f.mount();
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const guest = await f.guest(f.clipboard[0]!);
    const first = await guest.read(signal()); if (first.kind !== 'snapshot') throw new Error('Fixture read failed');
    const entered = deferred<ConfirmChoiceOptions>(), approve = deferred<boolean>();
    f.confirm.mockImplementationOnce(options => { entered.resolve(options); return approve.promise; });
    const countContents = () => f.requests.filter(r => r.url.includes('/content?') && r.method === 'GET').length;
    const before = countContents();
    f.dom.button(action === 'revoke' ? 'Revoke access for everyone' : 'Reissue / change permission').click();
    const confirmation = await entered.promise;
    expect(String(confirmation.message)).toContain('epoch 1');
    expect(countContents()).toBe(before); // no exact content fetch to authorize revoke
    let head = first.snapshot.identity;
    let latest: { title: string; text: string; format: 'markdown' } = edited;
    for (let i = 0; i < 4; i++) {
      latest = { ...edited, text: 'accepted in confirmation ' + i };
      const saved = await guest.commit(head, latest, signal());
      if (saved.kind !== 'saved') throw new Error('Guest write failed');
      head = saved.identity;
    }
    approve.resolve(true);
    await vi.waitFor(() => expect(f.dom.status()).toContain(action === 'revoke' ? 'Link revoked for everyone' : 'Edit link created'));
    expect(await guest.read(signal())).toEqual({ kind: 'denied' });
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });
    if (action === 'reissue') {
      await f.click('Copy Edit link', 'Link copied');
      expect(await (await f.guest(f.clipboard[1]!)).read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { content: latest, identity: { revision: head.revision + 1, epoch: 2 } } });
    } else expect(f.server.d1.db.prepare('SELECT revision, role FROM live_share_docs').get()).toMatchObject({ revision: head.revision, role: null });
    f.life.abort();
  });

  it('reserves child synchronously before owner inspect; hands off only nonsecret selected descriptor, or cancels on lock', async () => {
    const f = await fixture();
    const handoff = vi.fn(async () => true), cancel = vi.fn();
    const prepare = vi.fn(() => ({ handoff, cancel }));
    f.mount({ prepareOwnerWindow: prepare });
    await f.click('Create link', 'View link created');
    const blocked = f.armToken();
    f.dom.button('Open owner View window').click();
    expect(prepare).toHaveBeenCalledOnce(); expect(handoff).not.toHaveBeenCalled();
    await blocked.entered.promise;
    blocked.release.resolve();
    await vi.waitFor(() => expect(f.dom.status()).toContain('not open yet'));
    expect(handoff).toHaveBeenCalledWith({ identity: expect.objectContaining({ revision: 1, epoch: 1 }), originalId: f.originalId, keyId: f.account.unlocked!.keyId, mode: 'view' });
    expect(f.clipboard).toEqual([]); expect(cancel).not.toHaveBeenCalled();
    const second = f.armToken();
    f.dom.button('Open owner Edit window').click(); expect(prepare).toHaveBeenCalledTimes(2);
    await second.entered.promise; f.account.lock(); second.release.resolve();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(handoff).toHaveBeenCalledOnce(); f.life.abort();
  });

  it('creating separate copies of the same original never claims previous links were revoked; both remain active', async () => {
    const f = await fixture();
    const firstPanel = f.mount()!;
    expect(f.dom.container.textContent).toContain('other previously created links may remain active');
    await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const old = await f.guest(f.clipboard[0]!);
    firstPanel.detach();
    f.mount(); await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const next = await f.guest(f.clipboard[1]!);
    expect(await old.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view', content: initial } });
    expect(await next.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view', content: initial } });
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(2);
    const creation = f.confirm.mock.calls.filter(([options]) => options.confirmLabel === 'Create link');
    expect(creation).toHaveLength(2);
    expect(creation[1]?.[0].message).toContain('Other working copies and their links remain unchanged');
    f.life.abort();
  });

  it.each(['create', 'revoke', 'reissue', 'save-back'] as const)('feature disable during actual %s token acquisition prevents mutation dispatch', async action => {
    const f = await fixture();
    let enabled = true;
    f.mount({ enabled: () => enabled });
    if (action !== 'create') {
      f.dom.container.querySelector('select')!.value = 'edit';
      await f.click('Create link', 'Edit link created');
    }
    if (action === 'save-back') {
      await f.click('Copy Edit link', 'Link copied');
      const guest = await f.guest(f.clipboard[0]!);
      const head = await guest.read(signal()); if (head.kind !== 'snapshot') throw new Error('Fixture read failed');
      expect(await guest.commit(head.snapshot.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    }
    const before = f.mutationCount();
    let wait!: ReturnType<typeof f.armToken>;
    const armed = deferred<void>();
    let operation!: Promise<unknown>;
    if (action === 'save-back') {
      const actual = f.account.client.put.bind(f.account.client);
      vi.spyOn(f.account.client, 'put').mockImplementationOnce((...args) => {
        wait = f.armToken(); operation = actual(...args); armed.resolve(); return operation as ReturnType<typeof actual>;
      });
    } else {
      const method = action === 'create' ? 'liveOwnerCreate' : action === 'revoke' ? 'liveOwnerRevoke' : 'liveOwnerReissue';
      const dispatch = f.account.client[method].bind(f.account.client);
      vi.spyOn(f.account.client, method).mockImplementationOnce((...args) => {
        wait = f.armToken(); operation = dispatch(...args); armed.resolve(); return operation;
      });
    }
    const label = action === 'create' ? 'Create link' : action === 'revoke' ? 'Revoke access for everyone' : action === 'reissue' ? 'Reissue / change permission' : 'Save Back to original…';
    f.dom.button(label).click(); await armed.promise; await wait.entered.promise;
    // Reissue explicitly revoked its active predecessor before starting this
    // second request. No new grant may dispatch after the feature is disabled.
    const expected = before + (action === 'reissue' ? 1 : 0);
    expect(f.mutationCount()).toBe(expected);
    const rejection = expect(operation).rejects.toMatchObject({ code: 'locked_before_dispatch' });
    enabled = false; wait.release.resolve(); await rejection;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.mutationCount()).toBe(expected);
    expect(f.account.unlocked).not.toBeNull(); // feature toggle, not account lock
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });
    const head = f.server.d1.db.prepare('SELECT revision, epoch, role FROM live_share_docs').get();
    if (action === 'create') expect(head).toBeUndefined();
    else if (action === 'reissue') expect(head).toMatchObject({ revision: 1, epoch: 1, role: null });
    else if (action === 'save-back') expect(head).toMatchObject({ revision: 2, epoch: 1, role: 'edit' });
    else expect(head).toMatchObject({ revision: 1, epoch: 1, role: 'edit' });
    f.life.abort(); vi.restoreAllMocks();
  });

  it('feature disable after actual Worker create acceptance does not claim rollback or expose the unconfirmed link', async () => {
    const f = await fixture(); let enabled = true; f.mount({ enabled: () => enabled });
    const hold = f.armReply(req => req.method === 'POST' && /\/live\/[a-f0-9]{32}$/.test(new URL(req.url).pathname));
    const before = f.mutationCount();
    f.dom.button('Create link').click(); await hold.entered.promise;
    expect(f.mutationCount()).toBe(before + 1);
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(1);
    enabled = false; hold.release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(1);
    expect(f.clipboard).toEqual([]);
    expect(f.dom.status()).not.toContain('link created');
    f.life.abort();
  });

  it('actual Worker accepted create with malformed reply retains identity only and recovers by owner reissue', async () => {
    const f = await fixture(); f.unknownCreate(); f.mount();
    await f.click('Create link', 'could not be confirmed');
    expect(f.clipboard).toEqual([]);
    expect(f.dom.button('Create link').disabled).toBe(true);
    expect(f.dom.button('Copy link').disabled).toBe(true);
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(1);
    await f.click('Check shared state', 'Shared revision 1');
    await f.click('Reissue / change permission', 'View link created');
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(1);
    await f.click('Copy View link', 'Link copied');
    expect(f.clipboard).toHaveLength(1);
    expect(await (await f.guest(f.clipboard[0]!)).read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { identity: { epoch: 2, revision: 2 } } });
    f.life.abort();
  });

  it('lock during explicit confirmation dismisses owner surface and prohibits mutation after stale consent', async () => {
    const f = await fixture();
    let approve!: (accepted: boolean) => void, shown!: () => void;
    const entered = new Promise<void>(resolve => { shown = resolve; });
    const confirm = vi.fn((options: ConfirmChoiceOptions) => {
      expect(options.signal?.aborted).toBe(false); shown(); return new Promise<boolean>(resolve => { approve = resolve; });
    });
    f.mount({ confirm });
    const before = f.mutationCount();
    f.dom.button('Create link').click();
    await entered;
    f.account.lock();
    expect(confirm.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(f.dom.container.children).toHaveLength(0);
    approve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.mutationCount()).toBe(before);
    expect(f.clipboard).toEqual([]);
  });

  it('unknown successful Save Back reports ambiguity and reread sees matching original without duplicate write', async () => {
    const f = await fixture(); f.mount();
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const guest = await f.guest(f.clipboard[0]!);
    const head = await guest.read(signal()); if (head.kind !== 'snapshot') throw new Error('Fixture read failed');
    expect(await guest.commit(head.snapshot.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    f.unknownSaveBack();
    await f.click('Save Back to original…', 'acknowledgement unknown');
    expect(await f.original()).toMatchObject({ revision: 2, title: edited.title });
    const before = f.mutationCount();
    await f.click('Save Back to original…', 'Original already matches');
    expect(f.mutationCount()).toBe(before);
    f.life.abort();
  });

  it('uncertain revoke stops the two-step reissue before the new grant and permits explicit owner reconciliation', async () => {
    const f = await fixture(); f.mount();
    await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const previous = await f.guest(f.clipboard[0]!);
    f.unknownRevoke();
    await f.click('Reissue / change permission', 'Could not confirm revocation');
    expect(f.requests.filter(r => r.url.endsWith('/reissue'))).toHaveLength(0);
    expect(f.dom.button('Copy link').disabled).toBe(true);
    expect(await previous.read(signal())).toEqual({ kind: 'denied' });
    await f.click('Check shared state', 'No active link');
    await f.click('Reissue / change permission', 'View link created');
    expect(f.requests.filter(r => r.url.endsWith('/reissue'))).toHaveLength(1);
    f.life.abort();
  });

  it('recovery refuses a selected comparison changed before exact historical reread', async () => {
    const f = await fixture();
    f.mount({ history: async (_shown, versions, read) => {
      const version = await read(versions[0]!.revision);
      if (!version) throw new Error('Fixture missing history');
      return { ...version, text: 'different from displayed server version' };
    } });
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const guest = await f.guest(f.clipboard[0]!); const read = await guest.read(signal());
    if (read.kind !== 'snapshot') throw new Error('Fixture read failed');
    expect(await guest.commit(read.snapshot.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    await f.click('Shared history…', 'Selected history changed');
    expect(f.recovered).toEqual([]);
    f.life.abort();
  });

  it('locking while rendered owner History is open removes decrypted comparison and cannot recover stale selection', async () => {
    const f = await fixture(); f.mount(); f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const guest = await f.guest(f.clipboard[0]!); const read = await guest.read(signal());
    if (read.kind !== 'snapshot') throw new Error('Fixture read failed');
    expect(await guest.commit(read.snapshot.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    f.dom.button('Shared history…').click();
    await vi.waitFor(() => expect(f.dom.body.querySelector('#history-open')?.disabled).toBe(false));
    const open = f.dom.body.querySelector('#history-open')!;
    f.account.lock();
    expect(f.dom.body.querySelector('#history-dialog')).toBeUndefined();
    expect(f.dom.body.textContent).not.toContain(initial.text);
    open.click(); await vi.advanceTimersByTimeAsync(0);
    expect(f.recovered).toEqual([]);
  });

  it('Save Back confirmation cannot overwrite original when another participant commits while it is open', async () => {
    const f = await fixture();
    let approve!: (ok: boolean) => void, openConfirm!: () => void;
    const opened = new Promise<void>(resolve => { openConfirm = resolve; });
    f.mount({ confirm: options => {
      if (options.confirmLabel !== 'Save Back') return Promise.resolve(true);
      openConfirm(); return new Promise<boolean>(resolve => { approve = resolve; });
    } });
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const guest = await f.guest(f.clipboard[0]!); const first = await guest.read(signal());
    if (first.kind !== 'snapshot') throw new Error('Fixture read failed');
    expect(await guest.commit(first.snapshot.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    f.dom.button('Save Back to original…').click(); await opened;
    const current = await guest.read(signal()); if (current.kind !== 'snapshot') throw new Error('Fixture read failed');
    expect(await guest.commit(current.snapshot.identity, { ...edited, text: 'newer edit during confirmation' }, signal())).toMatchObject({ kind: 'saved' });
    approve(true);
    await vi.waitFor(() => expect(f.dom.status()).toContain('Shared copy or original changed'));
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });
    f.life.abort();
  });

  it('wrong same-owner original binding cannot manage another share; disabled panel does not install', async () => {
    const f = await fixture();
    expect(f.mount({ enabled: () => false })).toBeUndefined();
    expect(f.mount({ expectedKeyId: 'wrong-key' })).toBeUndefined();
    expect(f.dom.container.children).toHaveLength(0);
    const differentId = newLiveId();
    await saveDocument(f.account.client, f.account.unlocked!, differentId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
    const other = await createOwnedLiveShare(f.account, await readConfirmedOriginal(f.account, differentId), '/editor.html', 'edit', NOW + 60_000);
    if (other.kind !== 'shared') throw new Error('Fixture failed');
    f.mount({ initialIdentity: other.identity });
    const before = f.mutationCount();
    await f.click('Revoke access for everyone', 'Could not confirm');
    expect(f.mutationCount()).toBe(before);
    expect(await (await f.guest(new URL(other.href, TEST_ORIGIN).href)).read(signal())).toMatchObject({ kind: 'snapshot' });
    f.life.abort();
  });
});


describe('owner discovery on exact original, authenticated pagination and account reload', () => {
  function picker(f: Awaited<ReturnType<typeof fixture>>, enabled = () => true) {
    return createLiveOwnerPickerAction({ document: f.dom.document, container: f.dom.container as unknown as Element,
      account: f.account, signal: f.life.signal, origin: TEST_ORIGIN, enabled, confirm: f.confirm,
      clipboard: async href => { f.clipboard.push(href); }, recover: async () => false });
  }
  const selection = (f: Awaited<ReturnType<typeof fixture>>) => ({ id: f.originalId, keyId: f.account.unlocked!.keyId });
  const focus = (f: Awaited<ReturnType<typeof fixture>>) => f.dom.container as unknown as HTMLElement;
  function choose(f: Awaited<ReturnType<typeof fixture>>, id: string) {
    const select = f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Working copy')!;
    select.value = id; select.dispatchEvent(new Event('change')); return select;
  }

  it('fresh picker after account lock/unlock discovers two independent copies; reissue/revoke only selected one', async () => {
    const f = await fixture();
    const old = picker(f); expect(await old.manage(selection(f), focus(f))).toBe(true);
    await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const first = await f.guest(f.clipboard[0]!);
    choose(f, '');
    await f.click('Create link', 'View link created'); await f.click('Copy View link', 'Link copied');
    const second = await f.guest(f.clipboard[1]!);
    const a = await first.read(signal()), b = await second.read(signal());
    if (a.kind !== 'snapshot' || b.kind !== 'snapshot') throw new Error('Fixture share failed');
    old.detach(); f.account.lock(); await f.account.unlock('recovery-code', f.recoveryCode);
    const fresh = picker(f); expect(await fresh.manage(selection(f), focus(f))).toBe(true);
    expect(f.dom.button('Check shared state').disabled).toBe(true); // multiple copies require explicit choice
    const select = choose(f, a.snapshot.identity.id);
    expect(select.children.map(n => n.value)).toEqual(['', ...[a.snapshot.identity.id, b.snapshot.identity.id].sort()]);
    expect(f.dom.button('Copy link').disabled).toBe(true);
    await f.click('Check shared state', 'Reissue to get a new copyable link');
    await f.click('Reissue / change permission', 'View link created'); await f.click('Copy View link', 'Link copied');
    expect(await first.read(signal())).toEqual({ kind: 'denied' });
    expect(await second.read(signal())).toMatchObject({ kind: 'snapshot' });
    choose(f, b.snapshot.identity.id);
    await f.click('Revoke access for everyone', 'Link revoked for everyone');
    expect(await second.read(signal())).toEqual({ kind: 'denied' });
    expect(await (await f.guest(f.clipboard[2]!)).read(signal())).toMatchObject({ kind: 'snapshot' });
    f.life.abort();
  });

  it('owner-only list has no secret/foreign metadata, uses bounded continuation for restored >16, and is account rate limited', async () => {
    const f = await fixture();
    const made = await createOwnedLiveShare(f.account, await readConfirmedOriginal(f.account, f.originalId), '/editor.html', 'edit', NOW + 60_000);
    if (made.kind !== 'shared') throw new Error('Fixture share failed');
    const row = f.server.d1.db.prepare('SELECT * FROM live_share_docs WHERE id = ?').get(made.identity.id)!;
    // Simulate restored over-cap historical metadata in local SQLite only.
    // Normal create has an existing atomic per-owner maximum of 16.
    const clone = (owner: string, original: string) => {
      const id = newLiveId(), copy = { ...row, id, owner_id: owner, original_id: original, commit_id: newLiveId(),
        token_hash: newLiveId() + newLiveId(), object_key: 'synthetic-restored/' + id };
      const keys = Object.keys(copy) as (keyof typeof copy)[];
      f.server.d1.db.prepare(`INSERT INTO live_share_docs (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => copy[k] as string | number | null));
      return id;
    };
    const expected = [made.identity.id, ...Array.from({ length: 17 }, () => clone('user_a', f.originalId))].sort();
    const otherOriginal = newLiveId(), unrelated = clone('user_a', otherOriginal), foreign = clone('user_b', f.originalId);
    const first = await listOwnedLiveCopies(f.account, f.originalId);
    expect(first.copies.map(copy => copy.id)).toEqual(expected.slice(0, 16)); expect(first.next).toBe(expected[15]);
    const second = await listOwnedLiveCopies(f.account, f.originalId, first.next!);
    expect(second.copies.map(copy => copy.id)).toEqual(expected.slice(16)); expect(second.next).toBeNull();
    expect((await listOwnedLiveCopies(f.account, otherOriginal)).copies.map(copy => copy.id)).toEqual([unrelated]);
    const path = TEST_API + '/live/by-original/' + f.originalId;
    const foreignToken = await testToken('user_b', NOW);
    const foreignResponse = await f.server.fetch(path, { headers: { Authorization: 'Bearer ' + foreignToken } });
    const body = await foreignResponse.json() as { copies: { id: string }[] };
    expect(body.copies.map(copy => copy.id)).toEqual([foreign]);
    expect(Object.keys(body.copies[0]!).sort()).toEqual(['id', 'originalId', 'generation', 'revision', 'commitId', 'epoch', 'role', 'expiresAt', 'updatedAt', 'grantPresent', 'continuedFrom', 'continuedTo'].sort());
    const grantToken = new URL(made.href, TEST_ORIGIN).hash.split('.').at(-2)!;
    expect((await f.server.fetch(path, { headers: { Authorization: 'Live ' + grantToken } })).status).toBe(404);
    expect((await f.server.fetch(path)).status).toBe(401);
    expect((await f.server.fetch(path + '?after=bad', { headers: { Authorization: 'Bearer ' + foreignToken } })).status).toBe(400);
    const p = picker(f); expect(await p.manage(selection(f), focus(f))).toBe(true);
    expect(f.dom.container.textContent).toContain('More working copies exist');
    expect(f.dom.button('Next page').disabled).toBe(false);
    await f.click('Next page', 'Select a working copy');
    expect(choose(f, expected[17]!).children.map(n => n.value)).toEqual(['', ...expected.slice(16)]);
    expect(f.dom.button('Next page').disabled).toBe(true);
    await f.click('Refresh / first page', 'Select a working copy');
    expect(choose(f, expected[0]!).children.map(n => n.value)).toEqual(['', ...expected.slice(0, 16)]);
    f.server.deps.limiter = { allow: async (kind, who) => { expect(kind).toBe('account'); if (who === 'live-owner-ingress:control:unknown') return true; expect(who).toBe('live-owner:control:user_a'); return false; } };
    await expect(listOwnedLiveCopies(f.account, f.originalId)).rejects.toMatchObject({ status: 429 });
    f.life.abort();
  });

  it('in-flight selection cannot dispatch or reopen after lock, disable, or a different original selection', async () => {
    const f = await fixture(); let enabled = true;
    const p = picker(f, () => enabled);
    const wait = f.armToken(), requesting = p.manage(selection(f), focus(f));
    await wait.entered.promise;
    enabled = false; wait.release.resolve();
    expect(await requesting).toBe(false);
    expect(f.requests.some(r => r.url.includes('/live/by-original/'))).toBe(false);
    enabled = true;
    const hold = f.armReply(req => req.url.includes('/live/by-original/'));
    const opening = p.manage(selection(f), focus(f)); await hold.entered.promise;
    f.account.lock(); hold.release.resolve();
    expect(await opening).toBe(false); expect(f.dom.container.children).toHaveLength(0);
    await f.account.unlock('recovery-code', f.recoveryCode);
    const old = f.armReply(req => req.url.includes('/live/by-original/'));
    const delayed = p.manage(selection(f), focus(f)); await old.entered.promise;
    const other = newLiveId();
    expect(await p.manage({ ...selection(f), id: other }, focus(f))).toBe(true);
    old.release.resolve(); expect(await delayed).toBe(false);
    expect(f.dom.container.all().filter(node => node.attributes.get('aria-label') === 'Owner Live Share')).toHaveLength(1);
    f.life.abort();
  });
});


describe('owner capped working-copy continuation and recovery', () => {
  it.each([false, true])('capped owner recovery/continuation preserves accepted history and original (full quota=%s)', async full => {
    const f = await fixture(), panel = f.mount({ initialCopies: { copies: [], next: null } })!;
    f.dom.container.querySelector('select')!.value = 'edit';
    await f.click('Create link', 'Edit link created'); await f.click('Copy Edit link', 'Link copied');
    const href = f.clipboard[0]!, { location, history } = liveTestLocation(href);
    const route = consumeLiveLink(location, history); if (route.kind !== 'live') throw new Error('Fixture link');
    const row = f.server.d1.db.prepare('SELECT * FROM live_share_docs').get()!;
    // Local fixture only: install a valid encrypted near-boundary snapshot
    // at 4095 without creating thousands of irrelevant revisions.
    const near = { ...route.capability.identity, revision: 4095, commitId: String(row.commit_id) };
    const key = await route.capability.importKey();
    const sealed = new TextEncoder().encode(JSON.stringify(await sealLiveDocument(key, near, initial)));
    await f.server.r2.put(String(row.object_key), sealed);
    f.server.d1.db.prepare('UPDATE live_share_docs SET revision=?,size=? WHERE id=?').run(4095, sealed.byteLength, near.id);
    const guest = await f.guest(href), head = await guest.read(signal());
    if (head.kind !== 'snapshot') throw new Error('Near-boundary read');
    const last = await guest.commit(head.snapshot.identity, edited, signal());
    if (last.kind !== 'saved') throw new Error('Last accepted save');
    expect(last.identity.revision).toBe(4096);
    expect(await guest.commit(last.identity, { ...edited, text: 'unsent' }, signal())).toEqual({ kind: 'revision-limit' });
    await f.click('Check shared state', 'Revision limit reached');
    expect(f.dom.button('Reissue / change permission').disabled).toBe(true);
    const selector = f.dom.container.all().find(node => node.attributes.get('aria-label') === 'Working copy')!;
    selector.value = ''; selector.dispatchEvent(new Event('change'));
    selector.value = near.id; selector.dispatchEvent(new Event('change'));
    expect(f.dom.button('Open owner Edit window').disabled).toBe(true); // stale listing was revision 1
    expect(f.dom.button('Open owner Edit window').className).toBe('');
    expect(f.dom.button('Reissue / change permission').disabled).toBe(true);
    await f.click('Keep latest shared revision as local copy', 'Latest accepted revision saved');
    expect(f.recovered[0]).toMatchObject(edited);
    await f.click('Continue as a new working copy…', 'Explicitly revoke');
    expect(await guest.read(signal())).toMatchObject({ kind: 'snapshot' });
    await f.click('Revoke access for everyone', 'Link revoked for everyone');
    if (full) {
      const archived = f.server.d1.db.prepare('SELECT * FROM live_share_docs WHERE id=?').get(near.id)!;
      // Local fixture: simulate other owned copies occupying every remaining
      // slot without generating unrelated encrypted objects.
      for (let i = 0; i < 15; i++) {
        const id = newLiveId(), copy = { ...archived, id, commit_id: newLiveId(), object_key: 'fixture/' + id,
          token_hash: newLiveId() + newLiveId(), role: 'view', expires_at: NOW + 60_000 };
        const keys = Object.keys(copy) as (keyof typeof copy)[];
        f.server.d1.db.prepare(`INSERT INTO live_share_docs (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => copy[k] as string | number | null));
      }
      await f.click('Continue as a new working copy…', 'working-copy limit (16)');
      expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(16);
      expect(f.dom.button('Keep latest shared revision as local copy').disabled).toBe(false);
      expect(f.dom.button('Save Back to original…').disabled).toBe(false);
      expect(await f.original()).toMatchObject({ revision: 1 });
      await f.click('Save Back to original…', 'Original saved as revision 2');
      expect(await f.original()).toMatchObject({ revision: 2, content: { text: edited.text } });
      const retained = await f.account.client.liveOwnerHistory(near.id) as { versions: { revision: number }[] };
      expect(retained.versions.map(v => v.revision)).toEqual([4095]);
      f.life.abort(); return;
    }
    await f.click('Continue as a new working copy…', 'New working copy continuation created');
    await f.click('Copy Edit link', 'Link copied');
    const newGuest = await f.guest(f.clipboard[1]!);
    expect(await newGuest.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { identity: { revision: 1, epoch: 1 }, content: edited } });
    expect(await guest.read(signal())).toEqual({ kind: 'denied' });
    expect(await f.original()).toMatchObject({ revision: 1, title: initial.title });
    const list = await listOwnedLiveCopies(f.account, f.originalId);
    const source = list.copies.find(c => c.id === near.id)!;
    const successor = list.copies.find(c => c.continuedFrom === near.id)!;
    expect(source).toMatchObject({ revision: 4096, role: null, continuedTo: successor.id });
    expect(successor).toMatchObject({ revision: 1, continuedFrom: near.id });
    panel.detach(); f.mount({ initialIdentity: last.identity });
    await f.click('Save Back to original…', 'Original saved as revision 2');
    expect(await f.original()).toMatchObject({ revision: 2, title: edited.title, content: { text: edited.text } });
    const retained = await f.account.client.liveOwnerHistory(near.id) as { versions: { revision: number }[] };
    expect(retained.versions.map(v => v.revision)).toEqual([4095]);
    f.life.abort();
  });
});
