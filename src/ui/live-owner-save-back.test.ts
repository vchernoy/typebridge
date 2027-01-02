import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountError, LiveSaveBackAcknowledgementError } from '../account/client';
import { LiveSaveBackError, readConfirmedOriginal, saveReviewedLiveRevisionBack, type OwnerAccount, type ReviewedLiveRevision } from '../account/live-share-document';
import { createLiveOwnerSaveBack } from './live-owner-save-back';
import { ElementNode, fakeDocument, liveIdentity, testLifetime } from './live-owner-test-fixtures';

vi.mock('../account/live-share-document', async importOriginal => ({
  ...await importOriginal<typeof import('../account/live-share-document')>(),
  readConfirmedOriginal: vi.fn(), saveReviewedLiveRevisionBack: vi.fn(),
}));

const before = { title: 'Original', text: 'one\ntwo', format: 'plain' } as const;
const original = { id: 'original', revision: 4, fingerprint: 'f', keyId: 'key', content: before };
const opener = {} as HTMLButtonElement;

beforeEach(() => {
  vi.mocked(readConfirmedOriginal).mockReset().mockResolvedValue(original);
  vi.mocked(saveReviewedLiveRevisionBack).mockReset().mockResolvedValue(5);
});
afterEach(() => { vi.unstubAllGlobals(); });

function setup(content: ReviewedLiveRevision['content'] = { ...before, title: 'Shared', text: 'one\nthree' }, agree = true) {
  const life = testLifetime(), said: string[] = [], messages: ElementNode[] = [];
  const reviewed: ReviewedLiveRevision = { identity: liveIdentity('a', { revision: 7 }), originalId: 'original', keyId: 'key', grantPresent: true, content };
  const saveBack = createLiveOwnerSaveBack({
    document: fakeDocument().document, account: {} as OwnerAccount, originalId: 'original', lifetime: life,
    inspection: { revision: async () => ({ reviewed, role: 'edit' }) },
    ask: async (_opener, _title, message) => { messages.push(message as unknown as ElementNode); return agree; },
    tell: text => { said.push(text); },
  });
  return { life, said, messages, reviewed, saveBack };
}

it('writes the reviewed revision over the reviewed original, after showing the changes', async () => {
  const { saveBack, said, messages, reviewed, life } = setup();
  await saveBack(opener);
  const message = messages[0]!;
  expect(message.children.map(child => [child.tagName, child.className])).toEqual([['p', ''], ['p', ''], ['div', 'history-text']]);
  expect(message.textContent).toContain('Replace the saved original “Original”, revision 4, with published shared revision 7 (“Shared”).');
  expect(message.all().filter(node => node.tagName === 'del' || node.tagName === 'ins').map(node => `${node.tagName} ${node.textContent}`)).toEqual(['del two', 'ins three']);
  expect(saveReviewedLiveRevisionBack).toHaveBeenCalledExactlyOnceWith({}, reviewed, original, life.signal, life.active);
  expect(said).toEqual(['Original saved as revision 5. Only the reviewed shared revision was applied.']);
});

it('writes nothing when the texts are the same, or the owner refuses', async () => {
  const same = setup(before), refused = setup(undefined, false);
  await same.saveBack(opener);
  await refused.saveBack(opener);
  expect(same.messages).toEqual([]);
  expect(same.said).toEqual(['Original already matches published shared revision 7. No write needed.']);
  expect(refused.said).toEqual([]);
  expect(saveReviewedLiveRevisionBack).not.toHaveBeenCalled();
});

it('compares the title and the format too', async () => {
  for (const change of [{ title: 'X' }, { format: 'markdown' as const }]) {
    const { saveBack, messages } = setup({ ...before, ...change }, false);
    await saveBack(opener);
    expect(messages).toHaveLength(1);
  }
});

it('warns when the texts are too large to compare, and shows the beginning of the shared one', async () => {
  const shared = Array.from({ length: 20_000 }, (_, line) => `new ${line}`).join('\n');
  vi.mocked(readConfirmedOriginal).mockResolvedValue({ ...original, content: { ...before, text: shared.replaceAll('new', 'old') } });
  const { saveBack, messages } = setup({ ...before, text: shared }, false);
  await saveBack(opener);
  const [, , , warning, preview] = messages[0]!.children;
  expect(warning!.textContent).toContain('Cancel if you have not inspected the full document.');
  expect(preview).toMatchObject({ className: 'history-text', textContent: shared.slice(0, 100_000) });
});

it.each([
  ['an unknown outcome', new LiveSaveBackAcknowledgementError(), /^Save Back acknowledgement unknown/],
  ['a changed copy or original', new LiveSaveBackError('source_changed'), /^Shared copy or original changed/],
  ['a conflict on the server', new AccountError(409, 'conflict', {}), /^Shared copy or original changed/],
  ['another refusal', new AccountError(500, 'internal', {}), /^Could not confirm Save Back/],
  ['a failure', new TypeError('Failed to fetch'), /^Could not confirm Save Back/],
])('says what is known after %s, and does not retry', async (_name, error, text) => {
  vi.mocked(saveReviewedLiveRevisionBack).mockRejectedValue(error);
  const { saveBack, said } = setup();
  await saveBack(opener);
  expect(said).toEqual([expect.stringMatching(text)]);
  expect(saveReviewedLiveRevisionBack).toHaveBeenCalledOnce();
});

it('asks nothing when the controls end while the original is read', async () => {
  const late = setup();
  vi.mocked(readConfirmedOriginal).mockImplementation(async () => { late.life.end(); return original; });
  await expect(late.saveBack(opener)).rejects.toThrow('ended');
  expect(late.messages).toEqual([]);
});
